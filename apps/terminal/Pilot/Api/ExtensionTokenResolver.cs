using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Text.Json;
using JobPilot.Terminal.Hosting;
using JobPilot.Terminal.Install;
using JobPilot.Terminal.Install.Updates;
using JobPilot.Terminal.Pilot.Pairing;
using JobPilot.Terminal.Sessions;

namespace JobPilot.Terminal.Pilot.Api;

/// <summary>The aggregate behind the web's api.user.get(); the host only needs the id and the token.</summary>
internal sealed record UserDetailUser
{
    public string? Id { get; init; }
    public string? BrowserExtensionToken { get; init; }
}

internal sealed record UserDetailResponse
{
    public UserDetailUser? User { get; init; }
}

/// <summary>Resolves the Playwright Extension token for a spawn: fresh fetch, then the request body, then pilot.json.</summary>
public sealed class ExtensionTokenResolver(HttpClient http, PairingStore store, IHostSelfUpdate selfUpdate, ILogger<ExtensionTokenResolver> logger)
{
    private static readonly TimeSpan FetchTimeout = TimeSpan.FromSeconds(5);

    /// <summary>bodyToken comes only from /sessions/start; pilot spawns pass null. Returns the env value.</summary>
    public async Task<string> ResolveAsync(ApiConnection credential, string? bodyToken, CancellationToken ct)
    {
        var pairing = store.Current;
        var user = await FetchAsync(credential, ct);

        // The pairing's own account is proven by the fetched user id or by the same PAT the pairing stored;
        // another account's spawn gets its token in its env but never rewrites pilot.json.
        var ownAccount = pairing is not null
            && ((user?.Id is not null && user.Id == pairing.UserId) || credential.Token == pairing.Api.Token);

        var resolved = user?.BrowserExtensionToken ?? bodyToken ?? pairing?.BrowserExtensionToken ?? "";

        // Fetched values ("" included) update the cache; a body "" clears it. A fieldless response and any
        // other body value are env-only, and no write ever happens without a pairing.
        var write = user?.BrowserExtensionToken ?? (bodyToken is "" ? "" : null);
        if (ownAccount && write is not null && write != pairing!.BrowserExtensionToken)
        {
            store.TryUpdateExtensionToken(pairing.UserId, write);
        }

        return resolved;
    }

    private async Task<UserDetailUser?> FetchAsync(ApiConnection credential, CancellationToken ct)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(ct);
        timeout.CancelAfter(FetchTimeout);
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, $"{credential.Url}/api/user");
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", credential.Token);
            request.Headers.Add("x-jobpilot-version", HostInstall.HostVersion);

            using var response = await http.SendAsync(request, timeout.Token);
            if (response.StatusCode == HttpStatusCode.UpgradeRequired)
            {
                selfUpdate.Start();
                return null;
            }

            if (!response.IsSuccessStatusCode)
            {
                return null;
            }

            return (await response.Content.ReadFromJsonAsync(AppJsonContext.Default.UserDetailResponse, timeout.Token))?.User;
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return null;
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException)
        {
            logger.LogDebug(ex, "The extension token fetch failed; falling back to the request or cached value.");
            return null;
        }
    }
}
