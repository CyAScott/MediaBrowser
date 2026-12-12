namespace MediaBrowser.Network;

public class CorsClient(HttpClient client)
{
    public Task<HttpResponseMessage<IReadOnlyList<string>>> GetOrigins() =>
        client.GetAsync<IReadOnlyList<string>>("/api/cors/origins");
}
