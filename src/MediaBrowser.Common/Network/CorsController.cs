namespace MediaBrowser.Network;

[ApiController, Route("api/[controller]")]
public class CorsController(CorsConfig corsConfig) : ControllerBase
{
    /// <summary>
    /// Gets the origins configured in <c>cors:allowedOrigins</c> that may call the API cross-origin.
    /// Entries may contain wildcard subdomains (e.g. <c>https://*.example.com</c>).
    /// </summary>
    [HttpGet("origins")]
    public ActionResult<IReadOnlyList<string>> GetOrigins() => Ok(corsConfig.AllowedOrigins);
}
