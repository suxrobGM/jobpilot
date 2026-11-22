using JobPilot.Terminal.Sessions;
using JobPilot.Terminal.Tests.Support;
using Xunit;
using static JobPilot.Terminal.Tests.Support.Builders;

namespace JobPilot.Terminal.Tests.Sessions;

public sealed class SessionEnvironmentTests : IDisposable
{
    private readonly TempDir temp = new();

    public void Dispose() => temp.Dispose();

    [Fact]
    public void Build_AlwaysEmitsTheExtensionToken_ExplicitlyEmptyWhenUnset()
    {
        var unset = SessionEnvironment.Build(temp.Paths, Api);
        var set = SessionEnvironment.Build(temp.Paths, Api, extensionToken: "ext-1");

        // "" must be explicit: Pty.Net merges these overrides over the host env, where an ambient
        // PLAYWRIGHT_MCP_EXTENSION_TOKEN would resurrect a cleared token when the key is omitted.
        Assert.True(unset.ContainsKey("PLAYWRIGHT_MCP_EXTENSION_TOKEN"));
        Assert.Equal("", unset["PLAYWRIGHT_MCP_EXTENSION_TOKEN"]);
        Assert.Equal("ext-1", set["PLAYWRIGHT_MCP_EXTENSION_TOKEN"]);
    }

    [Fact]
    public void ScrubAmbientExtensionToken_RemovesItFromTheProcessEnv()
    {
        const string key = "PLAYWRIGHT_MCP_EXTENSION_TOKEN";
        var prior = Environment.GetEnvironmentVariable(key);
        Environment.SetEnvironmentVariable(key, "stale");
        try
        {
            SessionEnvironment.ScrubAmbientExtensionToken();
            Assert.Null(Environment.GetEnvironmentVariable(key));
        }
        finally
        {
            Environment.SetEnvironmentVariable(key, prior);
        }
    }
}
