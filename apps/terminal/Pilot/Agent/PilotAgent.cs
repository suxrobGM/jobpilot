using System.Threading.Channels;
using JobPilot.Terminal.Pilot.Api;
using JobPilot.Terminal.Pilot.Pairing;
using JobPilot.Terminal.Pilot.Telemetry;
using JobPilot.Terminal.Providers;
using JobPilot.Terminal.Sessions;

namespace JobPilot.Terminal.Pilot.Agent;

public sealed class PilotAgent : IPilotAgent, IDisposable
{
    private const string PilotSkill = "pilot";
    private const int Cols = 220;
    private const int Rows = 50;
    private const int MaxSteerLength = 1000;
    private const string StopLine = "The user stopped this task. Do nothing more on it.";

    // Redraw time between /clear and the cycle command landing on the fresh prompt.
    private static readonly TimeSpan ClearSettle = TimeSpan.FromSeconds(2);

    // The CLIs export logs every second or so, so the last request's usage lands just after the cycle ends.
    private static readonly TimeSpan UsageFlush = TimeSpan.FromSeconds(3);

    private readonly TerminalSession terminal;
    private readonly PairingStore store;
    private readonly IPilotApi api;
    private readonly ExtensionTokenResolver extensionTokens;
    private readonly UsageMeter usage;
    private readonly StepRecorder steps;
    private readonly ILogger<PilotAgent> logger;
    private readonly StuckDetector stuck = new();

    // A finished run's outcome, or null for a stuck signal, so a wait sees whichever comes first. Not single-writer:
    // the PTY thread and the event listener both write, and a directive re-queues outcomes.
    private readonly Channel<string?> signals = Channel.CreateUnbounded<string?>(new UnboundedChannelOptions { SingleReader = true });

    private readonly SemaphoreSlim sendLock = new(1, 1);

    // One reference, so a reader never sees a run id paired with another run's provider.
    private volatile HandedRun? run;
    private long inputReadyCount;
    private byte[]? markerTail;
    private readonly TimeSpan inputReadyTimeout;
    private readonly TimeSpan sendQuietMaxWait;

    public PilotAgent(
        TerminalSession terminal,
        PairingStore store,
        IPilotApi api,
        ExtensionTokenResolver extensionTokens,
        UsageMeter usage,
        StepRecorder steps,
        ILogger<PilotAgent> logger,
        TimeSpan? inputReadyTimeout = null,
        TimeSpan? sendQuietMaxWait = null)
    {
        this.terminal = terminal;
        this.store = store;
        this.api = api;
        this.extensionTokens = extensionTokens;
        this.usage = usage;
        this.steps = steps;
        this.logger = logger;
        this.inputReadyTimeout = inputReadyTimeout ?? TimeSpan.FromSeconds(30);
        this.sendQuietMaxWait = sendQuietMaxWait ?? SendQuietMaxWait;
        terminal.Output += OnOutput;
    }

    public Provider? RunningProvider => terminal.IsRunning ? terminal.ActiveProvider : null;

    public DateTimeOffset? LastUserInputAt => terminal.LastUserInputAt;

    /// <summary>One line the user typed for the agent: no control characters, no newlines, capped.</summary>
    internal static string SanitizeSteer(string text)
    {
        var line = new string([.. text.Select(c => char.IsControl(c) ? ' ' : c)]).Trim();
        return line.Length > MaxSteerLength ? line[..MaxSteerLength] : line;
    }

    public async Task StopRunAsync(string runId, CancellationToken ct)
    {
        if (run is not { } handed || handed.Id != runId || store.Current is null)
        {
            return;
        }

        AbortTurn();
        await SendAsync(StopLine, handed.Provider, ct);
        await api.CancelRunAsync(runId, ct);
    }

    public async Task SteerRunAsync(string runId, string text, CancellationToken ct)
    {
        var line = SanitizeSteer(text);
        if (run is not { } handed || handed.Id != runId || store.Current is null || line.Length == 0)
        {
            return;
        }

        await SendAsync(line, handed.Provider, ct);
    }

    public async Task<bool> StartAsync(PilotPairing pairing, CancellationToken ct)
    {
        // The fetch only happens when a spawn will consume it; a live session keeps its spawn-time env.
        var extensionToken = terminal.WouldStart(pairing.Provider, unattended: true)
            ? await extensionTokens.ResolveAsync(pairing.Api, bodyToken: null, ct)
            : null;
        return terminal.Start(pairing.Provider, Cols, Rows, pairing.Api, unattended: true, extensionToken);
    }

    public async Task SendCycleAsync(Provider provider, string runId, CancellationToken ct)
    {
        // Cycles keep their state in the API. Clearing first prevents mid-cycle auto-compaction and keeps
        // untrusted page content from lingering into the next cycle.
        var readyBaseline = Interlocked.Read(ref inputReadyCount);
        await SendAsync(provider.ClearCommand, provider, ct);
        await WaitForInputReadyAsync(provider, readyBaseline, ct);
        if (provider.UnattendedCommand is { } unattended)
        {
            // A shared dock session spawns interactive; args can't flip it, the in-session command can.
            await SendAsync(unattended, provider, ct);
        }

        await Task.Delay(ClearSettle, ct);

        while (signals.Reader.TryRead(out _))
        {
        }

        run = new HandedRun(runId, provider);
        stuck.Reset();
        usage.Start();
        steps.Start(runId);
        await SendAsync($"{provider.SkillCommand(PilotSkill)} {runId}", provider, ct);
    }

    public Task SendDirectiveAsync(Directive directive, CancellationToken ct)
    {
        var handed = run ?? throw new InvalidOperationException("A directive needs a handed-over run.");

        // A directive keeps the stuck run's context: no /clear, and a finish that raced in must survive.
        stuck.Reset();
        DropStuckSignals();
        var result = $"jobpilot-api POST /api/pilot/runs/{handed.Id}/result";
        var text = directive == Directive.CheckIn
            ? $"Checking in: you appear stuck. Finish now and post your result with {result} (outcome \"failed\" if you cannot finish)."
            : $"Stop the current action. Post a failed result now with {result}, saying where it stopped.";
        return SendAsync(text, handed.Provider, ct);
    }

    /// <summary>Only the handed-over run counts.</summary>
    public void OnRunFinished(string runId, string outcome)
    {
        if (runId == run?.Id)
        {
            signals.Writer.TryWrite(outcome);
        }
    }

    public async Task<WaitResult> WaitForSignalAsync(TimeSpan timeout, CancellationToken ct)
    {
        using var waitCts = CancellationTokenSource.CreateLinkedTokenSource(ct);
        var exited = false;

        void OnExited(SessionExit _)
        {
            exited = true;
            waitCts.Cancel();
        }

        // Subscribe before checking IsRunning: an exit between the two would otherwise go unseen for the whole timeout.
        terminal.Exited += OnExited;
        try
        {
            if (!terminal.IsRunning)
            {
                return WaitResult.Exited;
            }

            waitCts.CancelAfter(timeout);
            var signal = await signals.Reader.ReadAsync(waitCts.Token);
            return signal is { } outcome ? WaitResult.Finished(outcome) : WaitResult.Stuck;
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return exited ? WaitResult.Exited : WaitResult.Timeout;
        }
        finally
        {
            terminal.Exited -= OnExited;
        }
    }

    public void Stop() => terminal.Stop();

    // Esc interrupts both provider TUIs and is harmless at an idle prompt.
    public void AbortTurn()
    {
        if (terminal.IsRunning)
        {
            terminal.Write([0x1b]);
        }
    }

    public async Task<PilotUsage?> EndRunAsync(CancellationToken ct)
    {
        // The run is over, so interrupts, steers and the stuck heuristic stop applying to it.
        run = null;
        steps.Stop();
        await Task.Delay(UsageFlush, ct);
        return usage.Take();
    }

    public void Dispose() => terminal.Output -= OnOutput;

    private long lastOutputTicks;

    // Type into a quiet TUI: input written while it draws or boots can reach canonical stdin,
    // where ICRNL rewrites Enter into a newline instead of a submit.
    private static readonly TimeSpan SendQuietWindow = TimeSpan.FromMilliseconds(300);
    private static readonly TimeSpan SendQuietMaxWait = TimeSpan.FromSeconds(30);

    private async Task SendAsync(string command, Provider provider, CancellationToken ct)
    {
        // Sends race across the cycle runner and the event pump; the submit delay sits outside the
        // session lock, so without this a second send's bytes land before the first send's Enter.
        await sendLock.WaitAsync(ct);
        try
        {
            await SendLockedAsync(command, provider, ct);
        }
        finally
        {
            sendLock.Release();
        }
    }

    private async Task SendLockedAsync(string command, Provider provider, CancellationToken ct)
    {
        var deadline = DateTimeOffset.UtcNow + sendQuietMaxWait;
        while (DateTimeOffset.UtcNow - new DateTimeOffset(Interlocked.Read(ref lastOutputTicks), TimeSpan.Zero) < SendQuietWindow
            && DateTimeOffset.UtcNow < deadline)
        {
            await Task.Delay(50, ct);
        }

        if (DateTimeOffset.UtcNow - new DateTimeOffset(Interlocked.Read(ref lastOutputTicks), TimeSpan.Zero) < SendQuietWindow)
        {
            logger.LogWarning("TUI output never went quiet within {Seconds}s; sending anyway.", sendQuietMaxWait.TotalSeconds);
        }

        var result = await terminal.SendCommandAsync(command, provider, ct);
        if (result != SendResult.Sent)
        {
            logger.LogWarning("Pilot command {Command} was not sent ({Result}).", command, result);
        }
    }

    /// <summary>
    /// A provider that detaches stdin while its session respawns (devin after /clear) turns typed
    /// bytes into pasted text; its idle marker is the only reliable "reader attached" signal.
    /// </summary>
    private async Task WaitForInputReadyAsync(Provider provider, long baseline, CancellationToken ct)
    {
        if (provider.InputReadyPattern is null)
        {
            return;
        }

        var deadline = DateTimeOffset.UtcNow + inputReadyTimeout;
        while (Interlocked.Read(ref inputReadyCount) == baseline && DateTimeOffset.UtcNow < deadline)
        {
            await Task.Delay(50, ct);
        }

        if (Interlocked.Read(ref inputReadyCount) == baseline)
        {
            logger.LogWarning("{Provider} never signaled input-ready; sending anyway.", provider.Id);
        }
    }

    private void TrackInputReady(byte[] data)
    {
        if (store.Current?.Provider.InputReadyPattern is not { } pattern)
        {
            markerTail = null;
            return;
        }

        var scan = markerTail is { Length: > 0 } tail ? (byte[])[.. tail, .. data] : data;
        var span = scan.AsSpan();
        var matched = 0;
        int hit;
        while ((hit = span.IndexOf(pattern)) >= 0)
        {
            matched++;
            span = span[(hit + pattern.Length)..];
        }

        if (matched > 0)
        {
            Interlocked.Add(ref inputReadyCount, matched);
        }

        // A marker can straddle two output chunks; keep the last pattern-length-minus-one bytes.
        var keep = Math.Min(pattern.Length - 1, scan.Length);
        markerTail = keep > 0 ? scan[^keep..] : null;
    }

    private void OnOutput(byte[] data)
    {
        Interlocked.Exchange(ref lastOutputTicks, DateTimeOffset.UtcNow.Ticks);
        TrackInputReady(data);

        // Only a run in flight can be stuck; output between runs is the user's own session.
        if (run is null)
        {
            return;
        }

        if (stuck.Feed(data, DateTimeOffset.UtcNow) is var reason and not StuckReason.None)
        {
            logger.LogDebug("Pilot stuck heuristic fired ({Reason}).", reason);
            signals.Writer.TryWrite(null);
        }
    }

    // Stuck evidence left over from before a directive would end its grace at once, but a finish must survive.
    private void DropStuckSignals()
    {
        List<string> kept = [];
        while (signals.Reader.TryRead(out var signal))
        {
            if (signal is { } outcome)
            {
                kept.Add(outcome);
            }
        }

        foreach (var outcome in kept)
        {
            signals.Writer.TryWrite(outcome);
        }
    }
}

/// <summary>The run the agent was handed and the provider whose session got it.</summary>
internal sealed record HandedRun(string Id, Provider Provider);
