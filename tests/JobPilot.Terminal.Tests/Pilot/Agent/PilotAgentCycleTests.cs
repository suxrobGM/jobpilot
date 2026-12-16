using System.Net;
using System.Text;
using JobPilot.Terminal.Install;
using JobPilot.Terminal.Pilot.Agent;
using JobPilot.Terminal.Pilot.Api;
using JobPilot.Terminal.Pilot.Pairing;
using JobPilot.Terminal.Pilot.Telemetry;
using JobPilot.Terminal.Providers;
using JobPilot.Terminal.Sessions;
using JobPilot.Terminal.Tests.Support;
using Microsoft.Extensions.Logging.Abstractions;
using Pty.Net;
using Xunit;
using static JobPilot.Terminal.Tests.Support.Builders;

namespace JobPilot.Terminal.Tests.Pilot.Agent;

public sealed class PilotAgentCycleTests : IDisposable
{
    private readonly TempDir temp = new();
    private readonly List<FakePtyConnection> spawned = [];
    private readonly TerminalSession terminal;
    private readonly PairingStore store;
    private readonly TestLogger<PilotAgent> pilotLogs = new();
    private readonly PilotAgent pilot;

    public PilotAgentCycleTests()
    {
        temp.WriteValidPluginTree();
        var install = new HostInstall(temp.Paths);
        terminal = new TerminalSession(
            install,
            new ScratchCleaner(new HostInstall(paths: null), NullLogger<ScratchCleaner>.Instance),
            NullLogger<TerminalSession>.Instance,
            Spawn);
        store = new PairingStore(install, NullLogger<PairingStore>.Instance);
        var api = new FakePilot();
        pilot = new PilotAgent(
            terminal,
            store,
            api,
            Tokens(),
            new UsageMeter(),
            new StepRecorder(api),
            pilotLogs,
            inputReadyTimeout: TimeSpan.FromMilliseconds(400),
            sendQuietMaxWait: TimeSpan.FromMilliseconds(300));
    }

    // A 404 keeps the resolve on its cache fallback; the env token is not what these tests exercise.
    private ExtensionTokenResolver Tokens() =>
        new(new HttpClient(new StubHandler()), store, new FakeHostSelfUpdate(), NullLogger<ExtensionTokenResolver>.Instance);

    private sealed class StubHandler : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            Task.FromResult(new HttpResponseMessage(HttpStatusCode.NotFound));
    }

    public void Dispose()
    {
        pilot.Dispose();
        terminal.Dispose();
        temp.Dispose();
    }

    private FakePtyConnection Live => spawned[^1];

    private IPtyConnection Spawn(PtyOptions options)
    {
        var connection = new FakePtyConnection();
        connection.EnablePushReader();
        spawned.Add(connection);
        return connection;
    }

    private static string Written(FakePtyConnection connection) =>
        string.Concat(connection.Writes.Select(Encoding.UTF8.GetString));

    [Fact]
    public async Task SteeringOverlappingSteers_AreSerializedEndToEnd()
    {
        // Two sends in flight at once must not interleave: bytes landing between another send's
        // command and its Enter concatenate in the composer and submit as one corrupted line.
        var pairing = NewPairing() with { Provider = Provider.Devin };
        store.Save(pairing);
        await pilot.StartAsync(pairing, TestContext.Current.CancellationToken);
        var conn = Live;

        await pilot.SendCycleAsync(pairing.Provider, "run-1", TestContext.Current.CancellationToken);
        conn.Writes.Clear();

        var first = pilot.SteerRunAsync("run-1", "FIRSTSTEER", TestContext.Current.CancellationToken);
        await TestWait.Until(() => Written(conn).Contains("FIRSTSTEER"));
        var second = pilot.SteerRunAsync("run-1", "SECONDSTEER", TestContext.Current.CancellationToken);
        await Task.WhenAll(first, second);

        var order = conn.Writes.Select(w => Encoding.UTF8.GetString(w) == "\r" ? "ENTER" : Encoding.UTF8.GetString(w));
        Assert.Equal(["FIRSTSTEER", "ENTER", "SECONDSTEER", "ENTER"], order);
    }

    [Fact]
    public async Task SendCycle_WarnsAndSendsAnyway_WhenTheTuiNeverGoesQuiet()
    {
        // Input written while the TUI draws can reach canonical stdin, so sends hold for a quiet
        // window; the hold gives up at the deadline and that must be logged, or a stall is invisible.
        var pairing = NewPairing() with { Provider = Provider.Devin };
        store.Save(pairing);
        await pilot.StartAsync(pairing, TestContext.Current.CancellationToken);
        var conn = Live;

        var cycle = pilot.SendCycleAsync(pairing.Provider, "run-quiet", TestContext.Current.CancellationToken);
        for (var i = 0; i < 20; i++)
        {
            conn.PushOutput("redrawing"u8.ToArray());
            await Task.Delay(40, TestContext.Current.CancellationToken);
        }

        await cycle;
        Assert.Contains("/clear", Written(conn));
        Assert.Contains(pilotLogs.WarningMessages, message => message.Contains("never went quiet"));
    }

    [Fact]
    public async Task SendCycle_WaitsForTheDevinIdleMarker_AfterClear()
    {
        var pairing = NewPairing() with { Provider = Provider.Devin };
        store.Save(pairing);
        await pilot.StartAsync(pairing, TestContext.Current.CancellationToken);
        var conn = Live;

        var cycle = pilot.SendCycleAsync(pairing.Provider, "run-1", TestContext.Current.CancellationToken);
        await TestWait.Until(() => Written(conn).Contains("/clear"));
        await Task.Delay(300, TestContext.Current.CancellationToken);
        Assert.DoesNotContain("/bypass", Written(conn));

        // The marker straddling two output chunks must still count.
        conn.PushOutput("\x1b]7501;state=id"u8.ToArray());
        conn.PushOutput("le:app=devin\x1b\\"u8.ToArray());

        await cycle;
        var written = Written(conn);
        Assert.Contains("/bypass", written);
        Assert.Contains("/pilot run-1", written);
    }

    [Fact]
    public async Task SendCycle_SendsAnyway_WhenTheIdleMarkerNeverComes()
    {
        var pairing = NewPairing() with { Provider = Provider.Devin };
        store.Save(pairing);
        await pilot.StartAsync(pairing, TestContext.Current.CancellationToken);
        var conn = Live;

        await pilot.SendCycleAsync(pairing.Provider, "run-2", TestContext.Current.CancellationToken);

        var written = Written(conn);
        Assert.Contains("/bypass", written);
        Assert.Contains("/pilot run-2", written);
    }

    [Fact]
    public async Task SendCycle_DoesNotWaitForAMarker_WhenTheProviderHasNone()
    {
        var pairing = NewPairing() with { Provider = Provider.Claude };
        store.Save(pairing);
        await pilot.StartAsync(pairing, TestContext.Current.CancellationToken);
        var conn = Live;

        await pilot.SendCycleAsync(pairing.Provider, "run-3", TestContext.Current.CancellationToken);

        Assert.Contains("/jobpilot:pilot run-3", Written(conn));
    }
}
