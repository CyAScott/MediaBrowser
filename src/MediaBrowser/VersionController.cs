using System.Reflection;

namespace MediaBrowser;

[ApiController, Route("api/[controller]")]
public class VersionController : ControllerBase
{
    static readonly VersionReadModel _version = CreateVersion(
        typeof(VersionController).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion
        ?? typeof(VersionController).Assembly.GetName().Version?.ToString()
        ?? "unknown");

    /// <summary>
    /// Gets the version of the running application.
    /// </summary>
    [HttpGet]
    public ActionResult<VersionReadModel> Get() => _version;

    /// <summary>
    /// Creates the version model from an assembly informational version such as "1.2.3+Branch.main.Sha.abc".
    /// </summary>
    public static VersionReadModel CreateVersion(string informationalVersion)
    {
        // Build metadata (e.g. "+Branch.main.Sha.abc123") follows a '+'.
        var plusIndex = informationalVersion.IndexOf('+');
        return new()
        {
            Version = plusIndex < 0 ? informationalVersion : informationalVersion[..plusIndex],
            InformationalVersion = informationalVersion
        };
    }
}

[ExcludeFromCodeCoverage(Justification = "POCO")]
public record VersionReadModel
{
    public required string Version { get; init; }
    public required string InformationalVersion { get; init; }
}
