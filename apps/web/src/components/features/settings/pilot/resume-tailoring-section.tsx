"use client";

import type { ReactElement } from "react";
import { useState } from "react";
import { Alert, Button, Grid, Stack, TextField, Typography } from "@mui/material";
import { useSelector } from "@tanstack/react-form";
import { useQueries, useQuery } from "@tanstack/react-query";
import { api } from "@/api/client";
import { credentialQueries, resumeQueries } from "@/api/queries";
import { useApiMutation } from "@/api/use-api-mutation";
import { FormSection } from "@/components/ui/form";
import { withForm } from "@/components/ui/form/tanstack";
import { useToast } from "@/providers/toast-provider";
import { SETTINGS_FORM_DEFAULTS } from "./form-schema";

const MODE_ITEMS = [
  {
    value: "off",
    label: "Off",
    description: "Submits the base resume as-is. Nothing is tailored anywhere.",
  },
  {
    value: "internal",
    label: "Internal",
    description: "Tailors inside JobPilot and renders the PDF here.",
  },
  {
    value: "external",
    label: "External",
    description: "Your own resume backend tailors and renders the PDF.",
  },
] as const;

/** Write-only token input: the key is never read back, only replaced. */
function ExternalTokenInput(): ReactElement {
  const toast = useToast();
  const [value, setValue] = useState("");
  const credentials = useQuery(credentialQueries.list());
  const existing = (credentials.data ?? []).find(
    (c) => c.kind === "service" && c.provider === "external-resume-backend",
  );

  const save = useApiMutation(
    (apiKey: string) =>
      existing
        ? api.credentials({ id: existing.id }).patch({ apiKey })
        : api.credentials.post({ kind: "service", provider: "external-resume-backend", apiKey }),
    {
      invalidate: [credentialQueries.all],
      successMessage: "Token saved.",
      onSuccess: () => setValue(""),
    },
  );

  const submit = async (): Promise<void> => {
    if (!value.trim()) {
      toast.error("Paste the token first");
      return;
    }
    await save.mutateAsync(value.trim());
  };

  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
      <TextField
        label={existing?.hasApiKey ? "Replace backend token" : "Backend token"}
        type="password"
        size="small"
        fullWidth
        value={value}
        onChange={(e) => setValue(e.target.value)}
        helperText={
          existing?.hasApiKey
            ? "A token is saved. Paste a new one to replace it."
            : "No token saved yet — external tailoring cannot authenticate without one."
        }
        autoComplete="off"
      />
      <Button
        variant="outlined"
        onClick={submit}
        disabled={save.isPending || !value.trim()}
        sx={{ whiteSpace: "nowrap" }}
      >
        Save token
      </Button>
    </Stack>
  );
}

interface CompatibilityReport {
  unsupportedSections: string[];
  missingEmail: boolean;
  unparseableDates: string[];
  droppedBasics: string[];
}

/** Per-resume dry-run of what the external format cannot represent — guidance, never a gate. */
function CompatibilityCheck(): ReactElement | null {
  const resumes = useQuery(resumeQueries.list());
  const rows = resumes.data ?? [];
  const reports = useQueries({
    queries: rows.map((resume) => ({
      queryKey: [...resumeQueries.all, "external-compatibility", resume.id],
      queryFn: async () => {
        const response = await api.resumes({ id: resume.id })["external-compatibility"].get();
        if (response.error) {
          throw response.error;
        }
        return response.data as CompatibilityReport;
      },
    })),
  });

  if (rows.length === 0) {
    return null;
  }

  return (
    <Stack spacing={1}>
      {rows.map((resume, index) => {
        const report = reports[index]?.data;
        if (!report) {
          return null;
        }
        const problems: string[] = [];
        if (report.unsupportedSections.length > 0) {
          problems.push(
            `content in ${report.unsupportedSections.join(", ")} cannot be represented`,
          );
        }
        if (report.missingEmail) {
          problems.push("no email — the external format requires one");
        }
        if (report.unparseableDates.length > 0) {
          problems.push(`${report.unparseableDates.length} date(s) outside the external grammar`);
        }
        if (report.droppedBasics.length > 0) {
          problems.push(`${report.droppedBasics.join(" and ")} not exported`);
        }
        if (problems.length === 0) {
          return null;
        }
        return (
          <Alert severity="warning" key={resume.id}>
            <Typography variant="body2">
              <strong>{resume.label}</strong>: {problems.join("; ")}. The external base you map is
              authoritative at runtime — this only warns what a JobPilot-side export would lose.
            </Typography>
          </Alert>
        );
      })}
    </Stack>
  );
}

export const ResumeTailoringSection = withForm({
  defaultValues: SETTINGS_FORM_DEFAULTS,
  render: function ResumeTailoringSection({ form }) {
    const mode = useSelector(form.store, (s) => s.values.resumeTailoring.mode);

    return (
      <FormSection
        title="Resume tailoring"
        description="Whether applications submit a tailored resume, and which engine produces it."
      >
        <Grid container spacing={2}>
          <Grid size={{ xs: 12, sm: 6 }}>
            <form.AppField name="resumeTailoring.mode">
              {(field) => <field.Select label="Tailoring mode" items={[...MODE_ITEMS]} />}
            </form.AppField>
          </Grid>
          {mode === "off" && (
            <Grid size={12}>
              <Alert severity="info">
                Tailoring is off — every application submits the base resume unchanged.
              </Alert>
            </Grid>
          )}
          {mode === "external" && (
            <>
              <Grid size={{ xs: 12, sm: 6 }}>
                <form.AppField name="resumeTailoring.externalBackendUrl">
                  {(field) => (
                    <field.TextField label="Backend URL" placeholder="http://localhost:8000" />
                  )}
                </form.AppField>
              </Grid>
              <Grid size={12}>
                <ExternalTokenInput />
              </Grid>
              <Grid size={12}>
                <Alert severity="info">
                  The agent on this machine calls your backend directly — the cloud never does. Map
                  each resume to its external base when the agent asks.
                </Alert>
              </Grid>
              <Grid size={12}>
                <CompatibilityCheck />
              </Grid>
            </>
          )}
        </Grid>
      </FormSection>
    );
  },
});
