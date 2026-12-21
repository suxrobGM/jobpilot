using System.Text.Json;
using JobPilot.Terminal.Install;
using JobPilot.Terminal.Providers;
using JobPilot.Terminal.Sessions;
using JobPilot.Terminal.Tests.Support;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;

namespace JobPilot.Terminal.Tests.Sessions;

public sealed class DevinSessionSweeperTests : IDisposable
{
    private static readonly long OldActivity = DateTimeOffset.UtcNow.AddHours(-2).ToUnixTimeSeconds();
    private static readonly long YoungActivity = DateTimeOffset.UtcNow.AddMinutes(-30).ToUnixTimeSeconds();

    private readonly TempDir temp = new();
    private readonly FakeRunner runner = new();
    private readonly InstallPaths paths;
    private readonly string dataDir;

    public DevinSessionSweeperTests()
    {
        paths = temp.Paths;
        dataDir = Path.GetDirectoryName(temp.File("devin-cli/sessions.db", ""))!;
    }

    public void Dispose() => temp.Dispose();

    private DevinSessionSweeper Create(
        Func<string, string?>? resolve = null,
        ILogger<DevinSessionSweeper>? logger = null,
        params string[] candidates) =>
        new(
            new HostInstall(paths: null),
            logger ?? NullLogger<DevinSessionSweeper>.Instance,
            resolve ?? (_ => "/fake/devin"),
            runner.Run,
            candidates.Length > 0 ? candidates : [dataDir]);

    private string Row(string id, long? activity = null, string? workingDirectory = null) =>
        "{"
        + $"\"id\":{JsonSerializer.Serialize(id)},"
        + $"\"working_directory\":{JsonSerializer.Serialize(workingDirectory ?? paths.WorkingDir)},"
        + $"\"last_activity_at\":{(activity ?? OldActivity).ToString()}"
        + "}";

    private void SeedOrphans(string id)
    {
        temp.File(Path.Combine("devin-cli", "sessions", id, "meta.json"));
        temp.File(Path.Combine("devin-cli", "transcripts", $"{id}.json"));
        temp.File(Path.Combine("devin-cli", "session_locks", $"{id}.lock"), "2147483647");
    }

    private string OrphanDir(string kind, string id) => Path.Combine(dataDir, kind, id);

    [Fact]
    public async Task Sweep_DeletesAnEligibleSession_AndItsOrphans()
    {
        runner.Outputs.Enqueue(new ProbeOutput(0, $"[{Row("old-one")}]"));
        runner.Outputs.Enqueue(new ProbeOutput(0, ""));
        SeedOrphans("old-one");
        var sweeper = Create();

        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);

        var rm = runner.Calls.Single(c => c.Args.Contains("rm"));
        Assert.Equal("/fake/devin", rm.File);
        Assert.Equal(["rm", "--force", "old-one"], rm.Args);
        Assert.Equal(paths.WorkingDir, rm.Cwd);
        Assert.False(Directory.Exists(OrphanDir("sessions", "old-one")));
        Assert.False(File.Exists(Path.Combine(dataDir, "transcripts", "old-one.json")));
        Assert.False(File.Exists(Path.Combine(dataDir, "session_locks", "old-one.lock")));
        Assert.True(File.Exists(Path.Combine(dataDir, "sessions.db")));
    }

    [Fact]
    public async Task Sweep_DeletesAnEligibleSession_WithSpawnCwdPinnedToWorkingDir()
    {
        runner.Outputs.Enqueue(new ProbeOutput(0, $"[{Row("cwd-one")}]"));
        runner.Outputs.Enqueue(new ProbeOutput(0, ""));
        var sweeper = Create();

        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);

        Assert.All(runner.Calls, c => Assert.Equal(paths.WorkingDir, c.Cwd));
    }

    [Fact]
    public async Task Sweep_SkipsASessionYoungerThanTheAgeGate()
    {
        runner.Outputs.Enqueue(new ProbeOutput(0, $"[{Row("young-one", YoungActivity)}]"));
        var sweeper = Create();

        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);

        Assert.DoesNotContain(runner.Calls, c => c.Args.Contains("rm"));
    }

    [Fact]
    public async Task Sweep_KeepsOrphans_WhenRmRefuses()
    {
        runner.Outputs.Enqueue(new ProbeOutput(0, $"[{Row("live-one")}]"));
        runner.Outputs.Enqueue(new ProbeOutput(1, ""));
        SeedOrphans("live-one");
        var sweeper = Create();

        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);

        Assert.True(Directory.Exists(OrphanDir("sessions", "live-one")));
        Assert.True(File.Exists(Path.Combine(dataDir, "transcripts", "live-one.json")));
        Assert.True(File.Exists(Path.Combine(dataDir, "session_locks", "live-one.lock")));
    }

    [Fact]
    public async Task Sweep_SkipsASessionWhoseLockNamesALivePid()
    {
        runner.Outputs.Enqueue(new ProbeOutput(0, $"[{Row("held-one")}]"));
        temp.File(Path.Combine("devin-cli", "session_locks", "held-one.lock"), Environment.ProcessId.ToString());
        var sweeper = Create();

        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);

        Assert.DoesNotContain(runner.Calls, c => c.Args.Contains("rm"));
    }

    [Fact]
    public async Task Sweep_Proceeds_WhenTheLockPidIsDead()
    {
        runner.Outputs.Enqueue(new ProbeOutput(0, $"[{Row("stale-one")}]"));
        runner.Outputs.Enqueue(new ProbeOutput(0, ""));
        temp.File(Path.Combine("devin-cli", "session_locks", "stale-one.lock"), "2147483647");
        var sweeper = Create();

        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);

        Assert.Contains(runner.Calls, c => c.Args.Contains("rm"));
    }

    [Fact]
    public async Task Sweep_Proceeds_WhenTheLockFileIsUnparseable()
    {
        runner.Outputs.Enqueue(new ProbeOutput(0, $"[{Row("odd-lock")}]"));
        runner.Outputs.Enqueue(new ProbeOutput(0, ""));
        temp.File(Path.Combine("devin-cli", "session_locks", "odd-lock.lock"), "not-a-pid");
        var sweeper = Create();

        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);

        Assert.Contains(runner.Calls, c => c.Args.Contains("rm"));
    }

    [Theory]
    [InlineData("not json at all")]
    [InlineData("{\"id\":\"x\"}")]
    public async Task Sweep_Aborts_WhenTheListPayloadIsNotAnArray(string stdout)
    {
        runner.Outputs.Enqueue(new ProbeOutput(0, stdout));
        var sweeper = Create();

        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);

        Assert.Single(runner.Calls);
        Assert.DoesNotContain(runner.Calls, c => c.Args.Contains("rm"));
    }

    [Fact]
    public async Task Sweep_SkipsRowsMissingFields_AndStillProcessesTheRest()
    {
        var wd = JsonSerializer.Serialize(paths.WorkingDir);
        var noId = $$"""{"working_directory":{{wd}},"last_activity_at":{{OldActivity}}}""";
        var noActivity = $$"""{"id":"no-activity","working_directory":{{wd}}}""";
        runner.Outputs.Enqueue(new ProbeOutput(0, $"[{noId},{noActivity},{Row("good-one")}]"));
        runner.Outputs.Enqueue(new ProbeOutput(0, ""));
        var sweeper = Create();

        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);

        var rms = runner.Calls.Where(c => c.Args.Contains("rm")).ToList();
        Assert.Single(rms);
        Assert.Contains("good-one", rms[0].Args);
    }

    [Fact]
    public async Task Sweep_SkipsAWorkingDirectoryMismatch_AndWarns()
    {
        runner.Outputs.Enqueue(new ProbeOutput(0, $"[{Row("foreign-one", workingDirectory: "/somewhere/else")}]"));
        var logger = new TestLogger<DevinSessionSweeper>();
        var sweeper = Create(logger: logger);

        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);

        Assert.DoesNotContain(runner.Calls, c => c.Args.Contains("rm"));
        Assert.Contains(logger.WarningMessages, m => m.Contains("foreign-one"));
    }

    [Theory]
    [InlineData("../escape")]
    [InlineData("a/b")]
    public async Task Sweep_SkipsAnIdThatCouldEscapeTheDataDir(string id)
    {
        runner.Outputs.Enqueue(new ProbeOutput(0, $"[{Row(id)}]"));
        var sweeper = Create();

        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);

        Assert.DoesNotContain(runner.Calls, c => c.Args.Contains("rm"));
    }

    [Fact]
    public async Task Sweep_ToleratesAbsentOrphans()
    {
        runner.Outputs.Enqueue(new ProbeOutput(0, $"[{Row("bare-one")}]"));
        runner.Outputs.Enqueue(new ProbeOutput(0, ""));
        var sweeper = Create();

        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);

        Assert.Contains(runner.Calls, c => c.Args.Contains("rm"));
    }

    [Fact]
    public void ResolveDataDir_PrefersTheCandidateContainingSessionsDb()
    {
        var emptyDir = Path.GetDirectoryName(temp.File("empty-dir/marker.txt"))!;
        var missing = Path.Combine(temp.Root, "missing");

        Assert.Equal(dataDir, DevinSessionSweeper.ResolveDataDir([emptyDir, missing, dataDir]));
        Assert.Equal(emptyDir, DevinSessionSweeper.ResolveDataDir([missing, emptyDir]));
        Assert.Null(DevinSessionSweeper.ResolveDataDir([missing]));
    }

    [Fact]
    public async Task Sweep_RmFires_WhenNoDataDirCandidateExists()
    {
        var missing = Path.Combine(temp.Root, "missing");
        var sweeper = Create(candidates: [missing]);

        runner.Outputs.Enqueue(new ProbeOutput(0, $"[{Row("fallback-one")}]"));
        runner.Outputs.Enqueue(new ProbeOutput(0, ""));
        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);

        Assert.Contains(runner.Calls, c => c.Args.Contains("rm"));
    }

    [Fact]
    public async Task Sweep_NoOps_WhenTheDevinBinaryIsAbsent()
    {
        var sweeper = Create(resolve: _ => null);

        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);

        Assert.Empty(runner.Calls);
    }

    [Fact]
    public async Task Sweep_SwallowsARunnerFailure()
    {
        var sweeper = new DevinSessionSweeper(
            new HostInstall(paths: null),
            NullLogger<DevinSessionSweeper>.Instance,
            _ => "/fake/devin",
            (_, _, _, _) => throw new InvalidOperationException("spawn exploded"),
            [dataDir]);

        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task Sweep_IsSingleFlight()
    {
        var gate = new TaskCompletionSource();
        var calls = 0;
        var sweeper = new DevinSessionSweeper(
            new HostInstall(paths: null),
            NullLogger<DevinSessionSweeper>.Instance,
            _ => "/fake/devin",
            async (_, _, _, _) =>
            {
                Interlocked.Increment(ref calls);
                await gate.Task;
                return new ProbeOutput(0, "[]");
            },
            [dataDir]);

        var first = sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);
        await sweeper.SweepAsync(paths, TestContext.Current.CancellationToken);
        gate.SetResult();
        await first;

        Assert.Equal(1, calls);
    }

    private sealed class FakeRunner
    {
        public List<(string File, IReadOnlyList<string> Args, string Cwd)> Calls { get; } = [];
        public Queue<ProbeOutput> Outputs { get; } = new();

        public Task<ProbeOutput> Run(string file, IReadOnlyList<string> args, string workingDirectory, CancellationToken ct)
        {
            Calls.Add((file, args, workingDirectory));
            return Task.FromResult(Outputs.Count > 0 ? Outputs.Dequeue() : new ProbeOutput(0, "[]"));
        }
    }
}
