"use client";

import { type ReactElement, type ReactNode, useState } from "react";
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Avatar,
  alpha,
  Card,
  Stack,
  Typography,
} from "@mui/material";
import { LinkButton } from "@/components/ui/buttons";
import { CopyField } from "@/components/ui/display";
import { formatSkillCommand, type TerminalProviderId } from "@/lib/terminal/client";
import { HostInstallCommands } from "./host-install-commands";
import { PLUGIN_COMMANDS } from "./provider-commands";
import { ProviderTabs } from "./provider-tabs";

const PLUGIN_STEP_COPY: Record<TerminalProviderId, string> = {
  claude: "Run these in Claude Code. The terminal, desktop app, and VS Code extension all work.",
  codex: "Run these in a terminal where the Codex CLI is installed.",
  devin:
    "No plugin to install — sign in once, and the agent gets its skills when it starts. Tested with Devin CLI 3000.15.14 to 3000.17.16.",
};

const SETUP_STEP_COPY: Record<TerminalProviderId, string> = {
  claude:
    "In the same Claude Code session, run setup. It installs the JobPilot agent on your computer and starts it. If it's already installed, setup updates it. This is the only command you need to type.",
  codex:
    "Start a new Codex session and run $setup. It installs the JobPilot agent on your computer and starts it. If it's already installed, setup updates it. This is the only command you need to type.",
  devin:
    "Start a new Devin session and run /setup. It installs the JobPilot agent on your computer and starts it. If it's already installed, setup updates it. This is the only command you need to type.",
};

interface InstallStepProps {
  number: number;
  title: string;
  children: ReactNode;
}

function InstallStep(props: InstallStepProps): ReactElement {
  const { number, title, children } = props;
  return (
    <Card component={Stack} spacing={1.5} sx={{ padding: { xs: 2.5, md: 3 } }}>
      <Stack direction="row" spacing={1.5} sx={{ alignItems: "center" }}>
        <Avatar
          sx={(theme) => ({
            width: 28,
            height: 28,
            ...theme.typography.body1Strong,
            color: theme.palette.accent.primary,
            backgroundColor: "transparent",
            border: `1px solid ${alpha(theme.palette.accent.primary, 0.4)}`,
          })}
        >
          {number}
        </Avatar>
        <Typography variant="h4" component="h6">
          {title}
        </Typography>
      </Stack>
      {children}
    </Card>
  );
}

export function InstallGuide(): ReactElement {
  const [provider, setProvider] = useState<TerminalProviderId>("claude");

  return (
    <Stack spacing={3}>
      <InstallStep
        number={1}
        title={provider === "devin" ? "Sign in to Devin" : "Add the JobPilot plugin"}
      >
        <ProviderTabs value={provider} onChange={setProvider} />
        <Typography variant="body2Muted">{PLUGIN_STEP_COPY[provider]}</Typography>
        <Stack spacing={1}>
          {PLUGIN_COMMANDS[provider].map((command) => (
            <CopyField
              key={command}
              value={command}
              copyMessage="Command copied"
              ariaLabel="Copy plugin command"
            />
          ))}
        </Stack>
      </InstallStep>

      <InstallStep number={2} title="Run setup">
        <Typography variant="body2Muted">{SETUP_STEP_COPY[provider]}</Typography>
        <CopyField
          value={formatSkillCommand(provider, "setup")}
          copyMessage="Command copied"
          ariaLabel="Copy setup command"
        />
      </InstallStep>

      <InstallStep number={3} title="Create your account">
        <Typography variant="body2Muted">
          Sign up and upload your resume. The agent connects to your account by itself. Then tell
          the Pilot what jobs you want.
        </Typography>
        <LinkButton href="/register" variant="contained" size="large" sx={{ alignSelf: "start" }}>
          Create account
        </LinkButton>
      </InstallStep>

      <Accordion>
        <AccordionSummary>
          <Typography variant="body1Muted">
            Need to reinstall the agent without the plugin?
          </Typography>
        </AccordionSummary>
        <AccordionDetails>
          <Stack spacing={1.5}>
            <Typography variant="body2Muted">
              Run the command for your system, then type <code>jobpilot</code> to start it. Codex
              still needs the plugin installed.
            </Typography>
            <HostInstallCommands />
          </Stack>
        </AccordionDetails>
      </Accordion>
    </Stack>
  );
}
