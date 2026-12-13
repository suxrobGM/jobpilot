using JobPilot.Terminal.Hosting;
using JobPilot.Terminal.Pilot.Api;
using JobPilot.Terminal.Providers;
using JobPilot.Terminal.Sessions.Relay;
using Microsoft.AspNetCore.Http.HttpResults;

namespace JobPilot.Terminal.Sessions;

public sealed record StartSessionRequest(
    int Cols,
    int Rows,
    string? Provider,
    string? ApiToken,
    string? ApiUrl,
    string? WebUrl,
    string? BrowserExtensionToken);

public static class SessionEndpoints
{
    public static void MapSessionEndpoints(this WebApplication app)
    {
        app.MapPost("/sessions/start", StartSession);

        app.MapDelete("/sessions/current", async (TerminalSession session, HostStatus status, CancellationToken ct) =>
        {
            session.Stop();
            return (IResult)TypedResults.Ok(await status.GetAsync(ct));
        });

        app.MapGet("/ws", async (HttpContext context, TerminalRelay relay) =>
        {
            if (!context.WebSockets.IsWebSocketRequest)
            {
                context.Response.StatusCode = StatusCodes.Status400BadRequest;
                return;
            }

            using var socket = await context.WebSockets.AcceptWebSocketAsync();
            await relay.ServeAsync(socket, context.RequestAborted);
        });
    }

    private static async Task<Results<Ok<StatusResponse>, ProblemHttpResult>> StartSession(
        StartSessionRequest request,
        TerminalSession session,
        HostStatus status,
        ExtensionTokenResolver extensionTokens,
        CancellationToken ct)
    {
        if (!TerminalSize.IsValid(request.Cols, request.Rows))
        {
            return Problems.BadRequest($"cols and rows must each be between {TerminalSize.MinSize} and {TerminalSize.MaxSize}.");
        }

        if (!ApiConnection.TryParse(request.ApiToken, request.ApiUrl, request.WebUrl, out var api, out var problem))
        {
            return Problems.BadRequest(problem);
        }

        var provider = Provider.Parse(request.Provider);
        // A live session keeps its spawn-time env; only a real spawn fetches a fresh token.
        var extensionToken = session.WouldStart(provider)
            ? await extensionTokens.ResolveAsync(api, request.BrowserExtensionToken, ct)
            : null;
        session.Start(provider, request.Cols, request.Rows, api, extensionToken: extensionToken);
        return TypedResults.Ok(await status.GetAsync(ct));
    }
}
