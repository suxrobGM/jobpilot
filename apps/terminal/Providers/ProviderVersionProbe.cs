using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text.RegularExpressions;
using JobPilot.Terminal.Providers.Codex;
using JobPilot.Terminal.Sessions.Pty;

namespace JobPilot.Terminal.Providers;

/// <summary>One probe result: the parsed version (when readable) and its verdict against the declared range.</summary>
public sealed record ProviderVersion(string? Version, string Status)
{
    public const string Supported = "supported";
    public const string TooOld = "tooOld";
    public const string TooNew = "tooNew";
    public const string Unknown = "unknown";
}

internal sealed record ProbeOutput(int ExitCode, string Stdout, bool TimedOut = false);

/// <summary>Runs the version command; throws when the process cannot start.</summary>
internal delegate Task<ProbeOutput> ProbeRunner(string file, IReadOnlyList<string> args, CancellationToken ct);

/// <summary>
/// Reads a provider CLI's version once per cache window. Best-effort by design: every failure is
/// <see cref="ProviderVersion.Unknown"/> and never throws, because it answers /healthz.
/// </summary>
public sealed class ProviderVersionProbe
{
    private static readonly TimeSpan CacheFor = TimeSpan.FromHours(1);
    private static readonly TimeSpan Budget = TimeSpan.FromSeconds(5);
    private static readonly Regex VersionToken = new(@"\d+(\.\d+){1,2}", RegexOptions.Compiled);
    private static readonly Regex BareTokenLine = new(
        @"^(v?\d+(?:\.\d+){1,2})(?:\s+\([0-9a-f]+\))?$",
        RegexOptions.Compiled | RegexOptions.IgnoreCase);

    private readonly ConcurrentDictionary<string, CacheEntry> cache = new();
    private readonly ProbeRunner run;
    private readonly Func<string, string?> resolve;
    private readonly TimeProvider time;
    private readonly Lock sync = new();

    public ProviderVersionProbe() : this(RunProcess, TimeProvider.System)
    {
    }

    internal ProviderVersionProbe(ProbeRunner run, TimeProvider time, Func<string, string?>? resolve = null)
    {
        this.run = run;
        this.resolve = resolve ?? ExecutablePath.Find;
        this.time = time;
    }

    /// <summary>Null for a provider that declares no range - it is never spawned.</summary>
    public async Task<ProviderVersion?> GetAsync(Provider provider, CancellationToken ct)
    {
        if (provider.SupportedVersions is not { } range)
        {
            return null;
        }

        var entry = EntryFor(provider, range);
        return await entry.Value.WaitAsync(ct);
    }

    private CacheEntry EntryFor(Provider provider, ProviderVersionRange range)
    {
        lock (sync)
        {
            var now = time.GetUtcNow();
            if (cache.TryGetValue(provider.Id, out var existing) && existing.ExpiresAt > now)
            {
                return existing;
            }

            // Not tied to the caller: the result is shared, and the 5s budget bounds it anyway.
            var fresh = new CacheEntry(ProbeAsync(provider, range, CancellationToken.None), now + CacheFor);
            cache[provider.Id] = fresh;
            return fresh;
        }
    }

    private async Task<ProviderVersion> ProbeAsync(
        Provider provider,
        ProviderVersionRange range,
        CancellationToken ct)
    {
        try
        {
            if (resolve(provider.Executable) is not { } path)
            {
                return Unknown();
            }

            var (file, args) = Launch(path, provider.VersionArgs, ExecutablePath.NeedsShell(path));
            using var budget = CancellationTokenSource.CreateLinkedTokenSource(ct);
            budget.CancelAfter(Budget);

            var output = await run(file, args, budget.Token);
            if (output.TimedOut || output.ExitCode != 0)
            {
                return Unknown();
            }

            return Parse(output.Stdout, provider.VersionLinePrefix) is { } version
                ? new ProviderVersion(version, Compare(version, range))
                : Unknown();
        }
        catch
        {
            // A probe must never reach the status endpoint as a failure; the banner is advisory.
            return Unknown();
        }
    }

    private static ProviderVersion Unknown() => new(null, ProviderVersion.Unknown);

    /// <summary>A Windows shim needs the interpreter, and cmd strips the first and last quote.</summary>
    internal static (string File, IReadOnlyList<string> Args) Launch(string path, string[] args, bool needsShell) =>
        needsShell
            ? ("cmd.exe", ["/c", $"\"\"{path}\" {string.Join(' ', args)}\""])
            : (path, args);

    /// <summary>
    /// The banner line wins; a bare token line is the fallback. A notice embedding its own version
    /// matches neither, so an advertised version can never read as the installed one.
    /// </summary>
    internal static string? Parse(string stdout, string? prefix)
    {
        var lines = stdout.Split('\n');

        if (prefix is not null)
        {
            foreach (var line in lines)
            {
                if (line.StartsWith(prefix, StringComparison.Ordinal) && VersionToken.Match(line) is { Success: true } match)
                {
                    return match.Value;
                }
            }
        }

        foreach (var line in lines)
        {
            // Take the captured token, not the first space-separated word: the hash may follow a tab.
            if (BareTokenLine.Match(line.Trim()) is { Success: true } match)
            {
                return match.Groups[1].Value.TrimStart('v', 'V');
            }
        }

        return null;
    }

    internal static string Compare(string version, ProviderVersionRange range)
    {
        var value = Triple(version);
        if (value < Triple(range.Floor))
        {
            return ProviderVersion.TooOld;
        }

        return value > Triple(range.Ceiling) ? ProviderVersion.TooNew : ProviderVersion.Supported;
    }

    /// <summary>System.Version reads a missing component as -1, so pad to three before comparing.</summary>
    private static Version Triple(string value)
    {
        var parts = value.TrimStart('v', 'V').Split('.');
        int At(int index) => index < parts.Length && int.TryParse(parts[index], out var number) ? number : 0;
        return new Version(At(0), At(1), At(2));
    }

    private static async Task<ProbeOutput> RunProcess(
        string file,
        IReadOnlyList<string> args,
        CancellationToken ct)
    {
        var info = new ProcessStartInfo(file)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };

        foreach (var arg in args)
        {
            info.ArgumentList.Add(arg);
        }

        // Same PATH repair the PTY child gets; a protocol-activated host inherits a stripped one.
        foreach (var (key, value) in PtyEnvironment.BuildOverrides())
        {
            info.Environment[key] = value;
        }

        using var process = Process.Start(info) ?? throw new InvalidOperationException($"could not start {file}");
        var stdout = process.StandardOutput.ReadToEndAsync(CancellationToken.None);
        _ = process.StandardError.ReadToEndAsync(CancellationToken.None);

        try
        {
            await process.WaitForExitAsync(ct);
            return new ProbeOutput(process.ExitCode, await stdout);
        }
        catch (OperationCanceledException)
        {
            // The shell dies with the tree; a cmd.exe-wrapped CLI would outlive a shell-only kill.
            if (!process.HasExited)
            {
                process.Kill(entireProcessTree: true);
            }

            return new ProbeOutput(-1, string.Empty, TimedOut: true);
        }
    }

    private sealed record CacheEntry(Task<ProviderVersion> Value, DateTimeOffset ExpiresAt);
}
