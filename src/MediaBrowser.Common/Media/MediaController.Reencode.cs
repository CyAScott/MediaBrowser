namespace MediaBrowser.Media;

public partial class MediaController
{
    /// <summary>
    /// Starts re-encoding a video so it plays on iOS devices (see <see cref="ReencodeService"/>) and returns its status.
    /// When the media is already being re-encoded, the status of that re-encode is returned instead.
    /// Poll <see cref="GetReencodeStatus"/> until the state is no longer <c>Running</c>.
    /// </summary>
    [HttpPost("{id:guid}/reencode")]
    public async Task<ActionResult<ReencodeStatus>> Reencode(Guid id)
    {
        var media = await context.Media.AsNoTracking().FirstOrDefaultAsync(m => m.Id == id);
        if (media == null)
        {
            return NotFound();
        }

        // Chapters share their parent's file, so only the parent can be re-encoded
        if (media.ParentId != null || !media.Mime.StartsWith("video/", StringComparison.InvariantCulture))
        {
            return StatusCode(StatusCodes.Status406NotAcceptable);
        }

        var status = reencodeService.Start(id);

        return AcceptedAtAction(nameof(GetReencodeStatus), new {id}, status);
    }

    [HttpGet("{id:guid}/reencode")]
    public ActionResult<ReencodeStatus> GetReencodeStatus(Guid id) =>
        reencodeService.GetStatus(id) is { } status ? status : NotFound();
}
