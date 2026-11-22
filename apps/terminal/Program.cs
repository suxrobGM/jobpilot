using JobPilot.Terminal.Hosting;
using JobPilot.Terminal.Install;
using JobPilot.Terminal.Install.Updates;
using JobPilot.Terminal.Pilot;
using JobPilot.Terminal.Pilot.Telemetry;
using JobPilot.Terminal.Sessions;
using Microsoft.Extensions.Logging.Abstractions;

// Pty.Net refuses to spawn without this env var. The real W^X toggle is read at CLR boot, so
// CoreCLR hosts get it from runtimeconfig.template.json; this set only satisfies Pty.Net's check.
if (!OperatingSystem.IsWindows())
{
    Environment.SetEnvironmentVariable("DOTNET_EnableWriteXorExecute", "0");
}

// Session env overrides merge over this process env; an ambient token would outlive a cleared
// profile value, and an empty override can't mask it on Linux.
SessionEnvironment.ScrubAmbientExtensionToken();

if (args.Contains("--version", StringComparer.OrdinalIgnoreCase))
{
    Console.WriteLine($"jobpilot {HostInstall.HostVersion}");
    return;
}

if (args.Contains("--unregister", StringComparer.OrdinalIgnoreCase))
{
    UrlScheme.Unregister(NullLogger.Instance);
    Console.WriteLine("JobPilot: removed the jobpilot:// URL scheme.");
    return;
}

// appsettings.json sits beside the executable, whatever the launch directory.
var builder = WebApplication.CreateBuilder(new WebApplicationOptions
{
    Args = UrlScheme.StripSchemeArgs(args),
    ContentRootPath = AppContext.BaseDirectory,
});
builder.Services.AddTerminalHost(builder.Configuration);
var app = builder.Build();

app.Services.GetRequiredService<UrlScheme>().Register();

// A successful startup update launches its replacement before this process binds.
if (await app.Services.GetRequiredService<HostUpdater>().UpdateAtStartupAsync())
{
    return;
}

await HostRelaunch.WaitForPreviousHostAsync(app.Services.GetRequiredService<ILoggerFactory>().CreateLogger("Relaunch"));

app.UseTerminalPipeline();
app.MapHostEndpoints();
app.MapSessionEndpoints();
app.MapPilotEndpoints();
app.MapOtlpEndpoints();
app.MapUpdateEndpoints();
app.RunWithPortDiagnostics();
