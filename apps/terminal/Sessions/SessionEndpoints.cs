using JobPilot.Terminal.Hosting;
using JobPilot.Terminal.Providers;
using JobPilot.Terminal.Sessions.Relay;
using Microsoft.AspNetCore.Http.HttpResults;

namespace JobPilot.Terminal.Sessions;

public sealed record StartSessionRequest(int Cols, int Rows, string? Provider, string? ApiToken, string? ApiUrl, string? WebUrl);
public sealed record BrowserModeRequest(bool? Visible);

public static class SessionEndpoints
{
    public static void MapSessionEndpoints(this WebApplication app)
    {
        app.MapPost("/sessions/start", Results<Ok<StatusResponse>, ProblemHttpResult> (
            StartSessionRequest request, TerminalSession session, HostStatus status) =>
        {
            if (!TerminalSize.IsValid(request.Cols, request.Rows))
            {
                return Problems.BadRequest($"cols and rows must each be between {TerminalSize.MinSize} and {TerminalSize.MaxSize}.");
            }

            if (!ApiConnection.TryParse(request.ApiToken, request.ApiUrl, request.WebUrl, out var api, out var problem))
            {
                return Problems.BadRequest(problem);
            }

            session.Start(Provider.Parse(request.Provider), request.Cols, request.Rows, api);
            return TypedResults.Ok(status.Get());
        });

        app.MapPut("/sessions/browser-mode", Results<Ok<StatusResponse>, ProblemHttpResult> (
            BrowserModeRequest request, TerminalSession session, HostStatus status) =>
        {
            if (request.Visible is not { } visible)
            {
                return Problems.BadRequest("visible must be true or false.");
            }

            session.SetBrowserVisible(visible);
            return TypedResults.Ok(status.Get());
        });

        app.MapDelete("/sessions/current", (TerminalSession session, HostStatus status) =>
        {
            session.Stop();
            return TypedResults.Ok(status.Get());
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
}
