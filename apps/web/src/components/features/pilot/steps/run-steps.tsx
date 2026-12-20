"use client";

import { type ReactElement, useEffect, useRef, useState } from "react";
import { Box, MenuItem, Stack, TextField, Typography } from "@mui/material";
import { useQuery } from "@tanstack/react-query";
import { format } from "date-fns";
import { pilotQueries } from "@/api/queries";
import { RunControls } from "../run-controls";
import { useRunSteps } from "./use-run-steps";

const FOLLOW = "live";

export function RunSteps(): ReactElement {
  const { data: state } = useQuery(pilotQueries.state());
  const history = useQuery(pilotQueries.runHistory([], { page: 1, limit: 10 }));
  const [selected, setSelected] = useState(FOLLOW);
  const current = state?.currentRun ?? null;
  const recent = history.data?.items ?? [];
  const selectedRun = recent.find((run) => run.id === selected);
  const live = selectedRun ? null : current;
  const finished = selectedRun ?? (live ? null : recent[0]);
  const run = live ?? finished;
  const { steps, loading, error } = useRunSteps(run?.id ?? null);
  const scrollRef = useRef<HTMLDivElement>(null);

  const lastStepId = steps.at(-1)?.id;
  const following = live !== null;
  useEffect(() => {
    const list = scrollRef.current;
    if (list) {
      list.scrollTop = following && lastStepId !== undefined ? list.scrollHeight : 0;
    }
  }, [following, lastStepId]);

  return (
    <Stack spacing={1.5} sx={{ p: 2, flex: 1, minHeight: 0 }}>
      <TextField
        select
        size="small"
        label="Run"
        value={selectedRun?.id ?? FOLLOW}
        onChange={(event) => setSelected(event.target.value)}
      >
        <MenuItem value={FOLLOW}>Follow live · latest run when idle</MenuItem>
        {recent.map((item) => (
          <MenuItem key={item.id} value={item.id}>
            {format(item.finishedAt, "MMM d, p")} · {item.title}
          </MenuItem>
        ))}
      </TextField>
      {run && (
        <Stack spacing={0.5}>
          <Typography variant="body1Strong">{run.title}</Typography>
          {live && <RunControls runId={live.id} taskType={live.taskType} />}
          {finished && (
            <Typography variant="body2Muted">
              {finished.summary ?? `Run ${finished.outcome}.`}
            </Typography>
          )}
        </Stack>
      )}
      {!run && (
        <Typography variant="body2Muted">
          {history.isError
            ? "Couldn't load recent runs."
            : "Activity appears when Pilot starts a run."}
        </Typography>
      )}
      {run && error && <Typography variant="body2Muted">Couldn't load activity.</Typography>}
      {run && !error && steps.length === 0 && (
        <Typography variant="body2Muted">
          {loading || live ? "Waiting for activity…" : "No activity was retained for this run."}
        </Typography>
      )}
      <Box ref={scrollRef} sx={{ minHeight: 0, overflowY: "auto" }}>
        <Stack component="ol" spacing={0.75} sx={{ listStyle: "none", m: 0, p: 0 }}>
          {steps.map((step) => (
            <Stack
              component="li"
              key={step.id}
              direction="row"
              spacing={1.5}
              sx={{ alignItems: "baseline" }}
            >
              <Typography variant="captionMuted" sx={{ flexShrink: 0 }}>
                {format(step.at, "HH:mm:ss")}
              </Typography>
              <Typography
                variant="body2"
                color={step.label.startsWith("Failed:") ? "error.main" : "text.primary"}
                sx={{ overflowWrap: "anywhere" }}
              >
                {step.label}
              </Typography>
            </Stack>
          ))}
        </Stack>
      </Box>
      <Typography variant="captionMuted">
        Up to 100 recent actions per run. Logs are temporary.
      </Typography>
    </Stack>
  );
}
