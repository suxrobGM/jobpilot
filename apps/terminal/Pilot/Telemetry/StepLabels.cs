using System.Text.Json;

namespace JobPilot.Terminal.Pilot.Telemetry;

/// <summary>One tool call as both CLIs report it: the bare tool name and its arguments.</summary>
public sealed record ToolCall(string Name, JsonElement? Arguments, bool Failed);

/// <summary>
/// Turns a tool call into a short readable step. Labels only: never typed values, page text, query
/// strings or whole commands, because the steps leave the machine for the web.
/// </summary>
public static class StepLabels
{
    private const int MaxTarget = 60;

    /// <summary>The tool call in a log record, or null for any other event.</summary>
    public static ToolCall? ToolCallIn(Dictionary<string, JsonElement> attributes)
    {
        var name = OtlpLogs.Text(attributes, "event.name");
        var failed = attributes.TryGetValue("success", out var success) &&
            ((success.TryGetProperty("boolValue", out var flag) && flag.ValueKind == JsonValueKind.False) ||
            string.Equals(OtlpLogs.Text(attributes, "success"), "false", StringComparison.OrdinalIgnoreCase));
        if (name is "tool_result" or "claude_code.tool_result")
        {
            var tool = OtlpLogs.Text(attributes, "tool_name");
            if (tool == "mcp_tool")
            {
                tool = Property(Parse(OtlpLogs.Text(attributes, "tool_parameters")), "mcp_tool_name");
            }

            return tool is null ? null : new ToolCall(BareName(tool), Parse(OtlpLogs.Text(attributes, "tool_input")), failed);
        }

        // Codex's code-mode `exec` wraps calls that each report on their own.
        if (name == "codex.tool_result" && OtlpLogs.Text(attributes, "tool_name") is { } codexTool and not "exec")
        {
            return new ToolCall(BareName(codexTool), Parse(OtlpLogs.Text(attributes, "arguments")), failed);
        }

        return null;
    }

    public static string? Label(ToolCall call)
    {
        var args = call.Arguments;
        var label = call.Name switch
        {
            "Bash" or "exec_command" or "shell" or "shell_command" or "local_shell" => CommandLabels.For(args),
            "Agent" or "Task" => Started(Property(args, "subagent_type")),
            "spawn_agent" => Started(Property(args, "agent_type") ?? Property(args, "agent") ?? Property(args, "name")),
            "Skill" => Shorten(Property(args, "skill")) is { } skill ? $"Used the {skill} skill" : null,
            "Read" or "view_image" => "Read a file",
            "Write" => "Wrote a file",
            "Edit" or "MultiEdit" or "NotebookEdit" or "apply_patch" => "Edited a file",
            "Glob" or "Grep" => "Searched files",
            "WebFetch" => Host(Property(args, "url")) is { } host ? $"Fetched {host}" : "Fetched a page",
            "WebSearch" or "web_search" => "Searched the web",
            _ when call.Name.StartsWith("browser_", StringComparison.Ordinal) => BrowserLabel(call.Name, args),
            _ => null,
        };
        return call.Failed && label is not null ? $"Failed: {label}" : label;
    }

    private static string BrowserLabel(string tool, JsonElement? args)
    {
        return tool switch
        {
            "browser_navigate" => OpenedPage(args),
            "browser_click" => Clicked(args),
            "browser_fill_form" => FilledLabel(Count(args, "fields")),
            "browser_type" => "Typed into a field",
            "browser_select_option" => "Picked a form option",
            "browser_hover" => "Hovered on the page",
            "browser_press_key" => "Pressed a key",
            "browser_file_upload" => "Uploaded a file",
            "browser_snapshot" => "Read the page",
            "browser_take_screenshot" => "Took a screenshot",
            "browser_wait_for" => "Waited on the page",
            "browser_navigate_back" => "Went back",
            "browser_tabs" => Property(args, "action") switch
            {
                "new" => OpenedPage(args, "Opened a tab"),
                "list" => "Listed browser tabs",
                "close" => "Closed a tab",
                _ => "Switched tabs",
            },
            "browser_handle_dialog" => "Answered a dialog",
            "browser_evaluate" or "browser_run_code" or "browser_run_code_unsafe" => "Ran a script on the page",
            "browser_close" => "Closed the browser",
            _ => "Used the browser",
        };
    }

    private static string FilledLabel(int fields) => fields switch
    {
        0 => "Filled a form",
        1 => "Filled 1 field",
        _ => $"Filled {fields} fields",
    };

    private static string Started(string? agent) => Shorten(agent) is { } name ? $"Started {name}" : "Started a helper";

    private static string Clicked(JsonElement? args) => Property(args, "element")?.Trim().ToLowerInvariant() switch
    {
        "apply" or "apply now" => "Clicked Apply",
        "continue" or "next" => "Advanced to the next step",
        "next page" => "Opened the next results page",
        "submit" or "submit application" => "Clicked Submit",
        _ => "Clicked on the page",
    };

    // Both paths and queries can carry tokens or user data.
    private static string OpenedPage(JsonElement? args, string unknown = "Opened a page") =>
        Shorten(Host(Property(args, "url"))) is { } host ? $"Opened {host}" : unknown;

    private static string? Host(string? url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https"))
        {
            return null;
        }

        var host = uri.IdnHost;
        return host.StartsWith("www.", StringComparison.Ordinal) ? host[4..] : host;
    }

    private static string? Shorten(string? text, int max = MaxTarget)
    {
        var line = text?.ReplaceLineEndings(" ").Trim();
        if (string.IsNullOrEmpty(line))
        {
            return null;
        }

        return line.Length > max ? line[..(max - 1)] + "…" : line;
    }

    private static int Count(JsonElement? args, string key) =>
        args is { ValueKind: JsonValueKind.Object } value && value.TryGetProperty(key, out var array) && array.ValueKind == JsonValueKind.Array
            ? array.GetArrayLength()
            : 0;

    private static string? Property(JsonElement? args, string key) =>
        args is { ValueKind: JsonValueKind.Object } value && value.TryGetProperty(key, out var property) && property.ValueKind == JsonValueKind.String
            ? property.GetString()
            : null;

    private static JsonElement? Parse(string? json)
    {
        if (string.IsNullOrEmpty(json))
        {
            return null;
        }

        try
        {
            using var document = JsonDocument.Parse(json);
            return document.RootElement.Clone();
        }
        catch (JsonException)
        {
            return null;
        }
    }

    // MCP tools can arrive as `mcp__<server>__<tool>`.
    private static string BareName(string tool)
    {
        var last = tool.LastIndexOf("__", StringComparison.Ordinal);
        return tool.StartsWith("mcp__", StringComparison.Ordinal) && last > 4 ? tool[(last + 2)..] : tool;
    }
}
