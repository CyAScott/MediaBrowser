namespace MediaBrowser.Media;

/// <summary>
/// Re-encodes media files in the background so they play on iOS devices, then replaces the media with the result:
/// <list type="number">
/// <item>ffmpeg writes the new file into a temporary directory,</item>
/// <item>the media record and its chapters are cloned for the new file (new MD5, size and ffprobe info) along with their NFO files and thumbnails,</item>
/// <item>the old records are deleted and their files are moved into the deleted directory.</item>
/// </list>
/// The status of each re-encode is kept in memory (there is a single instance of the service) for the front end to poll.
/// A re-encode is stopped once it runs longer than <see cref="MediaConfig.ReencodeTtl"/>, and its status is forgotten
/// <see cref="MediaConfig.ReencodeTtl"/> after it finishes.
/// </summary>
public sealed class ReencodeService(
    IServiceScopeFactory scopeFactory,
    IHostApplicationLifetime lifetime,
    Ffmpeg ffmpeg,
    MediaConfig mediaConfig,
    Nfo nfo,
    ILogger<ReencodeService> log)
{
    readonly Lock _lock = new();
    readonly Dictionary<Guid, Job> _jobs = [];

    sealed class Job(ReencodeStatus status, CancellationTokenSource cancellation)
    {
        // Replaced as a whole so readers always see a consistent snapshot
        public volatile ReencodeStatus Status = status;
        public CancellationTokenSource Cancellation { get; } = cancellation;
    }

    sealed class ReencodeException(string message) : Exception(message);

    public ReencodeStatus? GetStatus(Guid mediaId)
    {
        lock (_lock)
        {
            RemoveExpired();
            return _jobs.TryGetValue(mediaId, out var job) ? job.Status : null;
        }
    }

    /// <summary>
    /// Starts re-encoding the media, unless it is already being re-encoded, and returns its status.
    /// The caller must check that the media exists and is a video that is not a chapter.
    /// </summary>
    public ReencodeStatus Start(Guid mediaId)
    {
        lock (_lock)
        {
            RemoveExpired();

            if (_jobs.TryGetValue(mediaId, out var running) && running.Status.State == ReencodeState.Running)
            {
                return running.Status;
            }

            var now = DateTime.UtcNow;
            var cancellation = CancellationTokenSource.CreateLinkedTokenSource(lifetime.ApplicationStopping);
            cancellation.CancelAfter(mediaConfig.ReencodeTtl);

            var job = new Job(new()
            {
                MediaId = mediaId,
                State = ReencodeState.Running,
                Progress = 0,
                StartedOn = now,
                ExpiresOn = now + mediaConfig.ReencodeTtl
            }, cancellation);
            _jobs[mediaId] = job;

            _ = Task.Run(() => Run(job));

            return job.Status;
        }
    }

    void RemoveExpired()
    {
        var now = DateTime.UtcNow;
        foreach (var (mediaId, job) in _jobs)
        {
            if (job.Status.State != ReencodeState.Running && job.Status.ExpiresOn < now)
            {
                _jobs.Remove(mediaId);
            }
        }
    }

    async Task Run(Job job)
    {
        var mediaId = job.Status.MediaId;
        var cancellationToken = job.Cancellation.Token;

        var tempDirectory = Path.Combine(Path.GetTempPath(), "MediaBrowser", "reencode");
        var tempFile = Path.Combine(tempDirectory, $"{mediaId}-{Guid.NewGuid():N}.mp4");

        try
        {
            Directory.CreateDirectory(tempDirectory);

            await using var scope = scopeFactory.CreateAsyncScope();
            var context = scope.ServiceProvider.GetRequiredService<MediaDbContext>();

            var source = await context.Media.AsNoTracking()
                    .FirstOrDefaultAsync(m => m.Id == mediaId, cancellationToken)
                ?? throw new ReencodeException("The media no longer exists.");

            var sourceFile = mediaConfig.MediaFileLocation(source);
            if (!File.Exists(sourceFile))
            {
                throw new ReencodeException("The media file is missing.");
            }

            log.LogInformation("Re-encoding {MediaId} from {Source} to {Temp}", mediaId, sourceFile, tempFile);

            await ffmpeg.Reencode(sourceFile, tempFile, source.Ffprobe, source.Duration,
                progress => job.Status = job.Status with {Progress = progress},
                cancellationToken);

            // Also validates the result plays on iOS (moov atom first, at most 2 streams)
            var mediaInfo = await ffmpeg.GetMediaInfo(tempFile, cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            if (mediaInfo == null)
            {
                throw new ReencodeException("The re-encoded file is not valid, see the server log for details.");
            }

            string hash;
            using (var md5 = MD5.Create())
            await using (var stream = File.OpenRead(tempFile))
            {
                hash = Convert.ToHexStringLower(await md5.ComputeHashAsync(stream, cancellationToken));
            }

            // Past this point the work is quick and must not be interrupted half way
            var newMediaId = await Replace(context, mediaId, tempFile, hash, mediaInfo.Value.response, mediaInfo.Value.mime);

            var now = DateTime.UtcNow;
            job.Status = job.Status with
            {
                State = ReencodeState.Succeeded,
                Progress = 1,
                NewMediaId = newMediaId,
                CompletedOn = now,
                ExpiresOn = now + mediaConfig.ReencodeTtl
            };

            log.LogInformation("Re-encoded {MediaId} into {NewMediaId}", mediaId, newMediaId);
        }
        catch (Exception error)
        {
            string message;
            if (cancellationToken.IsCancellationRequested)
            {
                message = lifetime.ApplicationStopping.IsCancellationRequested
                    ? "The re-encode was stopped because the service is shutting down."
                    : $"The re-encode was stopped because it did not finish within {mediaConfig.ReencodeTtl.TotalMinutes:0.##} minutes.";
            }
            else
            {
                message = error is ReencodeException or FfmpegException
                    ? error.Message
                    : "The re-encode failed, see the server log for details.";
            }

            log.LogError(error, "Failed to re-encode {MediaId}: {Message}", mediaId, message);

            var now = DateTime.UtcNow;
            job.Status = job.Status with
            {
                State = ReencodeState.Failed,
                Error = message,
                CompletedOn = now,
                ExpiresOn = now + mediaConfig.ReencodeTtl
            };
        }
        finally
        {
            job.Cancellation.Dispose();

            if (File.Exists(tempFile))
            {
                File.Delete(tempFile);
            }
        }
    }

    /// <summary>
    /// Adds the re-encoded file as a clone of the media (and its chapters), then safe deletes the old media.
    /// The current records are read here, so edits made while ffmpeg was running are kept.
    /// </summary>
    async Task<Guid> Replace(MediaDbContext context, Guid mediaId, string tempFile, string hash, FfprobeResponse ffprobe, string mime)
    {
        var source = await context.MediaJoined.AsNoTracking().FirstOrDefaultAsync(m => m.Id == mediaId)
            ?? throw new ReencodeException("The media was deleted while it was being re-encoded.");
        var chapters = await context.MediaJoined.AsNoTracking().Where(m => m.ParentId == mediaId).ToListAsync();

        if (hash == source.Md5)
        {
            throw new ReencodeException("The re-encoded file is identical to the original.");
        }

        var size = new FileInfo(tempFile).Length;
        var replacement = source.CloneForFile(Guid.CreateVersion7(), null, hash, mime, size, ffprobe);
        var replacementChapters = chapters
            .Select(chapter => (Old: chapter, New: chapter.CloneForFile(Guid.CreateVersion7(), replacement.Id, hash, mime, size, ffprobe)))
            .ToList();

        var replacementFile = mediaConfig.MediaFileLocation(replacement);
        if (File.Exists(replacementFile))
        {
            throw new ReencodeException("A media file with the same content as the re-encoded file already exists.");
        }

        var createdFiles = new List<string>();
        IReadOnlyList<string> oldFiles;
        try
        {
            File.Move(tempFile, replacementFile);
            createdFiles.Add(replacementFile);

            foreach (var (oldMedia, newMedia) in replacementChapters.Prepend((Old: source, New: replacement)))
            {
                foreach (var extension in (string[])[".jpg", "-fanart.jpg"])
                {
                    var thumbnail = mediaConfig.MediaFileLocation(oldMedia, extension);
                    if (File.Exists(thumbnail))
                    {
                        var newThumbnail = mediaConfig.MediaFileLocation(newMedia, extension);
                        File.Copy(thumbnail, newThumbnail, true);
                        createdFiles.Add(newThumbnail);
                    }
                }

                var nfoFile = mediaConfig.MediaFileLocation(newMedia, ".nfo");
                await nfo.Save(newMedia, nfoFile);
                createdFiles.Add(nfoFile);
            }

            await using var transaction = await context.Database.BeginTransactionAsync();

            context.Media.Add(replacement);
            context.Media.AddRange(replacementChapters.Select(it => it.New));
            await context.SaveChangesAsync();

            oldFiles = await context.DeleteMediaRecords(mediaConfig, source);

            await transaction.CommitAsync();
        }
        catch
        {
            foreach (var file in createdFiles.Where(File.Exists))
            {
                File.Delete(file);
            }
            throw;
        }

        try
        {
            mediaConfig.MoveToDeletedDirectory(oldFiles);
        }
        catch (Exception error)
        {
            // The replacement is in place; only the clean up of the old files failed
            log.LogError(error, "Re-encoded {MediaId} but failed to move its old files into the deleted directory", mediaId);
        }

        return replacement.Id;
    }
}
