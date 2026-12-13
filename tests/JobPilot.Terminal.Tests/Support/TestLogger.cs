using Microsoft.Extensions.Logging;

namespace JobPilot.Terminal.Tests.Support;

/// <summary>Captures formatted log messages per level for assertions.</summary>
internal sealed class TestLogger<T> : ILogger<T>
{
    public List<string> WarningMessages { get; } = [];

    IDisposable? ILogger.BeginScope<TState>(TState state) => null;

    public bool IsEnabled(LogLevel logLevel) => true;

    public void Log<TState>(LogLevel logLevel, EventId eventId, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
    {
        if (logLevel == LogLevel.Warning)
        {
            WarningMessages.Add(formatter(state, exception));
        }
    }
}
