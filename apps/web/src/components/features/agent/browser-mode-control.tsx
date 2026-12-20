"use client";

import { type ReactElement, useState } from "react";
import { FormControlLabel, Stack, Switch, Typography } from "@mui/material";
import { recheckTerminalHealth } from "@/hooks/use-terminal-health";
import { type BrowserMode, setBrowserMode, TerminalApiError } from "@/lib/terminal/client";
import { useToast } from "@/providers/toast-provider";

interface BrowserModeControlProps {
  browser: BrowserMode;
}

export function BrowserModeControl(props: BrowserModeControlProps): ReactElement {
  const { browser } = props;
  const [saving, setSaving] = useState(false);
  const toast = useToast();
  const needsRestart = browser.activeVisible !== null && browser.activeVisible !== browser.visible;

  const update = async (visible: boolean) => {
    setSaving(true);
    try {
      await setBrowserMode(visible);
      recheckTerminalHealth();
    } catch (error) {
      toast.error(
        error instanceof TerminalApiError ? error.message : "Couldn't change browser mode.",
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Stack sx={{ px: 2, py: 1, borderBottom: 1, borderColor: "divider" }}>
      <FormControlLabel
        control={
          <Switch
            checked={browser.visible}
            disabled={saving}
            onChange={(_event, visible) => void update(visible)}
          />
        }
        label="Show browser window"
      />
      {needsRestart ? (
        <Typography variant="body2Muted">
          The current session is {browser.activeVisible ? "visible" : "headless"}. Restart from the
          Terminal tab when the agent is idle to apply this change.
        </Typography>
      ) : (
        <Typography variant="body2Muted">
          {browser.visible
            ? "The window opens on this computer when the agent visits a site. If Pilot asks you to verify, do it there before answering in Needs you."
            : "The browser runs in the background. Turn this on to watch or handle a verification prompt."}
        </Typography>
      )}
    </Stack>
  );
}
