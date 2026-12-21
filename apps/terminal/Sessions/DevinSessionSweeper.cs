using System.Diagnostics;
using System.Text.Json;
using System.Text.Json.Serialization;
using JobPilot.Terminal.Common;
using JobPilot.Terminal.Hosting;
using JobPilot.Terminal.Install;
using JobPilot.Terminal.Providers;
using JobPilot.Terminal.Providers.Codex;

namespace JobPilot.Terminal.Sessions;

/// <summary>
/// Deletes stale devin CLI session rows for the install working dir. `devin rm` refuses live
/// sessions itself; the host-side lock check is a second guard for builds where that is unproven.
/// Every failure is logged and swallowed - the sweep must never reach the host or a spawn path.
/// </summary>
public sealed class DevinSessionSweeper : BackgroundService
{
    private static readonly TimeSpan SweepInterval = TimeSpan.FromHours(6);

    // Lets Kestrel finish binding before the first sweep spawns the CLI.
    private static readonly TimeSpan StartupDelay = TimeSpan.FromMinutes(1);

    private static readonly TimeSpan MinAge = TimeSpan.FromHours(1);
    private static readonly TimeSpan CallTimeout = TimeSpan.FromSeconds(30);

    /// <summary>One `devin` CLI call pinned to the sweep working dir.</summary>
    internal delegate Task<ProbeOutput> DevinCliRunner(
        string file, IReadOnlyList<string> args, string workingDirectory, CancellationToken ct);

    private readonly HostInstall install;
    private readonly ILogger<DevinSessionSweeper> logger;
    private readonly Func<string, string?> resolve;
    private readonly DevinCliRunner run;
    private readonly IReadOnlyList<string> dataDirCandidates;
    private readonly CancellationTokenSource lifetime = new();
    private int sweeping;

    public DevinSessionSweeper(HostInstall install, ILogger<DevinSessionSweeper> logger)
        : this(install, logger, ExecutablePath.Find, null, null)
    {
    }

    internal DevinSessionSweeper(
        HostInstall install,
        ILogger<DevinSessionSweeper> logger,
        Func<string, string?>? resolve,
        DevinCliRunner? run,
        IReadOnlyList<string>? dataDirCandidates)
    {
        this.install = install;
        this.logger = logger;
        this.resolve = resolve ?? ExecutablePath.Find;
        this.run = run ?? ((file, args, cwd, ct) => ProcessRunner.RunAsync(file, args, cwd, CallTimeout, ct));
        this.dataDirCandidates = dataDirCandidates ?? DefaultDataDirCandidates();
    }

    /// <summary>Fire-and-forget sweep for the on-start trigger; never blocks the caller.</summary>
    public void SweepForNewSession(InstallPaths paths) => _ = SweepAsync(paths, lifetime.Token);

    public override async Task StopAsync(CancellationToken cancellationToken)
    {
        lifetime.Cancel();
        await base.StopAsync(cancellationToken);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            await Task.Delay(StartupDelay, stoppingToken);
            using var timer = new PeriodicTimer(SweepInterval);
            do
            {
                if (install.Paths is { } paths)
                {
                    await SweepAsync(paths, stoppingToken);
                }
            }
            while (await timer.WaitForNextTickAsync(stoppingToken));
        }
        catch (OperationCanceledException)
        {
        }
    }

    /// <summary>One sweep pass. Single-flight; every failure is logged and swallowed.</summary>
    public async Task SweepAsync(InstallPaths paths, CancellationToken ct)
    {
        if (Interlocked.Exchange(ref sweeping, 1) == 1)
        {
            return;
        }

        try
        {
            await SweepCoreAsync(paths, ct);
        }
        catch (OperationCanceledException)
        {
        }
        catch (Exception ex)
        {
            logger.LogWarning(ex, "Devin session sweep failed.");
        }
        finally
        {
            Volatile.Write(ref sweeping, 0);
        }
    }

    private async Task SweepCoreAsync(InstallPaths paths, CancellationToken ct)
    {
        if (resolve(Provider.Devin.Executable) is not { } path)
        {
            return;
        }

        var (file, listArgs) = ProviderVersionProbe.Launch(
            path, ["list", "--format", "json"], ExecutablePath.NeedsShell(path));
        var list = await run(file, listArgs, paths.WorkingDir, ct);
        if (list.TimedOut || list.ExitCode != 0)
        {
            logger.LogWarning("Devin session sweep: `devin list` failed (exit {Code}, timed out {TimedOut}).", list.ExitCode, list.TimedOut);
            return;
        }

        DevinSessionRow[]? rows;
        try
        {
            rows = JsonSerializer.Deserialize<DevinSessionRow[]>(list.Stdout, AppJsonContext.Default.DevinSessionRowArray);
        }
        catch (JsonException ex)
        {
            logger.LogWarning(ex, "Devin session sweep: `devin list` output was not a session array; sweep aborted.");
            return;
        }

        if (rows is null)
        {
            return;
        }

        var dataDir = ResolveDataDir(dataDirCandidates);
        var workingDir = Canonicalize(paths.WorkingDir);
        var deleted = 0;
        var skipped = 0;

        foreach (var row in rows)
        {
            try
            {
                if (await SweepRowAsync(row, path, paths.WorkingDir, workingDir, dataDir, ct))
                {
                    deleted++;
                }
                else
                {
                    skipped++;
                }
            }
            catch (OperationCanceledException)
            {
                throw;
            }
            catch (Exception ex)
            {
                skipped++;
                logger.LogWarning(ex, "Devin session sweep: row processing failed; continuing.");
            }
        }

        logger.LogInformation("Devin session sweep: {Deleted} session(s) removed, {Skipped} skipped.", deleted, skipped);
    }

    /// <summary>Returns true when the row's session was deleted.</summary>
    private async Task<bool> SweepRowAsync(
        DevinSessionRow row,
        string devinPath,
        string workingDir,
        string canonicalWorkingDir,
        string? dataDir,
        CancellationToken ct)
    {
        var id = row.Id;
        if (string.IsNullOrEmpty(id)
            || id.Contains("..", StringComparison.Ordinal)
            || id.Contains(Path.DirectorySeparatorChar)
            || id.Contains(Path.AltDirectorySeparatorChar))
        {
            logger.LogWarning("Devin session sweep: skipping row with unusable id {Id}.", id);
            return false;
        }

        if (row.LastActivityAt is not { } activity)
        {
            return false;
        }

        if (row.WorkingDirectory is null
            || !string.Equals(Canonicalize(row.WorkingDirectory), canonicalWorkingDir, PathComparison))
        {
            logger.LogWarning("Devin session sweep: skipping {Id}: working_directory does not match {Dir}.", id, workingDir);
            return false;
        }

        if (DateTimeOffset.UtcNow - DateTimeOffset.FromUnixTimeSeconds(activity) <= MinAge)
        {
            return false;
        }

        if (dataDir is not null && LockHeldByLiveProcess(dataDir, id))
        {
            return false;
        }

        var (rmFile, rmArgs) = ProviderVersionProbe.Launch(devinPath, ["rm", "--force", id], ExecutablePath.NeedsShell(devinPath));
        var rm = await run(rmFile, rmArgs, workingDir, ct);
        if (rm.TimedOut || rm.ExitCode != 0)
        {
            return false;
        }

        if (dataDir is not null)
        {
            DeleteOrphans(dataDir, id);
        }

        return true;
    }

    private void DeleteOrphans(string dataDir, string id)
    {
        TryDeleteDirectory(Path.Combine(dataDir, "sessions", id));
        TryDeleteFile(Path.Combine(dataDir, "transcripts", $"{id}.json"));
        TryDeleteFile(Path.Combine(dataDir, "session_locks", $"{id}.lock"));
    }

    private static StringComparison PathComparison =>
        OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;

    private static bool LockHeldByLiveProcess(string dataDir, string id)
    {
        try
        {
            var lockPath = Path.Combine(dataDir, "session_locks", $"{id}.lock");
            if (!File.Exists(lockPath)
                || !int.TryParse(File.ReadAllText(lockPath).Trim(), out var pid))
            {
                return false;
            }

            using var process = Process.GetProcessById(pid);
            return !process.HasExited;
        }
        catch
        {
            // Unreadable lock or a dead pid both mean "not held" - rm's own refusal is the backstop.
            return false;
        }
    }

    private void TryDeleteDirectory(string path)
    {
        try
        {
            if (Directory.Exists(path))
            {
                Directory.Delete(path, recursive: true);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // A locked or in-use file is picked up by a later sweep.
        }
    }

    private void TryDeleteFile(string path)
    {
        try
        {
            if (File.Exists(path))
            {
                File.Delete(path);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            // Same tolerance as TryDeleteDirectory.
        }
    }

    /// <summary>First candidate holding sessions.db wins; else first existing dir; else none.</summary>
    internal static string? ResolveDataDir(IReadOnlyList<string> candidates)
    {
        string? firstExisting = null;
        foreach (var candidate in candidates)
        {
            if (!Directory.Exists(candidate))
            {
                continue;
            }

            firstExisting ??= candidate;
            if (File.Exists(Path.Combine(candidate, "sessions.db")))
            {
                return candidate;
            }
        }

        return firstExisting;
    }

    private static string Canonicalize(string path)
    {
        var full = Path.GetFullPath(path);
        try
        {
            return new DirectoryInfo(full).ResolveLinkTarget(returnFinalTarget: true)?.FullName ?? full;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException or ArgumentException)
        {
            return full;
        }
    }

    private static IReadOnlyList<string> DefaultDataDirCandidates()
    {
        var candidates = new List<string>();
        if (Environment.GetEnvironmentVariable("XDG_DATA_HOME") is { Length: > 0 } xdg)
        {
            candidates.Add(Path.Combine(xdg, "devin", "cli"));
        }

        if ((Environment.GetEnvironmentVariable("HOME") ?? Environment.GetEnvironmentVariable("USERPROFILE"))
            is { Length: > 0 } home)
        {
            candidates.Add(Path.Combine(home, ".local", "share", "devin", "cli"));
        }

        if (Environment.GetEnvironmentVariable("APPDATA") is { Length: > 0 } appData)
        {
            candidates.Add(Path.Combine(appData, "devin", "cli"));
        }

        return candidates;
    }
}

/// <summary>`devin list --format json` row; only the fields the sweep reads are modeled.</summary>
internal sealed class DevinSessionRow
{
    [JsonPropertyName("id")]
    public string? Id { get; set; }

    [JsonPropertyName("working_directory")]
    public string? WorkingDirectory { get; set; }

    [JsonPropertyName("last_activity_at")]
    public long? LastActivityAt { get; set; }
}
