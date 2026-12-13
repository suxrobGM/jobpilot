using System.Text.Json;
using JobPilot.Terminal.Hosting;
using JobPilot.Terminal.Install;
using JobPilot.Terminal.Providers;
using JobPilot.Terminal.Sessions;

namespace JobPilot.Terminal.Pilot.Pairing;

public sealed class PairingStore
{
    private readonly string filePath;
    private readonly ILogger<PairingStore> logger;
    private readonly Lock sync = new();
    private PilotPairing? current;

    public PairingStore(HostInstall install, ILogger<PairingStore> logger)
    {
        // The install root survives updates (only plugin/ is pruned).
        filePath = Path.Combine(install.Paths?.WorkingDir ?? AppContext.BaseDirectory, "pilot.json");
        this.logger = logger;
        current = Load();
    }

    /// <summary>Raised after every write, outside the lock.</summary>
    public event Action? Changed;

    /// <summary>Null when nothing is saved or pilot.json is unreadable.</summary>
    public PilotPairing? Current
    {
        get
        {
            lock (sync)
            {
                return current;
            }
        }
    }

    /// <param name="browserExtensionToken">The request body's value: a token stores it, "" clears it, and
    /// null keeps the stored value only when the pairing stays on the same account.</param>
    public void Save(PilotPairing pairing, string? browserExtensionToken = null)
    {
        lock (sync)
        {
            var merged = pairing with
            {
                BrowserExtensionToken = browserExtensionToken
                    ?? (pairing.UserId is not null && pairing.UserId == current?.UserId
                        ? current.BrowserExtensionToken
                        : ""),
            };
            Persist(merged);
            current = merged;
        }

        Changed?.Invoke();
    }

    /// <summary>Refreshes the cached extension token from a spawn-time fetch; never creates a pairing.</summary>
    public void TryUpdateExtensionToken(string? expectedUserId, string token)
    {
        lock (sync)
        {
            if (current is null || current.UserId != expectedUserId || current.BrowserExtensionToken == token)
            {
                return;
            }

            var updated = current with { BrowserExtensionToken = token };
            Persist(updated);
            current = updated;
        }

        Changed?.Invoke();
    }

    /// <summary>Unpairs: deletes pilot.json, so the loop parks until the next pairing.</summary>
    public void Clear()
    {
        lock (sync)
        {
            if (current is null)
            {
                return;
            }

            File.Delete(filePath);
            current = null;
        }

        Changed?.Invoke();
    }

    private void Persist(PilotPairing pairing)
    {
        var (token, isProtected) = TokenProtection.Protect(pairing.Api.Token);
        var (extensionToken, _) = TokenProtection.Protect(pairing.BrowserExtensionToken);
        var file = new PairingFile
        {
            Provider = pairing.Provider.Id,
            ApiUrl = pairing.Api.Url,
            WebUrl = pairing.Api.WebUrl,
            UserId = pairing.UserId,
            Token = token,
            BrowserExtensionToken = extensionToken,
            Protected = isProtected,
        };

        var directory = Path.GetDirectoryName(filePath)!;
        Directory.CreateDirectory(directory);

        // Write a temp file and move it over, so a crash never leaves a half-written pilot.json.
        var tempPath = Path.Combine(directory, $".{Path.GetFileName(filePath)}.{Guid.NewGuid():N}.tmp");
        try
        {
            var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write, Share = FileShare.None };
            if (!OperatingSystem.IsWindows())
            {
                options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            }

            using (var stream = new FileStream(tempPath, options))
            {
                JsonSerializer.Serialize(stream, file, AppJsonContext.Default.PairingFile);
                stream.Flush(flushToDisk: true);
            }

            File.Move(tempPath, filePath, overwrite: true);
        }
        catch
        {
            try
            {
                File.Delete(tempPath);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                logger.LogDebug(ex, "Could not remove temporary pairing file {File}.", tempPath);
            }

            throw;
        }
    }

    private PilotPairing? Load()
    {
        if (!File.Exists(filePath))
        {
            return null;
        }

        try
        {
            var file = JsonSerializer.Deserialize(File.ReadAllText(filePath), AppJsonContext.Default.PairingFile);
            if (file is null)
            {
                return null;
            }

            if (TokenProtection.Unprotect(file.Token, file.Protected) is not { } token)
            {
                logger.LogWarning("The pilot token could not be decrypted; treating the pilot as not set up.");
                return null;
            }

            var extensionToken = TokenProtection.Unprotect(file.BrowserExtensionToken, file.Protected);
            if (extensionToken is null)
            {
                // Only the API token gates pairing: a lost extension token just means a re-fetch.
                logger.LogWarning("The browser extension token could not be decrypted; it will be re-fetched.");
                extensionToken = "";
            }

            return new PilotPairing
            {
                Provider = Provider.Parse(file.Provider),
                Api = new ApiConnection(file.ApiUrl, file.WebUrl, token),
                UserId = file.UserId,
                BrowserExtensionToken = extensionToken,
            };
        }
        catch (Exception ex) when (ex is JsonException or IOException or FormatException or ArgumentException)
        {
            logger.LogWarning(ex, "pilot.json is unreadable; treating the pilot as not set up.");
            return null;
        }
    }
}
