namespace MediaBrowser.Network;

/// <summary>
/// Integration tests for the CORS policy configured by <see cref="CorsInstaller"/>.
/// </summary>
public class CorsTests
{
    const string _allowedOrigin = "https://app.example.com";
    const string _secondAllowedOrigin = "https://other.example.org";
    const string _wildcardSubdomainOrigin = "https://media.wild.example.net";
    const string _disallowedOrigin = "https://evil.example.com";

    static MediaBrowserWebApplicationFactory CreateFactory(string? allowedOrigins)
    {
        var factory = new MediaBrowserWebApplicationFactory();
        if (allowedOrigins is not null)
        {
            factory.ConfigurationFiles.Add(new()
            {
                {
                    "cors", new JsonObject
                    {
                        {"allowedOrigins", allowedOrigins}
                    }
                }
            });
        }
        return factory;
    }

    static HttpRequestMessage CreatePreflight(string origin) => new(HttpMethod.Options, "/api/version")
    {
        Headers =
        {
            {HeaderNames.Origin, origin},
            {HeaderNames.AccessControlRequestMethod, "GET"},
            {HeaderNames.AccessControlRequestHeaders, "authorization,content-type"}
        }
    };

    [Test(Description = "Test that preflight requests from each configured origin are allowed with credentials and without authentication.")]
    [TestCase(_allowedOrigin)]
    [TestCase(_secondAllowedOrigin)]
    [TestCase(_wildcardSubdomainOrigin)]
    public async Task PreflightAllowedOriginTest(string origin)
    {
        await using var factory = CreateFactory($" {_allowedOrigin}/ , {_secondAllowedOrigin};https://*.wild.example.net");
        await factory.StartServerAsync();
        using var client = factory.CreateClient();

        using var request = CreatePreflight(origin);
        using var response = await client.SendAsync(request);

        response.StatusCode.ShouldBe(HttpStatusCode.NoContent, "A preflight from an allowed origin should succeed without a JWT.");
        response.Headers.GetValues(HeaderNames.AccessControlAllowOrigin).Single()
            .ShouldBe(origin, "The allowed origin should be echoed back.");
        response.Headers.GetValues(HeaderNames.AccessControlAllowCredentials).Single()
            .ShouldBe("true", "Credentials should be allowed so cookies are sent with fetch calls.");
        response.Headers.GetValues(HeaderNames.AccessControlAllowHeaders).Single()
            .ShouldContain("authorization", Case.Insensitive, "Requested headers should be allowed.");
    }

    [Test(Description = "Test that an actual cross-origin request from an allowed origin returns CORS headers and still requires authentication.")]
    public async Task ActualRequestAllowedOriginTest()
    {
        await using var factory = CreateFactory(_allowedOrigin);
        await factory.StartServerAsync();
        using var client = factory.CreateClient();

        using var anonymousRequest = new HttpRequestMessage(HttpMethod.Get, "/api/version");
        anonymousRequest.Headers.Add(HeaderNames.Origin, _allowedOrigin);
        using var anonymousResponse = await client.SendAsync(anonymousRequest);
        anonymousResponse.StatusCode.ShouldBe(HttpStatusCode.Unauthorized, "CORS should not bypass authentication.");

        using var request = new HttpRequestMessage(HttpMethod.Get, "/api/version");
        request.Headers.Add(HeaderNames.Origin, _allowedOrigin);
        request.Headers.Authorization = new("Bearer", factory.GetJwtForTestUser());
        using var response = await client.SendAsync(request);

        response.StatusCode.ShouldBe(HttpStatusCode.OK, "An authenticated cross-origin request should succeed.");
        response.Headers.GetValues(HeaderNames.AccessControlAllowOrigin).Single()
            .ShouldBe(_allowedOrigin, "The allowed origin should be echoed back.");
    }

    [Test(Description = "Test that origins not in the configured list do not receive CORS headers.")]
    public async Task DisallowedOriginTest()
    {
        await using var factory = CreateFactory(_allowedOrigin);
        await factory.StartServerAsync();
        using var client = factory.CreateClient();

        using var request = CreatePreflight(_disallowedOrigin);
        using var response = await client.SendAsync(request);

        response.Headers.Contains(HeaderNames.AccessControlAllowOrigin)
            .ShouldBeFalse("A disallowed origin should not receive an Access-Control-Allow-Origin header.");
    }

    [Test(Description = "Test that no origins are allowed when CORS is not configured.")]
    public async Task NotConfiguredTest()
    {
        await using var factory = CreateFactory(null);
        await factory.StartServerAsync();
        using var client = factory.CreateClient();

        using var request = CreatePreflight(_allowedOrigin);
        using var response = await client.SendAsync(request);

        response.Headers.Contains(HeaderNames.AccessControlAllowOrigin)
            .ShouldBeFalse("No origin should be allowed when cors:allowedOrigins is empty.");
    }

    [Test(Description = "Test that the origins API requires authentication and returns the configured origins.")]
    public async Task GetOriginsTest()
    {
        await using var factory = CreateFactory($"{_allowedOrigin},{_secondAllowedOrigin}");
        await factory.StartServerAsync();
        using var client = factory.CreateClient();
        var corsClient = new CorsClient(client);

        var anonymousResponse = await corsClient.GetOrigins();
        anonymousResponse.StatusCode.ShouldBe(HttpStatusCode.Unauthorized, "The origins API should require authentication.");

        client.DefaultRequestHeaders.Authorization = new("Bearer", factory.GetJwtForTestUser());
        var response = await corsClient.GetOrigins();
        await response.EnsureSuccessStatusCode();
        response.Content.ShouldNotBeNull()
            .ShouldBe([_allowedOrigin, _secondAllowedOrigin], "The configured origins should be returned in order.");
    }

    [Test(Description = "Test that the origins API returns an empty list when CORS is not configured.")]
    public async Task GetOriginsNotConfiguredTest()
    {
        await using var factory = CreateFactory(null);
        await factory.StartServerAsync();
        using var client = factory.CreateClient();
        client.DefaultRequestHeaders.Authorization = new("Bearer", factory.GetJwtForTestUser());

        var response = await new CorsClient(client).GetOrigins();
        await response.EnsureSuccessStatusCode();
        response.Content.ShouldNotBeNull().ShouldBeEmpty("No origins should be returned when cors:allowedOrigins is empty.");
    }

    [Test(Description = "Test that origins can be provided as a configuration array.")]
    public void ArrayConfigurationTest()
    {
        var configuration = new ConfigurationBuilder()
            .AddInMemoryCollection(new Dictionary<string, string?>
            {
                {"cors:allowedOrigins:0", _allowedOrigin},
                {"cors:allowedOrigins:1", $"{_secondAllowedOrigin}/"},
                {"cors:allowedOrigins:2", _allowedOrigin.ToUpperInvariant()}
            })
            .Build();

        new CorsConfig(configuration).AllowedOrigins
            .ShouldBe([_allowedOrigin, _secondAllowedOrigin], "Array entries should be trimmed and de-duplicated.");
    }
}
