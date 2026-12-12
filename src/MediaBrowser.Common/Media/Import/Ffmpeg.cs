namespace MediaBrowser.Media.Import;

public class Ffmpeg(ILogger<Ffmpeg> log, MediaConfig mediaConfig)
{
    /// <summary>
    /// Runs ffprobe on the file without validating it for import (see <see cref="GetMediaInfo"/>),
    /// e.g. to read a video that must be re-encoded before it can be imported.
    /// </summary>
    /// <returns>The ffprobe output, or <c>null</c> when ffprobe fails or finds no streams.</returns>
    public async Task<FfprobeResponse?> Probe(string path, CancellationToken cancellationToken = default)
    {
        try
        {
            var response = await RunFfprobe(path, cancellationToken);
            return response.Streams is {Count: > 0} ? response : null;
        }
        catch (Exception error)
        {
            log.LogError(error, "Failed to probe {Path}", path);
            return null;
        }
    }

    static async Task<FfprobeResponse> RunFfprobe(string path, CancellationToken cancellationToken)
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

        // Read before waiting: ffprobe blocks once the output pipe's buffer is full, so it would never exit
        var json = await ffprobe.StandardOutput.ReadToEndAsync(cancellationToken);

        await ffprobe.WaitForExitAsync(cancellationToken);

        return JsonSerializer.Deserialize<FfprobeResponse>(json)!;
    }

    public async Task<(FfprobeResponse response, string mime)?> GetMediaInfo(string path, CancellationToken cancellationToken = default)
    {
        try
        {
            var response = await RunFfprobe(path, cancellationToken);

            if (IsIsoBmff(response.Format?.FormatName))
            {
                var moovAtEnd = await IsMoovAtEnd(path, cancellationToken);

                if (moovAtEnd == true)
                {
                    throw new ArgumentException($"The format {response.Format?.FormatName} is not supported by iOS devices because the moov atom is at the end of the file. Please remux with -movflags +faststart.");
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

    /// <summary>
    /// The largest frame area (in pixels) a re-encoded video may have. Capping at 4K UHD keeps x264's
    /// automatically selected H.264 level at 5.2 or below; iOS devices will not play level 6.0+.
    /// </summary>
    public const int MaxReencodeFrameArea = 3840 * 2160;

    /// <summary>
    /// Builds the ffmpeg arguments that turn <paramref name="input"/> into an MP4 that iOS devices can play:
    /// <list type="bullet">
    /// <item>only the first video stream and the first audio stream are kept (no data, subtitle, chapter or timecode tracks),</item>
    /// <item>the <c>moov</c> atom is written at the start of the file (<c>+faststart</c>),</item>
    /// <item>video that is already H.264 level 5.2 or lower in 8-bit 4:2:0 is copied as is; anything else is re-encoded to H.264,</item>
    /// <item>AAC audio is copied; anything else is re-encoded to AAC.</item>
    /// </list>
    /// </summary>
    public static IReadOnlyList<string> BuildReencodeArguments(FfprobeResponse source, string input, string output)
    {
        var video = source.Streams?.FirstOrDefault(it => it.CodecType == "video" && !_imageCodecs.ContainsKey(it.CodecName ?? string.Empty));
        var audio = source.Streams?.FirstOrDefault(it => it.CodecType == "audio");

        var args = new List<string>
        {
            "-nostdin", "-y",
            "-v", "error",
            "-progress", "pipe:1", "-nostats",
            "-i", input,
            // "V" (upper case) skips attached pictures such as cover art
            "-map", "0:V:0",
            "-map", "0:a:0?",
            "-map_chapters", "-1"
        };

        var canCopyVideo = video is {CodecName: "h264", Level: > 0 and <= 52, PixFmt: "yuv420p" or "yuvj420p"}
            && (long)(video.Width ?? 0) * (video.Height ?? 0) <= MaxReencodeFrameArea;

        if (canCopyVideo)
        {
            args.AddRange(["-c:v", "copy"]);
        }
        else
        {
            args.AddRange(["-c:v", "libx264", "-preset", "medium", "-crf", "20", "-profile:v", "high", "-pix_fmt", "yuv420p"]);

            var (width, height) = GetReencodeSize(video?.Width, video?.Height);
            if (width != video?.Width || height != video?.Height)
            {
                args.AddRange(["-vf", width == null || height == null
                    ? "scale=trunc(iw/2)*2:trunc(ih/2)*2"
                    : $"scale={width}:{height}"]);
            }
        }

        args.AddRange(audio?.CodecName == "aac" ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "192k"]);

        args.AddRange(["-movflags", "+faststart", "-write_tmcd", "0", "-f", "mp4", output]);

        return args;
    }

    /// <summary>
    /// Returns an even width and height (required for 4:2:0) no larger than <see cref="MaxReencodeFrameArea"/>,
    /// keeping the aspect ratio. Returns nulls when the source size is unknown.
    /// </summary>
    public static (int? Width, int? Height) GetReencodeSize(int? width, int? height)
    {
        if (width is not > 0 || height is not > 0)
        {
            return (null, null);
        }

        var scale = Math.Min(1d, Math.Sqrt((double)MaxReencodeFrameArea / ((long)width.Value * height.Value)));

        return ((int)(width.Value * scale) / 2 * 2, (int)(height.Value * scale) / 2 * 2);
    }

    /// <summary>
    /// Re-encodes <paramref name="input"/> into <paramref name="output"/> (see <see cref="BuildReencodeArguments"/>).
    /// ffmpeg is killed if <paramref name="cancellationToken"/> is cancelled.
    /// </summary>
    /// <param name="onProgress">Called with a value from 0 to 1 as ffmpeg reports progress (needs <paramref name="duration"/>).</param>
    /// <exception cref="FfmpegException">ffmpeg failed; the message has ffmpeg's error output.</exception>
    public async Task Reencode(string input, string output, FfprobeResponse source, double? duration,
        Action<double>? onProgress = null, CancellationToken cancellationToken = default)
    {
        var startInfo = new ProcessStartInfo("ffmpeg", BuildReencodeArguments(source, input, output))
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false
        };

        using var process = Process.Start(startInfo)!;
        try
        {
            var errorOutput = process.StandardError.ReadToEndAsync(cancellationToken);

            // -progress writes "key=value" lines; out_time is the position reached in the output
            while (await process.StandardOutput.ReadLineAsync(cancellationToken) is { } line)
            {
                if (duration > 0
                    && onProgress != null
                    && line.StartsWith("out_time=", StringComparison.Ordinal)
                    && TimeSpan.TryParse(line.AsSpan("out_time=".Length), CultureInfo.InvariantCulture, out var position))
                {
                    onProgress(Math.Clamp(position.TotalSeconds / duration.Value, 0, 1));
                }
            }

            await process.WaitForExitAsync(cancellationToken);

            if (process.ExitCode != 0 || !File.Exists(output))
            {
                var error = (await errorOutput).Trim();
                throw new FfmpegException(
                    $"ffmpeg exited with code {process.ExitCode}.{(error.Length == 0 ? "" : $" {error[^Math.Min(error.Length, 500)..]}")}");
            }
        }
        finally
        {
            if (!process.HasExited)
            {
                log.LogWarning("Stopping ffmpeg re-encode of {Path}", input);
                process.Kill(entireProcessTree: true);
            }
        }
    }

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

[ExcludeFromCodeCoverage(Justification = "POCO")]
public class FfmpegException(string message) : Exception(message);
