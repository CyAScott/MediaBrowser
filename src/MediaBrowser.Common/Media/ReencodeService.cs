namespace MediaBrowser.Media;

/// <summary>
/// Re-encodes videos in the background so they play on iOS devices. ffmpeg always writes the new file into a temporary
/// directory first. What happens next depends on what is re-encoded:
/// <list type="bullet">
/// <item>
/// <b>Media</b> (<see cref="Start"/>): the media record and its chapters are cloned for the new file (new MD5, size and
/// ffprobe info) along with their NFO files and thumbnails, then the old records are deleted and their files are moved
/// into the deleted directory.
/// </item>
/// <item>
/// <b>Import files</b> (<see cref="StartImport"/>): the new file is moved into the import directory as
/// <see cref="ImportReencodeFileName">&lt;name&gt;-re-encoded.mp4</see>, then the original file is moved into the
/// deleted directory.
/// </item>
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
    /// <summary>Appended to the name of a re-encoded import file, before its extension.</summary>
    public const string ImportReencodeSuffix = "-re-encoded";

    readonly Lock _lock = new();

    // Keyed by MediaKey or ImportKey, so media and import files never collide
    readonly Dictionary<string, Job> _jobs = [];

    sealed class Job(string key, ReencodeStatus status, CancellationTokenSource cancellation)
    {
        public string Key { get; } = key;

        // Replaced as a whole so readers always see a consistent snapshot
        public volatile ReencodeStatus Status = status;
        public CancellationTokenSource Cancellation { get; } = cancellation;
    }

    /// <summary>
    /// Re-encodes the job's source into the temporary file, puts the result in place and returns the job's status with
    /// what replaced the source (<see cref="ReencodeStatus.NewMediaId"/> or <see cref="ReencodeStatus.NewFileName"/>).
    /// </summary>
    delegate Task<ReencodeStatus> Work(Job job, string tempFile, CancellationToken cancellationToken);

    sealed class ReencodeException(string message) : Exception(message);

    static string MediaKey(Guid mediaId) => $"media:{mediaId}";
    static string ImportKey(string fileName) => $"import:{fileName}";

    /// <summary>The name an import file gets once it is re-encoded: <c>movie.mkv</c> becomes <c>movie-re-encoded.mp4</c>.</summary>
    public static string ImportReencodeFileName(string fileName) =>
        $"{Path.GetFileNameWithoutExtension(fileName)}{ImportReencodeSuffix}.mp4";

    public ReencodeStatus? GetStatus(Guid mediaId) => GetStatus(MediaKey(mediaId));

    public ReencodeStatus? GetImportStatus(string fileName) => GetStatus(ImportKey(fileName));

    ReencodeStatus? GetStatus(string key)
    {
        lock (_lock)
        {
            RemoveExpired();
            return _jobs.TryGetValue(key, out var job) ? job.Status : null;
        }
    }

    /// <summary>
    /// Starts re-encoding the media, unless it is already being re-encoded, and returns its status.
    /// The caller must check that the media exists and is a video that is not a chapter.
    /// </summary>
    public ReencodeStatus Start(Guid mediaId) =>
        Start(MediaKey(mediaId), status => status with {MediaId = mediaId}, ReencodeMedia);

    /// <summary>
    /// Starts re-encoding the import file, unless it is already being re-encoded, and returns its status.
    /// The caller must check that the file exists in the import directory and is a video.
    /// </summary>
    public ReencodeStatus StartImport(string fileName) =>
        Start(ImportKey(fileName), status => status with {FileName = fileName}, ReencodeImportFile);

    ReencodeStatus Start(string key, Func<ReencodeStatus, ReencodeStatus> identify, Work work)
    {
        lock (_lock)
        {
            RemoveExpired();

            if (_jobs.TryGetValue(key, out var running) && running.Status.State == ReencodeState.Running)
            {
                return running.Status;
            }

            var now = DateTime.UtcNow;
            var cancellation = CancellationTokenSource.CreateLinkedTokenSource(lifetime.ApplicationStopping);
            cancellation.CancelAfter(mediaConfig.ReencodeTtl);

            var job = new Job(key, identify(new()
            {
                State = ReencodeState.Running,
                Progress = 0,
                StartedOn = now,
                ExpiresOn = now + mediaConfig.ReencodeTtl
            }), cancellation);
            _jobs[key] = job;

            _ = Task.Run(() => Run(job, work));

            return job.Status;
        }
    }

    void RemoveExpired()
    {
        var now = DateTime.UtcNow;
        foreach (var (key, job) in _jobs)
        {
            if (job.Status.State != ReencodeState.Running && job.Status.ExpiresOn < now)
            {
                _jobs.Remove(key);
            }
        }
    }

    async Task Run(Job job, Work work)
    {
        var cancellationToken = job.Cancellation.Token;

        var tempDirectory = Path.Combine(Path.GetTempPath(), "MediaBrowser", "reencode");
        var tempFile = Path.Combine(tempDirectory, $"{Guid.NewGuid():N}.mp4");

        try
        {
            Directory.CreateDirectory(tempDirectory);

            var succeeded = await work(job, tempFile, cancellationToken);

            var now = DateTime.UtcNow;
            job.Status = succeeded with
            {
                State = ReencodeState.Succeeded,
                Progress = 1,
                CompletedOn = now,
                ExpiresOn = now + mediaConfig.ReencodeTtl
            };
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

            log.LogError(error, "Failed to re-encode {Key}: {Message}", job.Key, message);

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
    /// Runs ffmpeg into the temporary file, reporting progress on the job, and validates the result for import.
    /// </summary>
    async Task<(FfprobeResponse Ffprobe, string Mime)> Encode(Job job, string sourceFile, string tempFile, FfprobeResponse source,
        double? duration, CancellationToken cancellationToken)
    {
        log.LogInformation("Re-encoding {Key} from {Source} to {Temp}", job.Key, sourceFile, tempFile);

        await ffmpeg.Reencode(sourceFile, tempFile, source, duration,
            progress => job.Status = job.Status with {Progress = progress},
            cancellationToken);

        // Also validates the result plays on iOS (moov atom first, at most 2 streams)
        var mediaInfo = await ffmpeg.GetMediaInfo(tempFile, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();

        return mediaInfo ?? throw new ReencodeException("The re-encoded file is not valid, see the server log for details.");
    }

    async Task<ReencodeStatus> ReencodeMedia(Job job, string tempFile, CancellationToken cancellationToken)
    {
        var mediaId = job.Status.MediaId!.Value;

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

        var (ffprobe, mime) = await Encode(job, sourceFile, tempFile, source.Ffprobe, source.Duration, cancellationToken);

        string hash;
        using (var md5 = MD5.Create())
        await using (var stream = File.OpenRead(tempFile))
        {
            hash = Convert.ToHexStringLower(await md5.ComputeHashAsync(stream, cancellationToken));
        }

        // Past this point the work is quick and must not be interrupted half way
        var newMediaId = await Replace(context, mediaId, tempFile, hash, ffprobe, mime);

        log.LogInformation("Re-encoded {MediaId} into {NewMediaId}", mediaId, newMediaId);

        return job.Status with {NewMediaId = newMediaId};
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

    /// <summary>
    /// Re-encodes an import file into <see cref="ImportReencodeFileName"/> in the import directory,
    /// then moves the original file into the deleted directory.
    /// </summary>
    async Task<ReencodeStatus> ReencodeImportFile(Job job, string tempFile, CancellationToken cancellationToken)
    {
        var fileName = job.Status.FileName!;
        if (!mediaConfig.TryToGetFile(fileName, out var file))
        {
            throw new ReencodeException("The import file no longer exists.");
        }

        var newFileName = ImportReencodeFileName(fileName);
        var newFile = Path.Combine(mediaConfig.ImportDirectory!, newFileName);

        // The file has not been validated for import, so read it without the import checks
        var source = await ffmpeg.Probe(file.Path, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        if (source == null)
        {
            throw new ReencodeException("The import file could not be read, see the server log for details.");
        }

        var duration = double.TryParse(source.Format?.Duration, NumberStyles.Float, CultureInfo.InvariantCulture, out var seconds)
            ? seconds
            : (double?)null;

        await Encode(job, file.Path, tempFile, source, duration, cancellationToken);

        // Past this point the work is quick and must not be interrupted half way
        if (!File.Exists(file.Path))
        {
            throw new ReencodeException("The import file was imported or removed while it was being re-encoded.");
        }
        if (File.Exists(newFile))
        {
            throw new ReencodeException($"{newFileName} already exists in the import directory.");
        }

        File.Move(tempFile, newFile);

        try
        {
            File.Move(file.Path, DeletedImportFileLocation(fileName));
        }
        catch (Exception error)
        {
            // The re-encoded file is in place; only the clean up of the original failed
            log.LogError(error, "Re-encoded {FileName} but failed to move it into the deleted directory", fileName);
        }

        log.LogInformation("Re-encoded import file {FileName} into {NewFileName}", fileName, newFileName);

        return job.Status with {NewFileName = newFileName};
    }

    /// <summary>
    /// Where an import file is safe deleted to. Unlike media files, import files are not named by their content, so a
    /// timestamp is added when a file with the same name was deleted before.
    /// </summary>
    string DeletedImportFileLocation(string fileName)
    {
        var location = Path.Combine(mediaConfig.DeletedDirectory, fileName);
        return !File.Exists(location)
            ? location
            : Path.Combine(mediaConfig.DeletedDirectory,
                $"{Path.GetFileNameWithoutExtension(fileName)}-{DateTime.UtcNow:yyyyMMddHHmmssfff}{Path.GetExtension(fileName)}");
    }
}
