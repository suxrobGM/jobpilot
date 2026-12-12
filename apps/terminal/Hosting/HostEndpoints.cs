namespace JobPilot.Terminal.Hosting;

/// <summary>Acknowledges /shutdown; the process exits shortly after this response flushes.</summary>
public sealed record ShutdownResult(bool Ok);

public static class HostEndpoints
{
    public static void MapHostEndpoints(this WebApplication app)
    {
        app.MapGet("/healthz", async (HostStatus status, CancellationToken ct) =>
            TypedResults.Ok(await status.GetAsync(ct)));

        // Stopping the host stops the session; pilot.json survives, so the next start stays paired and resumes.
        app.MapPost("/shutdown", (IHostApplicationLifetime lifetime) =>
        {
            lifetime.StopAfterResponse();
            return TypedResults.Ok(new ShutdownResult(Ok: true));
        });
    }
}
