namespace MediaBrowser.Network;

[ExcludeFromCodeCoverage(Justification = "POCO")]
public class CorsConfig(IConfiguration configuration)
{
    /// <summary>
    /// Origins (scheme + host + optional port) allowed to make cross-origin requests.
    /// Read from <c>cors:allowedOrigins</c> as either a comma/semicolon separated string
    /// (e.g. <c>cors__allowedOrigins=https://a.example.com,https://b.example.com</c>)
    /// or an array (e.g. <c>cors__allowedOrigins__0=https://a.example.com</c>).
    /// </summary>
    public IReadOnlyList<string> AllowedOrigins { get; } = ParseOrigins(configuration.GetSection("cors:allowedOrigins"));

    static string[] ParseOrigins(IConfigurationSection section) =>
        new[] { section.Value }
            .Concat(section.GetChildren().Select(c => c.Value))
            .SelectMany(v => (v ?? string.Empty).Split([',', ';'], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries))
            .Select(o => o.TrimEnd('/'))
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .ToArray();
}
