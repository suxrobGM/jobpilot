"use client";

import "@xterm/xterm/css/xterm.css";
import { type ReactElement, useEffect, useRef } from "react";
import { alpha, Box, useTheme } from "@mui/material";
import { FitAddon } from "@xterm/addon-fit";
import { type ITheme, Terminal } from "@xterm/xterm";
import { API_BASE_URL } from "@/api/base-url";
import { api } from "@/api/client";
import { startSession, TERMINAL_WS_URL, type TerminalProviderId } from "@/lib/terminal/client";
import { connectWebSocket, type WebSocketClient } from "@/lib/terminal/websocket";
import { toBase64 } from "@/utils/base64";

const RESIZE_DEBOUNCE_MS = 220;

/** Module scope: the race is between mounts, and a remount can pass the abort check before cleanup. */
let pendingStart: Promise<unknown> | null = null;

const TERMINAL_FONT_FAMILY = "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace";
const SHIFT_ENTER_B64 = toBase64("\x1b[13;2u");
const CTRL_C_B64 = toBase64("\x03");

const DIM = 2;
const RED = 31;
const YELLOW = 33;

interface TerminalPanelProps {
  provider: TerminalProviderId;
}

type SendInput = (b64: string) => void;

function notice(color: number, text: string): string {
  return `\x1b[${color}m[terminal] ${text}\x1b[0m`;
}

function isCtrl(event: KeyboardEvent, code: string): boolean {
  return event.ctrlKey && !event.altKey && !event.metaKey && event.code === code;
}

function createKeyHandler(
  terminal: Terminal,
  sendInput: SendInput,
): (event: KeyboardEvent) => boolean {
  return (event) => {
    if (event.type !== "keydown") {
      return true;
    }

    if (event.key === "Enter" && event.shiftKey) {
      event.preventDefault();
      sendInput(SHIFT_ENTER_B64);
      return false;
    }
    if (isCtrl(event, "KeyC")) {
      // Ctrl+C only interrupts the running process; the Stop button kills the session.
      event.preventDefault();
      if (terminal.hasSelection()) {
        void navigator.clipboard?.writeText(terminal.getSelection());
      } else {
        sendInput(CTRL_C_B64);
      }
      return false;
    }
    if (isCtrl(event, "KeyV")) {
      event.preventDefault();
      void navigator.clipboard?.readText().then((text) => {
        if (text) {
          sendInput(toBase64(text));
        }
      });
      return false;
    }
    return true;
  };
}

/** On failure, writes the reason to the terminal and resolves false. */
async function openSession(
  terminal: Terminal,
  fit: FitAddon,
  provider: TerminalProviderId,
  signal: AbortSignal,
): Promise<boolean> {
  terminal.writeln(notice(DIM, "connecting…"));

  const [{ data, error }, userResult] = await Promise.all([
    api.auth.tokens.terminal.post(),
    api.user.get(),
  ]);
  if (signal.aborted) {
    return false;
  }
  if (error) {
    terminal.writeln(
      notice(
        RED,
        `couldn't authenticate the agent - sign in to JobPilot, then restart the terminal. (${error.value.message})`,
      ),
    );
    return false;
  }

  try {
    fit.fit();
    pendingStart ??= startSession({
      cols: terminal.cols,
      rows: terminal.rows,
      provider,
      apiToken: data.token,
      webUrl: window.location.origin,
      apiUrl: API_BASE_URL,
      browserExtensionToken: userResult.data?.user.browserExtensionToken,
    }).finally(() => {
      pendingStart = null;
    });
    await pendingStart;
    return !signal.aborted;
  } catch (err) {
    if (signal.aborted) {
      return false;
    }

    const message = (err as Error).message;
    terminal.writeln(notice(RED, `failed to start session: ${message}`));

    if (/Failed to start '(claude|codex|devin)'/.test(message)) {
      terminal.writeln(
        notice(
          YELLOW,
          "Install the CLI and make sure it's on PATH, then restart the JobPilot host.",
        ),
      );
    }
    return false;
  }
}

export function TerminalPanel(props: TerminalPanelProps): ReactElement {
  const { provider } = props;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const terminalRef = useRef<Terminal | null>(null);
  const { palette } = useTheme();
  const background = palette.surfaces.base;
  const foreground = palette.text.primary;
  const accent = palette.primary.main;

  // Retheme the live terminal in place - remounting it would wipe the visible session.
  // Declared before the mount effect so themeRef is filled by the time the terminal is created.
  const themeRef = useRef<ITheme>(undefined);
  useEffect(() => {
    const theme: ITheme = {
      background,
      foreground,
      cursor: accent,
      selectionBackground: alpha(accent, 0.25),
    };
    themeRef.current = theme;
    if (terminalRef.current) {
      terminalRef.current.options.theme = theme;
    }
  }, [background, foreground, accent]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) {
      return;
    }

    const terminal = new Terminal({
      cursorBlink: true,
      fontFamily: TERMINAL_FONT_FAMILY,
      fontSize: 13,
      scrollOnUserInput: true,
      smoothScrollDuration: 0,
      windowsPty: { backend: "conpty" },
      theme: themeRef.current,
    });
    terminalRef.current = terminal;

    const fit = new FitAddon();
    terminal.loadAddon(fit);
    terminal.open(container);

    const abort = new AbortController();
    let socket: WebSocketClient | null = null;

    const fitAndResize = (): void => {
      try {
        fit.fit();
        socket?.sendJson({ type: "resize", cols: terminal.cols, rows: terminal.rows });
      } catch {
        // container not laid out yet
      }
    };

    // sendJson is a no-op after the socket closes, so late key events are harmless.
    const sendInput: SendInput = (data) => {
      socket?.sendJson({ type: "input", data });
    };
    terminal.attachCustomKeyEventHandler(createKeyHandler(terminal, sendInput));
    terminal.onData((data) => sendInput(toBase64(data)));

    // socket.close() in the cleanup detaches these callbacks, so none can hit a disposed terminal.
    const write = (data: string | Uint8Array): void => {
      terminal.write(data);
    };
    openSession(terminal, fit, provider, abort.signal).then((started) => {
      if (started) {
        socket = connectWebSocket(TERMINAL_WS_URL, {
          onOpen: fitAndResize,
          onBinary: write,
          onText: write,
          onClose: () => write(`\r\n${notice(YELLOW, "disconnected")}\r\n`),
        });
      }
    });

    let resizeTimer: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver(() => {
      if (resizeTimer) {
        clearTimeout(resizeTimer);
      }
      resizeTimer = setTimeout(fitAndResize, RESIZE_DEBOUNCE_MS);
    });
    observer.observe(container);

    return () => {
      abort.abort();
      if (resizeTimer) {
        clearTimeout(resizeTimer);
      }
      observer.disconnect();
      socket?.close(1000, "panel unmounted");
      terminalRef.current = null;
      terminal.dispose();
    };
  }, [provider]);

  return (
    <Box
      ref={containerRef}
      sx={(t) => ({
        flex: 1,
        minHeight: 0,
        backgroundColor: t.palette.surfaces.base,
        overflow: "hidden",
        position: "relative",
        px: 1,
        py: 0.5,
        "& .xterm": { height: "100%", maxWidth: "100%" },
        "& .xterm-viewport": { overscrollBehavior: "contain" },
      })}
    />
  );
}
