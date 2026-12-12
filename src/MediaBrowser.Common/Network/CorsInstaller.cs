namespace MediaBrowser.Network;

public static class CorsInstaller
{
    public static void ConfigureServices(HostBuilderContext context, IServiceCollection services)
    {
        var corsConfig = new CorsConfig(context.Configuration);
        services.AddSingleton(corsConfig);

        services.AddCors(options => options.AddDefaultPolicy(policy =>
        {
            if (corsConfig.AllowedOrigins.Count == 0)
            {
                return;
            }

            policy.WithOrigins([.. corsConfig.AllowedOrigins])
                .SetIsOriginAllowedToAllowWildcardSubdomains()
                .AllowAnyHeader()
                .AllowAnyMethod()
                .AllowCredentials()
                .WithExposedHeaders(
                    HeaderNames.ContentDisposition,
                    HeaderNames.ContentLength,
                    HeaderNames.ContentRange,
                    HeaderNames.AcceptRanges)
                .SetPreflightMaxAge(TimeSpan.FromHours(1));
        }));
    }

    /// <summary>
    /// Must be called after <c>UseRouting</c> and before authentication/authorization
    /// so preflight requests are answered without requiring a JWT.
    /// </summary>
    public static void ConfigureApp(IApplicationBuilder app) => app.UseCors();
}
