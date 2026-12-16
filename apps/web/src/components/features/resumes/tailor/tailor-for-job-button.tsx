"use client";

import { type ReactElement, useState } from "react";
import { AutoFixHigh } from "@mui/icons-material";
import { useQuery } from "@tanstack/react-query";
import { pilotQueries } from "@/api/queries";
import { AgentOnlyButton } from "@/components/ui/buttons";
import { JobDescriptionDialog } from "./job-description-dialog";

interface TailorForJobButtonProps {
  size?: "small" | "medium";
}

const TAILORING_OFF = "Tailoring is off in pilot settings.";

export function TailorForJobButton(props: TailorForJobButtonProps): ReactElement {
  const { size = "small" } = props;
  const [open, setOpen] = useState(false);
  const state = useQuery(pilotQueries.state());
  // Read fresh per render: the mode can flip between enqueuing and opening the dialog.
  const tailoringOff = state.data?.config.resumeTailoring.mode === "off";

  return (
    <>
      <AgentOnlyButton
        size={size}
        variant="contained"
        startIcon={<AutoFixHigh />}
        onClick={() => setOpen(true)}
        disabled={tailoringOff}
        tooltip={tailoringOff ? TAILORING_OFF : ""}
      >
        Tailor for job
      </AgentOnlyButton>
      <JobDescriptionDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}
