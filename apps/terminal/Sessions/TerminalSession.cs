using System.Text;
using JobPilot.Terminal.Install;
using JobPilot.Terminal.Providers;
using JobPilot.Terminal.Sessions.Pty;
using Pty.Net;

namespace JobPilot.Terminal.Sessions;

/// <summary>How a session ended. A null exit code means it was stopped on request.</summary>
public readonly record struct SessionExit(string ProviderDisplayName, int? ExitCode)
{
    public bool Requested => ExitCode is null;
}

public enum SendResult
{
    Sent,
    NotRunning,
    ProviderMismatch,
}

public sealed record BrowserModeStatus(bool Visible, bool? ActiveVisible);

/// <summary>The one live provider session. Replacing or stopping it disposes its process, so stale exits never land.</summary>
public sealed class TerminalSession : IDisposable
{
    private static readonly byte[] EnterKey = "\r"u8.ToArray();

    // Sending Enter separately keeps provider TUIs from treating it as pasted text.
    private static readonly TimeSpan SubmitKeyDelay = TimeSpan.FromMilliseconds(75);

    private readonly HostInstall install;
    private readonly ScratchCleaner scratch;
    private readonly Func<PtyOptions, IPtyConnection> spawn;
    private readonly ILogger<TerminalSession> logger;
    private readonly Lock sync = new();
    private readonly string? visibleBrowserMarker;
    private bool browserVisible;
    private bool activeBrowserVisible;

    private volatile PtyProcess? current;
    private volatile Provider activeProvider = Provider.Claude;
    private TaskCompletionSource? codexReady;

    public TerminalSession(HostInstall install, ScratchCleaner scratch, ILogger<TerminalSession> logger)
        : this(install, scratch, logger, PtyProcess.SpawnWithPtyNet)
    {
    }

    internal TerminalSession(
        HostInstall install,
        ScratchCleaner scratch,
        ILogger<TerminalSession> logger,
        Func<PtyOptions, IPtyConnection> spawn)
    {
        this.install = install;
        this.scratch = scratch;
        this.logger = logger;
        this.spawn = spawn;
        if (install.Paths is { } paths)
        {
            visibleBrowserMarker = Path.Combine(paths.PlaywrightDir, ".jobpilot-visible-browser");
            browserVisible = File.Exists(visibleBrowserMarker);
        }
    }

    public event Action<byte[]>? Output;

    /// <summary>Raised just before a new process spawns, so replay buffers reset ahead of its output.</summary>
    public event Action? Starting;

    public event Action<SessionExit>? Exited;

    public bool IsRunning => current is not null;

    /// <summary>The running or last started provider.</summary>
    public Provider ActiveProvider => activeProvider;

    internal BrowserModeStatus GetBrowserMode()
    {
        lock (sync)
        {
            return new BrowserModeStatus(browserVisible, current is null ? null : activeBrowserVisible);
        }
    }

    internal void SetBrowserVisible(bool visible)
    {
        lock (sync)
        {
            var marker = visibleBrowserMarker ?? throw new InvalidOperationException("The JobPilot install is incomplete.");
            if (visible)
            {
                Directory.CreateDirectory(Path.GetDirectoryName(marker)!);
                using var file = File.Open(marker, FileMode.OpenOrCreate, FileAccess.Write);
            }
            else if (File.Exists(marker))
            {
                File.Delete(marker);
            }
            browserVisible = visible;
        }
    }

    /// <summary>Starts a provider unless it is already running, replacing any other one.</summary>
    /// <exception cref="PtyStartException">The process could not be spawned.</exception>
    public void Start(Provider provider, int cols, int rows, ApiConnection api)
    {
        lock (sync)
        {
            var paths = install.RequirePaths();
            if (current is not null && provider == activeProvider)
            {
                logger.LogInformation("{Provider} session already running; Start is a no-op.", provider.Id);
                return;
            }

            // Before the outgoing session stops, so a failed preparation leaves it alive.
            provider.PrepareWorkspace(paths);

            if (current is not null)
            {
                logger.LogInformation("Switching terminal provider from {Previous} to {Next}.", activeProvider.Id, provider.Id);
                current.Dispose();
                current = null;
            }

            scratch.CleanForNewSession(paths);
            var args = provider.BuildArgs(paths.PluginDir, logger);
            logger.LogInformation(
                "Starting {Provider}: cwd={Cwd} executable={Executable} args={Args} cols={Cols} rows={Rows}",
                provider.DisplayName,
                paths.WorkingDir,
                provider.Executable,
                string.Join(" ", args),
                cols,
                rows);

            var options = new PtyOptions
            {
                App = provider.Executable,
                CommandLine = args,
                Cwd = paths.WorkingDir,
                Cols = cols,
                Rows = rows,
                ForceWinPty = false,
                Environment = SessionEnvironment.Build(paths, api, browserVisible),
            };

            Starting?.Invoke();

            var process = new PtyProcess(options, spawn, logger);
            codexReady?.TrySetResult();
            var ready = provider == Provider.Codex ? new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously) : null;
            codexReady = ready;
            string tail = "";
            process.Output += data =>
            {
                if (ready is not null && !ready.Task.IsCompleted)
                {
                    // Codex draws its input before it can submit; the ready footer appears afterward.
                    const string marker = "for agents";
                    var text = tail + Encoding.UTF8.GetString(data);
                    if (text.Contains(marker, StringComparison.Ordinal))
                    {
                        ready.TrySetResult();
                    }
                    tail = text[^Math.Min(text.Length, marker.Length - 1)..];
                }
                Output?.Invoke(data);
            };
            process.Exited += exitCode => OnExited(process, exitCode);
            try
            {
                process.Start();
            }
            catch (PtyStartException ex)
            {
                logger.LogError(ex, "Failed to start {Provider} PTY.", provider.Id);
                throw;
            }

            activeBrowserVisible = browserVisible;
            current = process;
            activeProvider = provider;
        }
    }

    /// <summary>Types a command into the session and submits it.</summary>
    public async Task<SendResult> SendCommandAsync(string command, Provider? expectedProvider = null, CancellationToken ct = default)
    {
        ArgumentException.ThrowIfNullOrEmpty(command);

        PtyProcess process;
        Task? ready;
        int submitKeyPresses;
        lock (sync)
        {
            if (current is null)
            {
                return SendResult.NotRunning;
            }

            if (expectedProvider is not null && expectedProvider != activeProvider)
            {
                logger.LogWarning("Rejected a command for {Expected}: {Actual} is active.", expectedProvider.Id, activeProvider.Id);
                return SendResult.ProviderMismatch;
            }

            process = current;
            submitKeyPresses = activeProvider.SubmitKeyPresses(command);
            ready = codexReady?.Task;
        }

        if (ready is not null)
        {
            await ready.WaitAsync(TimeSpan.FromMinutes(2), ct);
        }

        lock (sync)
        {
            if (current != process)
            {
                return SendResult.NotRunning;
            }
            process.Write(Encoding.UTF8.GetBytes(command));
        }

        for (var press = 0; press < submitKeyPresses; press++)
        {
            await Task.Delay(SubmitKeyDelay, ct);
            lock (sync)
            {
                // A session replaced during the delay must not receive Enter for a command it never saw.
                if (current != process)
                {
                    logger.LogWarning("Dropped the submit key: the session ended or was replaced mid-command.");
                    return SendResult.NotRunning;
                }

                process.Write(EnterKey);
            }
        }

        return SendResult.Sent;
    }

    public void Write(byte[] data) => current?.Write(data);

    /// <summary>When the user last typed into the terminal; the pilot holds new runs for a while after.</summary>
    public DateTimeOffset? LastUserInputAt { get; private set; }

    public void MarkUserInput() => LastUserInputAt = DateTimeOffset.UtcNow;

    public void ResetLastUserInput() => LastUserInputAt = null;

    public void Resize(int cols, int rows) => current?.Resize(cols, rows);

    public void Stop()
    {
        string providerName;
        lock (sync)
        {
            if (current is null)
            {
                return;
            }

            logger.LogInformation("Stopping {Provider} session.", activeProvider.Id);
            current.Dispose();
            current = null;
            codexReady?.TrySetResult();
            providerName = activeProvider.DisplayName;
        }

        // Raised here because a disposed process never reports its own exit; Pilot waiters still need to hear it.
        Exited?.Invoke(new SessionExit(providerName, ExitCode: null));
    }

    public void Dispose() => Stop();

    private void OnExited(PtyProcess process, int exitCode)
    {
        string providerName;
        lock (sync)
        {
            if (current != process)
            {
                return;
            }

            current = null;
            codexReady?.TrySetResult();
            providerName = activeProvider.DisplayName;
        }

        Exited?.Invoke(new SessionExit(providerName, exitCode));
    }
}
