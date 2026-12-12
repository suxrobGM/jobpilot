using JobPilot.Terminal.Hosting;
using JobPilot.Terminal.Providers;
using JobPilot.Terminal.Sessions.Relay;
using Microsoft.AspNetCore.Http.HttpResults;

namespace JobPilot.Terminal.Sessions;

public sealed record StartSessionRequest(int Cols, int Rows, string? Provider, string? ApiToken, string? ApiUrl, string? WebUrl);

public static class SessionEndpoints
{
    public static void MapSessionEndpoints(this WebApplication app)
    {
        app.MapPost("/sessions/start", async (
            StartSessionRequest request, TerminalSession session, HostStatus status, CancellationToken ct) =>
        {
            if (!TerminalSize.IsValid(request.Cols, request.Rows))
            {
                return (IResult)Problems.BadRequest($"cols and rows must each be between {TerminalSize.MinSize} and {TerminalSize.MaxSize}.");
            }

            if (!ApiConnection.TryParse(request.ApiToken, request.ApiUrl, request.WebUrl, out var api, out var problem))
            {
                return (IResult)Problems.BadRequest(problem);
            }

            session.Start(Provider.Parse(request.Provider), request.Cols, request.Rows, api);
            return (IResult)TypedResults.Ok(await status.GetAsync(ct));
        });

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
}
