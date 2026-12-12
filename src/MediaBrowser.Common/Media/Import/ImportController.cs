namespace MediaBrowser.Media.Import;

[ApiController, Route("api/[controller]")]
public class ImportController(Ffmpeg ffmpeg, MediaConfig mediaConfig, MediaDbContext context, Nfo nfo, ReencodeService reencodeService)
    : ControllerBase
{
    static readonly char[] _invalidFileNameChars = Path
        .GetInvalidFileNameChars()
        .Concat(Path.GetInvalidPathChars())
        .Concat(['/', '\\', ':', '*', '?', '"', '<', '>', '|'])
        .Distinct()
        .ToArray();
    [HttpPost("files"), DisableRequestSizeLimit]
    public async Task<ActionResult> Add([FromForm] AddFileRequest request)
    {
        if (!Directory.Exists(mediaConfig.ImportDirectory)
            || request.File.FileName.StartsWith('.')
            || !request.File.FileName.Contains('.')
            || request.File.FileName.IndexOfAny(_invalidFileNameChars) >= 0
            || !mediaConfig.ImportExtensions.ContainsKey(Path.GetExtension(request.File.FileName)[1..].ToLowerInvariant()))
        {
            return StatusCode(StatusCodes.Status406NotAcceptable);
        }

        var path = Path.Combine(mediaConfig.ImportDirectory, request.File.FileName);
        if (System.IO.File.Exists(path))
        {
            return StatusCode(StatusCodes.Status409Conflict);
        }

        await using (var stream = System.IO.File.Create(path))
        {
            await request.File.CopyToAsync(stream);
        }

        return Ok();
    }

    [HttpGet("files")]
    public ActionResult<IReadOnlyList<ImportFileInfo>> GetFiles() =>
        !Directory.Exists(mediaConfig.ImportDirectory)
            ? []
            : Directory.GetFiles(mediaConfig.ImportDirectory!, "*.*", SearchOption.TopDirectoryOnly)
                .Select(path => ImportFileInfo.Create(mediaConfig, path))
                .OfType<ImportFileInfo>()
                .Select(it => it with {Reencode = reencodeService.GetImportStatus(it.Name)})
                .OrderBy(it => it.Name)
                .ToList();

    [HttpGet("file/{name}")]
    public IActionResult ReadFile(string name)
    {
        if (!mediaConfig.TryToGetFile(name, out var file))
        {
            return NotFound();
        }

        var fileInfo = new FileInfo(file.Path);
        if (!Request.WasModifiedSince(fileInfo.LastWriteTimeUtc, fileInfo.Length))
        {
            return StatusCode(StatusCodes.Status304NotModified);
        }
        Response.Headers.LastModified = fileInfo.LastWriteTimeUtc.ToString("R");

        return File(new FileStream(file.Path, FileMode.Open, FileAccess.Read, FileShare.Read), file.Extension.Mime,
            enableRangeProcessing: true);
    }

    [HttpGet("file/{name}/info")]
    public ActionResult<ImportFileInfo> ReadFileInfo(string name) =>
        !mediaConfig.TryToGetFile(name, out var file)
            ? NotFound()
            : ImportFileInfo.Create(mediaConfig, file.Path)!;

    [HttpPost("file/{name}")]
    public async Task<ActionResult<MediaReadModel>> Import(string name, [FromBody] ImportMediaRequest request)
    {
        if (!mediaConfig.TryToGetFile(name, out var file))
        {
            return NotFound();
        }

        // The re-encode moves the file into the deleted directory once it is done
        if (IsReencoding(name))
        {
            return StatusCode(StatusCodes.Status409Conflict);
        }

        var cast = request.Cast.Distinct().ToList();
        var directors = request.Directors.Distinct().ToList();
        var genres = request.Genres.Distinct().ToList();
        var producers = request.Producers.Distinct().ToList();
        var writers = request.Writers.Distinct().ToList();

        if (cast.Concat(directors).Concat(genres).Concat(producers).Concat(writers)
            .Any(it => !IsNameValid(it)))
        {
            return StatusCode(StatusCodes.Status417ExpectationFailed);
        }

        var ffprobe = await ffmpeg.GetMediaInfo(file.Path);
        if (ffprobe == null)
        {
            return StatusCode(StatusCodes.Status406NotAcceptable);
        }

        var fileInfo = new FileInfo(file.Path);

        string hash;
        using (var md5 = MD5.Create())
        await using (var stream = fileInfo.OpenRead())
        {
            hash = Convert.ToHexStringLower(await md5.ComputeHashAsync(stream));
        }

        var media = MediaEntity.Create(
            fileInfo,
            ffprobe.Value.response,
            request,
            hash, ffprobe.Value.mime,
            cast,
            directors,
            genres,
            producers,
            writers,
            thumbnail: request.Thumbnail);

        var newFilePath = mediaConfig.MediaFileLocation(media);
        if (System.IO.File.Exists(newFilePath))
        {
            return StatusCode(StatusCodes.Status409Conflict);
        }

        await context.Media.AddAsync(media);

        await nfo.Save(media, mediaConfig.MediaFileLocation(media, ".nfo"));

        if (request.Thumbnail != null && ffprobe.Value.mime.StartsWith("video/", StringComparison.InvariantCulture))
        {
            var thumbnailLocation = mediaConfig.MediaFileLocation(media, ".jpg");
            if (!await ffmpeg.TryExtractThumbnail(file.Path,
                outputPath: thumbnailLocation,
                at: TimeSpan.FromSeconds(request.Thumbnail.Value)))
            {
                return StatusCode(StatusCodes.Status406NotAcceptable);
            }

            System.IO.File.Copy(thumbnailLocation,
                destFileName: mediaConfig.MediaFileLocation(media, "-fanart.jpg"), true);
        }

        await context.SaveChangesAsync();

        System.IO.File.Move(file.Path, newFilePath);

        return media.ToReadModel(mediaConfig);
    }

    /// <summary>
    /// Starts re-encoding a video in the import directory so it plays on iOS devices (see <see cref="ReencodeService"/>)
    /// and returns its status. The result is written next to it as <c>&lt;name&gt;-re-encoded.mp4</c> and the original
    /// file is moved into the deleted directory. When the file is already being re-encoded, the status of that
    /// re-encode is returned instead. Poll <see cref="GetReencodeStatus"/> until the state is no longer <c>Running</c>.
    /// </summary>
    [HttpPost("file/{name}/reencode")]
    public ActionResult<ReencodeStatus> Reencode(string name)
    {
        if (!mediaConfig.TryToGetFile(name, out var file))
        {
            return NotFound();
        }

        if (!file.Extension.Mime.StartsWith("video/", StringComparison.InvariantCulture))
        {
            return StatusCode(StatusCodes.Status406NotAcceptable);
        }

        if (!IsReencoding(name)
            && System.IO.File.Exists(Path.Combine(mediaConfig.ImportDirectory!, ReencodeService.ImportReencodeFileName(name))))
        {
            return StatusCode(StatusCodes.Status409Conflict);
        }

        var status = reencodeService.StartImport(name);

        return AcceptedAtAction(nameof(GetReencodeStatus), new {name}, status);
    }

    [HttpGet("file/{name}/reencode")]
    public ActionResult<ReencodeStatus> GetReencodeStatus(string name) =>
        reencodeService.GetImportStatus(name) is { } status ? status : NotFound();

    bool IsReencoding(string name) => reencodeService.GetImportStatus(name)?.State == ReencodeState.Running;
}
