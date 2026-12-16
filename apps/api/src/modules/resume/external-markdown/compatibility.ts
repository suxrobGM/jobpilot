import type { ResumeData } from "@jobpilot/contracts/resume";
import { externalDateRange } from "./dates";

export interface CompatibilityReport {
  unsupportedSections: string[];
  missingEmail: boolean;
  unparseableDates: string[];
  droppedBasics: string[];
}

/** Dry-run report of what the external format cannot represent — a report, never a gate. */
export function compatibilityReport(data: ResumeData): CompatibilityReport {
  const unsupportedSections: string[] = [];
  for (const key of ["publications", "awards", "certifications", "sections"] as const) {
    if (data[key].length > 0) {
      unsupportedSections.push(key);
    }
  }

  const unparseableDates: string[] = [];
  for (const entry of data.experience) {
    const label = `${entry.title} at ${entry.company}`;
    const range = externalDateRange(entry.start, entry.end, label);
    if ("error" in range) {
      unparseableDates.push(range.error);
    }
  }
  for (const entry of data.education) {
    const label = `${entry.degree} at ${entry.school}`;
    const range = externalDateRange(entry.start, entry.end, label);
    if ("error" in range) {
      unparseableDates.push(range.error);
    }
  }

  const droppedBasics: string[] = [];
  if (data.basics.headline) {
    droppedBasics.push("headline");
  }
  if (data.basics.website) {
    droppedBasics.push("website");
  }
  if (data.basics.linkedin) {
    droppedBasics.push("linkedin");
  }
  if (data.experience.some((entry) => entry.location)) {
    droppedBasics.push("experience locations");
  }
  if (data.projects.some((project) => project.start || project.end)) {
    droppedBasics.push("project dates");
  }

  return {
    unsupportedSections,
    missingEmail: !data.basics.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(data.basics.email),
    unparseableDates,
    droppedBasics,
  };
}
