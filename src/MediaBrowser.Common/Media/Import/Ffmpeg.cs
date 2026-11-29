namespace MediaBrowser.Media.Import;

public class Ffmpeg(ILogger<Ffmpeg> log, MediaConfig mediaConfig)
{
    public async Task<(FfprobeResponse response, string mime)?> GetMediaInfo(string path, CancellationToken cancellationToken = default)
    {
        try
        {
            using var ffprobe = Process.Start(new ProcessStartInfo("ffprobe", [
                "-v", "quiet",
                "-print_format", "json",
                "-show_format",
                "-show_streams",
                path
            ])
            {
                RedirectStandardOutput = true
            })!;

            await ffprobe.WaitForExitAsync(cancellationToken);

            var json = await ffprobe.StandardOutput.ReadToEndAsync(cancellationToken);

            var response = JsonSerializer.Deserialize<FfprobeResponse>(json)!;

            if (IsIsoBmff(response.Format?.FormatName))
            {
                var moovAtEnd = await IsMoovAtEnd(path, cancellationToken);

                if (moovAtEnd == false)
                {
                    throw new ArgumentException($"The format {response.Format?.FormatName} is not supported by iOS devices because the moov atom is at the beginning of the file. Please remux with -movflags +faststart.");
                }
            }

            var mime = response.Format?.FormatName
                ?.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
                .Where(it => mediaConfig.ImportExtensions.ContainsKey(it))
                .Select(it => mediaConfig.ImportExtensions[it])
                .OrderBy(it => it.Order)
                .FirstOrDefault()?.Mime;

            if (mime == null
                && response.Streams?.Count == 1
                && _imageCodecs.TryGetValue(response.Streams[0].CodecName ?? string.Empty, out var imageMime))
            {
                mime = imageMime;
            }

            if (mime?.StartsWith("video/") == true && response.Streams?.Count > 2)
            {
                throw new ArgumentException("The video file contains more than 2 streams, which is not supported. Please remux the file to remove extra streams.");
            }

            return (response, mime ?? throw new ArgumentException("Unable to determine mime type"));
        }
        catch (Exception error)
        {
            log.LogError(error, "Failed to get media info for {Path}", path);
            return null;
        }
    }
    static bool IsIsoBmff(string? formatName) =>
        formatName?.Split(',', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Any(it => it is "mov" or "mp4") == true;

    /// <summary>
    /// Walks the top-level atoms of an MP4/MOV file and reports whether <c>moov</c> comes after <c>mdat</c>.
    /// Only atom headers are read; the media data is skipped by seeking.
    /// iOS devices will not play MP4 files with <c>moov</c> after <c>mdat</c> unless the file is remuxed with <c>-movflags +faststart</c>.
    /// </summary>
    /// <returns><c>true</c> if moov is after mdat, <c>false</c> if before (fast start), <c>null</c> if unknown.</returns>
    public async static Task<bool?> IsMoovAtEnd(string path, CancellationToken cancellationToken = default)
    {
        await using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read, 1, FileOptions.Asynchronous);
        return await IsMoovAtEnd(stream, cancellationToken);
    }

    /// <inheritdoc cref="IsMoovAtEnd(string, CancellationToken)"/>
    public async static Task<bool?> IsMoovAtEnd(System.IO.Stream stream, CancellationToken cancellationToken = default)
    {
        var header = new byte[16];
        var length = stream.Length;
        var position = 0L;
        var seenMdat = false;

        while (position + 8 <= length)
        {
            stream.Position = position;
            await stream.ReadExactlyAsync(header.AsMemory(0, 8), cancellationToken);

            long size = System.Buffers.Binary.BinaryPrimitives.ReadUInt32BigEndian(header);
            var type = Encoding.ASCII.GetString(header, 4, 4);

            if (size == 1)
            {
                // 64-bit "largesize" follows the type
                if (position + 16 > length)
                {
                    break;
                }
                await stream.ReadExactlyAsync(header.AsMemory(8, 8), cancellationToken);
                size = (long)System.Buffers.Binary.BinaryPrimitives.ReadUInt64BigEndian(header.AsSpan(8));
            }
            else if (size == 0)
            {
                // Atom extends to the end of the file
                size = length - position;
            }

            switch (type)
            {
                case "moov":
                    return seenMdat;
                case "mdat":
                    seenMdat = true;
                    break;
            }

            if (size < 8)
            {
                // Corrupt atom header – cannot continue walking
                break;
            }

            position += size;
        }

        return null;
    }

    static readonly Dictionary<string, string> _imageCodecs = new(StringComparer.OrdinalIgnoreCase)
    {
        ["png"] = "image/png",
        ["mjpeg"] = "image/jpeg",
        ["jpeg"] = "image/jpeg",
        ["gif"] = "image/gif",
        ["bmp"] = "image/bmp",
        ["tiff"] = "image/tiff",
        ["webp"] = "image/webp"
    };

    public async Task<bool> TryExtractThumbnail(string inputPath, string outputPath, TimeSpan? at = null, CancellationToken cancellationToken = default)
    {
        var timeAt = at?.ToString(@"hh\:mm\:ss\.f", CultureInfo.InvariantCulture);
        try
        {
            if (File.Exists(outputPath))
            {
                File.Delete(outputPath);
            }

            var args = new List<string>();

            if (timeAt != null)
            {
                args.AddRange(["-ss", timeAt]);
            }

            args.AddRange(["-i", inputPath, "-vframes", "1", outputPath]);

            using var ffprobe = Process.Start("ffmpeg", args);

            await ffprobe.WaitForExitAsync(cancellationToken);

            return !File.Exists(outputPath)
                ? throw new FileNotFoundException("Failed to extract thumbnail for {Path}", outputPath)
                : true;
        }
        catch (Exception error)
        {
            log.LogError("Failed to extract thumbnail for {Path} at {TimeAt}: {Error}", inputPath, timeAt, error);
            return false;
        }
    }
}