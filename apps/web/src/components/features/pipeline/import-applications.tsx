"use client";

import { type ReactElement, useState } from "react";
import {
  APPLICATION_STATUSES,
  type ApplicationImport,
  MAX_IMPORT_ROWS,
} from "@jobpilot/contracts/application";
import { Alert, Button, TextField, Typography } from "@mui/material";
import { api } from "@/api/client";
import { applicationQueries, pipelineQueries } from "@/api/queries";
import { useApiMutation } from "@/api/use-api-mutation";
import { FormDialogShell } from "@/components/ui/form";
import { plural } from "@/utils/format";

export function ImportApplications(): ReactElement {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ApplicationImport>([]);
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const close = (): void => {
    setRows([]);
    setError("");
    setOpen(false);
  };
  const save = useApiMutation((data: ApplicationImport) => api.applications.import.post(data), {
    invalidate: [applicationQueries.all, pipelineQueries.all],
    successMessage: ({ imported, skipped }) =>
      `Imported ${plural(imported, "application")}. Skipped ${skipped} duplicates.`,
    onSuccess: close,
  });
  async function read(file?: File): Promise<void> {
    setRows([]);
    setError("");
    if (!file) {
      return;
    }
    if (file.size > 2_000_000) {
      setError("Choose a CSV smaller than 2 MB.");
      return;
    }
    setReading(true);
    try {
      const { parseApplicationCsv } = await import("./application-csv");
      setRows(parseApplicationCsv(await file.text()));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not read this file.");
    } finally {
      setReading(false);
    }
  }
  return (
    <>
      <Button variant="outlined" onClick={() => setOpen(true)}>
        Import CSV
      </Button>
      <FormDialogShell
        open={open}
        title="Import application history"
        maxWidth="sm"
        onClose={() => {
          if (!reading && !save.isPending) {
            close();
          }
        }}
        onSubmit={() => {
          if (rows.length) {
            save.mutate(rows);
          }
        }}
        submit={
          <Button
            type="submit"
            variant="contained"
            disabled={!rows.length}
            loading={save.isPending}
          >
            {rows.length ? `Import ${plural(rows.length, "application")}` : "Import"}
          </Button>
        }
      >
        <Typography>
          Include title, company, URL and date applied (YYYY-MM-DD) for up to {MAX_IMPORT_ROWS}{" "}
          applications. Existing URLs are skipped. This won’t submit applications.
        </Typography>
        <Typography variant="body2">
          Optional status defaults to applied. Supported values include{" "}
          {APPLICATION_STATUSES.join(", ")}.
        </Typography>
        <TextField
          type="file"
          label="CSV file"
          disabled={reading || save.isPending}
          slotProps={{ inputLabel: { shrink: true }, htmlInput: { accept: ".csv,text/csv" } }}
          onChange={(event) => {
            if (event.target instanceof HTMLInputElement) {
              void read(event.target.files?.[0]);
            }
          }}
        />
        {error && <Alert severity="error">{error}</Alert>}
      </FormDialogShell>
    </>
  );
}
