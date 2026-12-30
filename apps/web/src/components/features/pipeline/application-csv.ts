import {
  type ApplicationImport,
  applicationImportRowSchema,
  MAX_IMPORT_ROWS,
} from "@jobpilot/contracts/application";
import { parse } from "csv-parse/browser/esm/sync";
import { z } from "zod/v4";

export function parseApplicationCsv(text: string): ApplicationImport {
  const [header, ...rows]: string[][] = parse(text, {
    bom: true,
    skip_empty_lines: true,
    trim: true,
  });
  if (!header || !rows.length || rows.length > MAX_IMPORT_ROWS) {
    throw new Error(`Choose a CSV with a header and 1–${MAX_IMPORT_ROWS} applications.`);
  }
  const columns = header.map((name) => name.toLowerCase().replace(/[ _-]/g, ""));
  const index = (...names: string[]) => columns.findIndex((name) => names.includes(name));
  const title = index("title", "jobtitle", "position", "role");
  const company = index("company", "companyname");
  const url = index("url", "joburl", "link", "joblink");
  const appliedAt = index("date", "appliedat", "dateapplied", "applieddate", "applicationdate");
  const status = index("status");
  if ([title, company, url, appliedAt].includes(-1)) {
    throw new Error("Include columns for title, company, URL and date applied.");
  }
  return rows.map((row, i) => {
    const date = z.iso.date().safeParse(row[appliedAt]);
    if (!date.success) {
      throw new Error(`Row ${i + 2} needs a valid date in YYYY-MM-DD format.`);
    }
    const parsed = applicationImportRowSchema.safeParse({
      title: row[title],
      company: row[company],
      url: row[url],
      // Keep the calendar day in the importing user's time zone.
      appliedAt: new Date(`${date.data}T12:00:00`).toISOString(),
      status: row[status]?.trim().toLowerCase() || "applied",
    });
    if (!parsed.success) {
      throw new Error(`Check ${String(parsed.error.issues[0]?.path[0])} in row ${i + 2}.`);
    }
    return parsed.data;
  });
}
