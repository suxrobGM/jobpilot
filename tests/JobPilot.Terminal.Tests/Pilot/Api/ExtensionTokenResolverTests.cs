using System.Net;
using JobPilot.Terminal.Pilot.Api;
using JobPilot.Terminal.Pilot.Pairing;
using JobPilot.Terminal.Sessions;
using JobPilot.Terminal.Tests.Support;
using Microsoft.Extensions.Logging.Abstractions;
using Xunit;
using static JobPilot.Terminal.Tests.Support.Builders;

namespace JobPilot.Terminal.Tests.Pilot.Api;

public sealed class ExtensionTokenResolverTests : IDisposable
{
    private const string UserJson =
        """{"user":{"id":"user-1","browserExtensionToken":"ext-1"},"resumes":[]}""";

    private readonly TempDir temp = new();
    private readonly FakeHostSelfUpdate selfUpdate = new();

    private ExtensionTokenResolver Resolver(
        Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> respond,
        PairingStore store) =>
        new(new HttpClient(new StubHandler(respond)), store, selfUpdate, NullLogger<ExtensionTokenResolver>.Instance);

    public void Dispose() => temp.Dispose();

    private static Task<HttpResponseMessage> Respond(HttpStatusCode status, string? body = null) =>
        Task.FromResult(new HttpResponseMessage(status) { Content = new StringContent(body ?? "") });

    private static ApiConnection Credential(string token = "tok") =>
        new("https://api.example.test", "https://web.example.test", token);

    [Fact]
    public async Task Resolve_FetchedValueWins_AndRefreshesThePairingCache()
    {
        var store = temp.PairingStore();
        store.Save(NewPairing("https://api.example.test"), browserExtensionToken: "stale");
        var resolver = Resolver((_, _) => Respond(HttpStatusCode.OK, UserJson), store);

        var token = await resolver.ResolveAsync(Credential(), bodyToken: "body", TestContext.Current.CancellationToken);

        Assert.Equal("ext-1", token);
        Assert.Equal("ext-1", store.Current!.BrowserExtensionToken);
    }

    [Fact]
    public async Task Resolve_SendsTheSpawnCredential_AndTheHostVersion()
    {
        HttpRequestMessage? seen = null;
        var store = temp.PairingStore();
        store.Save(NewPairing("https://api.example.test"));
        var resolver = Resolver(
            (request, _) =>
            {
                seen = request;
                return Respond(HttpStatusCode.OK, UserJson);
            },
            store);

        await resolver.ResolveAsync(Credential("spawn-tok"), null, TestContext.Current.CancellationToken);

        Assert.Equal("https://api.example.test/api/user", seen!.RequestUri!.ToString());
        Assert.Equal("Bearer spawn-tok", seen.Headers.Authorization!.ToString());
        Assert.Contains(seen.Headers, header => header.Key == "x-jobpilot-version");
    }

    [Fact]
    public async Task Resolve_FallsBackToBodyThenCache_WhenTheFetchFails()
    {
        var store = temp.PairingStore();
        store.Save(NewPairing("https://api.example.test"), browserExtensionToken: "cached");
        var resolver = Resolver((_, _) => throw new HttpRequestException("refused"), store);
        var ct = TestContext.Current.CancellationToken;

        Assert.Equal("body", await resolver.ResolveAsync(Credential(), bodyToken: "body", ct));
        Assert.Equal("cached", await resolver.ResolveAsync(Credential(), bodyToken: null, ct));
        Assert.Equal("cached", store.Current!.BrowserExtensionToken);
    }

    [Fact]
    public async Task Resolve_ResponseWithoutTheField_LeavesTheCacheAlone()
    {
        var store = temp.PairingStore();
        store.Save(NewPairing("https://api.example.test"), browserExtensionToken: "cached");
        var resolver = Resolver(
            (_, _) => Respond(HttpStatusCode.OK, """{"user":{"id":"user-1"},"resumes":[]}"""),
            store);
        var ct = TestContext.Current.CancellationToken;

        // An API that predates the field has no opinion; the body value still wins for this spawn.
        Assert.Equal("body", await resolver.ResolveAsync(Credential(), bodyToken: "body", ct));
        Assert.Equal("cached", await resolver.ResolveAsync(Credential(), bodyToken: null, ct));
        Assert.Equal("cached", store.Current!.BrowserExtensionToken);
    }

    [Fact]
    public async Task Resolve_EmptyFetchedValue_IsAnExplicitClear()
    {
        var store = temp.PairingStore();
        store.Save(NewPairing("https://api.example.test"), browserExtensionToken: "cached");
        var resolver = Resolver(
            (_, _) => Respond(
                HttpStatusCode.OK,
                """{"user":{"id":"user-1","browserExtensionToken":""},"resumes":[]}"""),
            store);

        var token = await resolver.ResolveAsync(Credential(), bodyToken: "body", TestContext.Current.CancellationToken);

        Assert.Equal("", token);
        Assert.Equal("", store.Current!.BrowserExtensionToken);
    }

    [Fact]
    public async Task Resolve_AnotherAccountsFetchOrBody_CannotRewriteTheCache()
    {
        var store = temp.PairingStore();
        store.Save(NewPairing("https://api.example.test", apiToken: "pairing-tok"), browserExtensionToken: "cached");
        var ct = TestContext.Current.CancellationToken;

        // Another account's token is resolved for its own PTY but must not touch pilot.json.
        var other = Resolver(
            (_, _) => Respond(
                HttpStatusCode.OK,
                """{"user":{"id":"user-2","browserExtensionToken":"ext-2"},"resumes":[]}"""),
            store);
        Assert.Equal("ext-2", await other.ResolveAsync(Credential("other-tok"), null, ct));

        // Its explicit "" is env-only too: the cached value survives.
        var failing = Resolver((_, _) => throw new HttpRequestException("refused"), store);
        Assert.Equal("", await failing.ResolveAsync(Credential("other-tok"), bodyToken: "", ct));

        Assert.Equal("cached", store.Current!.BrowserExtensionToken);
    }

    [Fact]
    public async Task Resolve_ThePairingsCredentialMatch_RefreshesItsCache()
    {
        var store = temp.PairingStore();
        store.Save(
            NewPairing("https://api.example.test", apiToken: "pairing-tok") with { UserId = null },
            browserExtensionToken: "cached");
        var resolver = Resolver(
            (_, _) => Respond(
                HttpStatusCode.OK,
                """{"user":{"id":"user-1","browserExtensionToken":"fresh"},"resumes":[]}"""),
            store);

        await resolver.ResolveAsync(Credential("pairing-tok"), null, TestContext.Current.CancellationToken);

        Assert.Equal("fresh", store.Current!.BrowserExtensionToken);
    }

    [Fact]
    public async Task Resolve_ANonEmptyBodyIsEnvOnly_ItNeverWritesTheCache()
    {
        var store = temp.PairingStore();
        store.Save(NewPairing("https://api.example.test"), browserExtensionToken: "cached");
        var resolver = Resolver((_, _) => throw new HttpRequestException("refused"), store);

        var token = await resolver.ResolveAsync(Credential(), bodyToken: "body-tok", TestContext.Current.CancellationToken);

        Assert.Equal("body-tok", token);
        Assert.Equal("cached", store.Current!.BrowserExtensionToken);
    }

    [Fact]
    public async Task Resolve_AVersionRejection_KicksOffASelfUpdate_AndFallsBack()
    {
        var store = temp.PairingStore();
        store.Save(NewPairing("https://api.example.test"), browserExtensionToken: "cached");
        var resolver = Resolver((_, _) => Respond(HttpStatusCode.UpgradeRequired), store);

        var token = await resolver.ResolveAsync(Credential(), bodyToken: null, TestContext.Current.CancellationToken);

        Assert.Equal(1, selfUpdate.Starts);
        Assert.Equal("cached", token);
    }

    [Fact]
    public async Task Resolve_WithoutAPairing_NeverCreatesOne()
    {
        var store = temp.PairingStore();
        var resolver = Resolver((_, _) => Respond(HttpStatusCode.OK, UserJson), store);

        var token = await resolver.ResolveAsync(Credential(), bodyToken: "body", TestContext.Current.CancellationToken);

        Assert.Equal("ext-1", token);
        Assert.Null(store.Current);
        Assert.False(File.Exists(Path.Combine(temp.Root, "pilot.json")));
    }

    private sealed class StubHandler(Func<HttpRequestMessage, CancellationToken, Task<HttpResponseMessage>> respond)
        : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken) =>
            respond(request, cancellationToken);
    }
}
