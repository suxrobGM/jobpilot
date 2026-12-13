using JobPilot.Terminal.Hosting;
using JobPilot.Terminal.Pilot.Pairing;
using JobPilot.Terminal.Providers;
using JobPilot.Terminal.Sessions;
using Microsoft.AspNetCore.Http.HttpResults;

namespace JobPilot.Terminal.Pilot;

public sealed record PairingRequest(
    string? Provider,
    string? ApiToken,
    string? ApiUrl,
    string? WebUrl,
    string? UserId,
    string? BrowserExtensionToken);

/// <summary>The pilot part of /healthz.</summary>
public sealed record PilotStatus
{
    /// <summary>Whether a pairing is saved; the loop runs whenever one is.</summary>
    public required bool Paired { get; init; }

    /// <summary>The account the host is paired to.</summary>
    public string? UserId { get; init; }

    /// <summary>Set while the user's own typing holds new runs back.</summary>
    public DateTimeOffset? HeldUntil { get; init; }

    public DateTimeOffset? LastCycleAt { get; init; }

    /// <summary><c>ok</c>, <c>empty</c>, or <c>error</c>.</summary>
    public string? LastCycleStatus { get; init; }
}

public static class PilotEndpoints
{
    public static void MapPilotEndpoints(this WebApplication app)
    {
        app.MapPut("/pilot/pairing", async (
            PairingRequest request, PairingStore store, HostStatus status, CancellationToken ct) =>
        {
            var provider = Provider.Parse(request.Provider);
            if (!ApiConnection.TryParse(request.ApiToken, request.ApiUrl, request.WebUrl, out var api, out var problem))
            {
                return (IResult)Problems.BadRequest(problem);
            }

            store.Save(
                new PilotPairing
                {
                    Provider = provider,
                    Api = api,
                    UserId = request.UserId,
                },
                request.BrowserExtensionToken);
            return (IResult)TypedResults.Ok(await status.GetAsync(ct));
        });

        app.MapDelete("/pilot/pairing", async (PairingStore store, HostStatus status, CancellationToken ct) =>
        {
            store.Clear();
            return (IResult)TypedResults.Ok(await status.GetAsync(ct));
        });

        // Ends the hold the user's typing put on new runs.
        app.MapDelete("/pilot/hold", async (TerminalSession terminal, HostStatus status, CancellationToken ct) =>
        {
            terminal.ResetLastUserInput();
            return (IResult)TypedResults.Ok(await status.GetAsync(ct));
        });
    }
}
