"use client";

import { type ReactElement, useState } from "react";
import { Close } from "@mui/icons-material";
import { Alert, IconButton, Typography } from "@mui/material";
import {
  dismissProviderVersion,
  readDismissedProviderVersions,
} from "@/lib/terminal/agent-storage";
import {
  providerDisplayName,
  type TerminalProviderId,
  type TerminalProviderInfo,
} from "@/lib/terminal/client";

interface ProviderVersionBannerProps {
  provider: TerminalProviderId;
  providers: TerminalProviderInfo[];
}

function message(info: TerminalProviderInfo, label: string): string | null {
  const tested = `${info.versionFloor} - ${info.versionCeiling}`;

  switch (info.versionStatus) {
    case "tooOld":
      return `${label} ${info.version} is older than the tested ${tested}. Update ${label} so the agent can drive it.`;
    case "tooNew":
      return `${label} ${info.version} is newer than the tested ${tested}. Some agent features may misbehave.`;
    case "unknown":
      return `Could not read the ${label} version - it may not be installed. Some agent features may misbehave.`;
    default:
      return null;
  }
}

/** Advisory only: the host never refuses a session because of a version, so this can be dismissed. */
export function ProviderVersionBanner(props: ProviderVersionBannerProps): ReactElement | null {
  const { provider, providers } = props;
  const info = providers.find((entry) => entry.id === provider);
  const [dismissedKey, setDismissedKey] = useState<string | null>(null);

  if (!info) {
    return null;
  }

  const text = message(info, providerDisplayName(provider));
  if (text === null) {
    return null;
  }

  const key = `${provider}:${info.version ?? "unknown"}`;
  if (dismissedKey === key || readDismissedProviderVersions().includes(key)) {
    return null;
  }

  const dismiss = (): void => {
    dismissProviderVersion(key);
    setDismissedKey(key);
  };

  return (
    <Alert
      severity="warning"
      sx={{ borderRadius: 0, py: 0.5 }}
      action={
        <IconButton size="small" aria-label="Dismiss version notice" onClick={dismiss}>
          <Close fontSize="sm" />
        </IconButton>
      }
    >
      <Typography variant="captionMuted">{text}</Typography>
    </Alert>
  );
}
