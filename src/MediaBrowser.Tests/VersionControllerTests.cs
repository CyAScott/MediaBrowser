namespace MediaBrowser;

/// <summary>
/// Integration tests for <see cref="VersionController"/>.
/// </summary>
public class VersionControllerTests
{
    [Test(Description = "Test that the version endpoint requires authentication and returns the application version.")]
    public async Task Test()
    {
        await using var factory = new MediaBrowserWebApplicationFactory();
        await factory.StartServerAsync();

        using var client = factory.CreateClient();

        using var anonymousResponse = await client.GetAsync("/api/version");
        anonymousResponse.StatusCode.ShouldBe(System.Net.HttpStatusCode.Unauthorized,
            "The version endpoint should require authentication.");

        using (var scope = factory.Services.CreateScope())
        {
            await using var db = scope.ServiceProvider.GetRequiredService<MediaDbContext>();
            var user = (await db.Users.FirstAsync()).ToReadModel();
            client.DefaultRequestHeaders.Authorization = new("Bearer", factory.GetJwtForTestUser(user));
        }

        var response = await client.GetAsync<VersionReadModel>("/api/version");
        await response.EnsureSuccessStatusCode();
        var version = response.Content.ShouldNotBeNull("The version should be returned.");
        version.Version.ShouldNotBeNullOrWhiteSpace("The version should not be empty.");
        version.Version.ShouldNotContain('+', customMessage: "Build metadata should be removed from the version.");
        version.InformationalVersion.ShouldStartWith(version.Version,
            customMessage: "The informational version should start with the version.");
    }

    [TestCase("1.2.3+Branch.main.Sha.abc", "1.2.3", Description = "Build metadata is removed from the version.")]
    [TestCase("1.2.3-beta.4", "1.2.3-beta.4", Description = "A version without build metadata is unchanged.")]
    public void CreateVersionTest(string informationalVersion, string expected)
    {
        var version = VersionController.CreateVersion(informationalVersion);
        version.Version.ShouldBe(expected, "The version should not include build metadata.");
        version.InformationalVersion.ShouldBe(informationalVersion, "The informational version should be unchanged.");
    }

}
