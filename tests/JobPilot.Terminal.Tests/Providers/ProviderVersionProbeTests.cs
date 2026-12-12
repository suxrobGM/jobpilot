using JobPilot.Terminal.Providers;
using Xunit;

namespace JobPilot.Terminal.Tests;

public sealed class ProviderVersionProbeTests
{
    private static readonly ProviderVersionRange Range = new("3000.15.14", "3000.17.16");

    [Theory]
    [InlineData("devin 3000.17.16 (fd34b432f577)", "3000.17.16")]
    [InlineData("devin 3000.15.14 (cfa79668e1a5)\n", "3000.15.14")]
    [InlineData("devin 3000.4.25 (7e8e528a)", "3000.4.25")]
    public void Parse_ReadsTheBannerLine(string stdout, string expected) =>
        Assert.Equal(expected, ProviderVersionProbe.Parse(stdout, "devin "));

    [Fact]
    public void Parse_SkipsATokenlessBannerLine()
    {
        const string stdout = "devin update available\ndevin 3000.17.16 (fd34b432f577)\n";

        Assert.Equal("3000.17.16", ProviderVersionProbe.Parse(stdout, "devin "));
    }

    [Fact]
    public void Parse_RejectsANoticeThatCarriesItsOwnVersion()
    {
        const string stdout = "Update v3000.18.0 available!\nRun devin update to install.\n";

        Assert.Null(ProviderVersionProbe.Parse(stdout, "devin "));
    }

    [Theory]
    [InlineData("3000.17.16\n", "3000.17.16")]
    [InlineData("v3000.17.16 (fd34b432f577)\n", "3000.17.16")]
    [InlineData("3000.17.16\t(fd34b432f577)\n", "3000.17.16")]
    public void Parse_AcceptsABareTokenLine_WhenNoBannerLineMatches(string stdout, string expected) =>
        Assert.Equal(expected, ProviderVersionProbe.Parse(stdout, null));

    [Theory]
    [InlineData("")]
    [InlineData("not a version")]
    [InlineData("devin ready")]
    public void Parse_ReturnsNull_WhenNothingMatches(string stdout) =>
        Assert.Null(ProviderVersionProbe.Parse(stdout, "devin "));

    [Theory]
    [InlineData("3000.15.14", ProviderVersion.Supported)]
    [InlineData("3000.17.16", ProviderVersion.Supported)]
    [InlineData("3000.4.0", ProviderVersion.TooOld)]
    [InlineData("3000.15.13", ProviderVersion.TooOld)]
    [InlineData("3000.17.17", ProviderVersion.TooNew)]
    [InlineData("3001.0.0", ProviderVersion.TooNew)]
    public void Compare_MapsTheRangeBoundaries(string version, string expected) =>
        Assert.Equal(expected, ProviderVersionProbe.Compare(version, Range));

    [Fact]
    public void Compare_PadsMissingComponents()
    {
        var range = new ProviderVersionRange("3000.4", "3000.4.0");

        Assert.Equal(ProviderVersion.Supported, ProviderVersionProbe.Compare("3000.4.0", range));
        Assert.Equal(ProviderVersion.Supported, ProviderVersionProbe.Compare("3000.4", range));
    }

    [Fact]
    public void Compare_StripsALeadingV() =>
        Assert.Equal(ProviderVersion.Supported, ProviderVersionProbe.Compare("v3000.17.16", Range));

    [Fact]
    public async Task GetAsync_ReturnsNull_ForAProviderWithoutAContract()
    {
        var spawned = 0;
        var probe = new ProviderVersionProbe(
            (_, _, _) =>
            {
                spawned++;
                return Task.FromResult(new ProbeOutput(0, "devin 3000.17.16 (abc)"));
            },
            TimeProvider.System,
            _ => "/fake/devin");

        Assert.Null(await probe.GetAsync(Provider.Claude, TestContext.Current.CancellationToken));
        Assert.Equal(0, spawned);
    }

    [Fact]
    public async Task GetAsync_ReportsSupported_ForAnInRangeBinary()
    {
        var probe = Probe((_, _, _) => Task.FromResult(new ProbeOutput(0, "devin 3000.17.16 (abc)")));

        var result = await probe.GetAsync(Provider.Devin, TestContext.Current.CancellationToken);

        Assert.Equal(new ProviderVersion("3000.17.16", ProviderVersion.Supported), result);
    }

    [Theory]
    [InlineData(2, "devin 3000.17.16 (abc)", ProviderVersion.Unknown)]
    [InlineData(0, "garbage", ProviderVersion.Unknown)]
    public async Task GetAsync_ReportsUnknown_WhenTheProbeCannotBeTrusted(
        int exitCode,
        string stdout,
        string expected)
    {
        var probe = Probe((_, _, _) => Task.FromResult(new ProbeOutput(exitCode, stdout)));

        var result = await probe.GetAsync(Provider.Devin, TestContext.Current.CancellationToken);

        Assert.Equal(new ProviderVersion(null, expected), result);
    }

    [Fact]
    public async Task GetAsync_ReportsUnknown_WhenTheSpawnThrows()
    {
        var probe = Probe((_, _, _) => throw new InvalidOperationException("AV ate the binary"));

        var result = await probe.GetAsync(Provider.Devin, TestContext.Current.CancellationToken);

        Assert.Equal(new ProviderVersion(null, ProviderVersion.Unknown), result);
    }

    [Fact]
    public async Task GetAsync_ReportsUnknown_OnTimeout()
    {
        var probe = Probe((_, _, _) => Task.FromResult(new ProbeOutput(-1, "", TimedOut: true)));

        var result = await probe.GetAsync(Provider.Devin, TestContext.Current.CancellationToken);

        Assert.Equal(new ProviderVersion(null, ProviderVersion.Unknown), result);
    }

    [Fact]
    public async Task GetAsync_ProbesOnce_PerCacheWindow()
    {
        var spawned = 0;
        var probe = Probe((_, _, _) =>
        {
            spawned++;
            return Task.FromResult(new ProbeOutput(0, "devin 3000.17.16 (abc)"));
        });

        await probe.GetAsync(Provider.Devin, TestContext.Current.CancellationToken);
        await probe.GetAsync(Provider.Devin, TestContext.Current.CancellationToken);

        Assert.Equal(1, spawned);
    }

    [Fact]
    public async Task GetAsync_SharesOneProbe_AcrossConcurrentCallers()
    {
        var spawned = 0;
        var release = new TaskCompletionSource();
        var probe = Probe(async (_, _, _) =>
        {
            spawned++;
            await release.Task;
            return new ProbeOutput(0, "devin 3000.17.16 (abc)");
        });

        var first = probe.GetAsync(Provider.Devin, TestContext.Current.CancellationToken);
        var second = probe.GetAsync(Provider.Devin, TestContext.Current.CancellationToken);
        release.SetResult();
        await Task.WhenAll(first, second);

        Assert.Equal(1, spawned);
    }

    [Fact]
    public async Task GetAsync_Reprobes_WhenTheCacheWindowExpires()
    {
        var spawned = 0;
        var clock = new FakeTime(DateTimeOffset.UnixEpoch);
        var probe = new ProviderVersionProbe(
            (_, _, _) =>
            {
                spawned++;
                return Task.FromResult(new ProbeOutput(0, "devin 3000.17.16 (abc)"));
            },
            clock,
            _ => "/fake/devin");

        await probe.GetAsync(Provider.Devin, TestContext.Current.CancellationToken);
        clock.Advance(TimeSpan.FromMinutes(61));
        await probe.GetAsync(Provider.Devin, TestContext.Current.CancellationToken);

        Assert.Equal(2, spawned);
    }

    [Fact]
    public async Task GetAsync_ReportsUnknown_WithoutSpawning_WhenTheBinaryIsAbsent()
    {
        var spawned = 0;
        var probe = new ProviderVersionProbe(
            (_, _, _) =>
            {
                spawned++;
                return Task.FromResult(new ProbeOutput(0, "devin 3000.17.16 (abc)"));
            },
            TimeProvider.System,
            _ => null);

        Assert.Equal(
            new ProviderVersion(null, ProviderVersion.Unknown),
            await probe.GetAsync(Provider.Devin, TestContext.Current.CancellationToken));
        Assert.Equal(0, spawned);
    }

    [Fact]
    public void Launch_QuotesAShimPath_ForCmd()
    {
        var (file, args) = ProviderVersionProbe.Launch(
            @"C:\Users\Ava Smith\AppData\Local\devin.cmd",
            ["--version"],
            needsShell: true);

        Assert.Equal("cmd.exe", file);
        Assert.Equal(["/c", "\"\"C:\\Users\\Ava Smith\\AppData\\Local\\devin.cmd\" --version\""], args);
    }

    [Fact]
    public void Launch_SpawnsAnExecutableDirectly()
    {
        var (file, args) = ProviderVersionProbe.Launch("/usr/local/bin/devin", ["--version"], needsShell: false);

        Assert.Equal("/usr/local/bin/devin", file);
        Assert.Equal(["--version"], args);
    }

    private static ProviderVersionProbe Probe(ProbeRunner runner) =>
        new(runner, TimeProvider.System, _ => "/fake/devin");

    private sealed class FakeTime(DateTimeOffset start) : TimeProvider
    {
        private DateTimeOffset now = start;

        public override DateTimeOffset GetUtcNow() => now;

        public void Advance(TimeSpan by) => now += by;
    }
}
