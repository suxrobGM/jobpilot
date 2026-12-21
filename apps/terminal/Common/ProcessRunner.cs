using System.Diagnostics;
using JobPilot.Terminal.Providers;
using JobPilot.Terminal.Sessions.Pty;

namespace JobPilot.Terminal.Common;

/// <summary>
/// Shared short-lived CLI spawn: redirected streams, env repair, tree-kill on timeout. Used by the
/// version probe and the devin session sweeper; both need identical drain/kill semantics.
/// </summary>
internal static class ProcessRunner
{
    public static async Task<ProbeOutput> RunAsync(
        string file,
        IReadOnlyList<string> args,
        string? workingDirectory,
        TimeSpan timeout,
        CancellationToken ct)
    {
        var info = new ProcessStartInfo(file)
        {
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            UseShellExecute = false,
            CreateNoWindow = true,
        };

        if (workingDirectory is not null)
        {
            info.WorkingDirectory = workingDirectory;
        }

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

        using var budget = CancellationTokenSource.CreateLinkedTokenSource(ct);
        budget.CancelAfter(timeout);

        try
        {
            await process.WaitForExitAsync(budget.Token);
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
}
