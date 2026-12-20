"use client";

import type { ReactElement } from "react";
import { Button, Stack, Typography } from "@mui/material";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/api/client";
import { unwrap } from "@/api/error";
import { useApiMutation } from "@/api/use-api-mutation";

const CHECKPOINT_TASKS = new Set([
  "job.apply",
  "search.discover",
  "research.explore",
  "question.answered",
]);

interface RunControlsProps {
  runId: string;
  taskType: string;
}

export function RunControls(props: RunControlsProps): ReactElement {
  const { runId, taskType } = props;
  const queryClient = useQueryClient();
  const run = api.pilot.runs({ id: runId });
  const key = ["pilot", "runs", runId, "control"] as const;
  const control = useQuery({
    queryKey: key,
    queryFn: () => unwrap(run.control.get()),
    enabled: CHECKPOINT_TASKS.has(taskType),
    refetchInterval: 4000,
    retry: false,
  });
  const state = control.data?.state;
  const pause = useApiMutation((paused: boolean) => run.control.put({ paused }), {
    onSuccess: (data) => queryClient.setQueryData(key, data),
  });
  const interrupt = useApiMutation(() => run.interrupt.post(), {
    successMessage: "Asked the pilot to stop this task.",
    invalidate: [key],
  });

  return (
    <Stack direction="row" spacing={0.5} sx={{ alignItems: "center", flexWrap: "wrap" }}>
      {state === "pausing" && (
        <Typography variant="captionMuted">Pausing at next checkpoint</Typography>
      )}
      {state === "paused" && <Typography variant="captionMuted">Paused</Typography>}
      {state === "stopping" && <Typography variant="captionMuted">Stop requested</Typography>}
      {state && state !== "stopping" && (
        <Button
          size="small"
          loading={pause.isPending}
          disabled={interrupt.isPending}
          onClick={() => pause.mutate(state === "running")}
        >
          {state === "running" ? "Pause" : "Resume"}
        </Button>
      )}
      <Button
        size="small"
        color="error"
        loading={interrupt.isPending}
        onClick={() => interrupt.mutate()}
      >
        Stop
      </Button>
    </Stack>
  );
}
