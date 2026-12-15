import type { ResumeData } from "@jobpilot/contracts/resume";
import { externalDateRange } from "./dates";

export type RenderResult = { ok: true; markdown: string } | { ok: false; errors: string[] };

const UNSUPPORTED_ARRAYS = ["publications", "awards", "certifications", "sections"] as const;

/**
 * ResumeData rendered into the external backend's markdown grammar. Pure and deterministic.
 * Honest block: anything the fixed-section format cannot represent is a named error, never a
 * silent omission.
 */
export function renderExternalMarkdown(data: ResumeData): RenderResult {
  const errors: string[] = [];

  // The consumer requires local@domain.tld; a bare `a@b` renders then 400s at import time.
  if (!data.basics.email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(data.basics.email)) {
    errors.push("basics.email is required — the external format hard-requires an Email bullet");
  }
  for (const key of UNSUPPORTED_ARRAYS) {
    if (data[key].length > 0) {
      errors.push(`${key}: content present but the external format has no section for it`);
    }
  }

  const workLines: string[] = [];
  data.experience.forEach((entry, index) => {
    const label = `${entry.title} at ${entry.company}`;
    const range = externalDateRange(entry.start, entry.end, label);
    if ("error" in range) {
      errors.push(range.error);
    } else {
      workLines.push(`### ${entry.title} - ${entry.company} (${range.range}) [order: ${index}]`);
      for (const bullet of entry.bullets) {
        workLines.push(`- ${bullet}`);
      }
      workLines.push("");
    }
  });

  const educationLines: string[] = [];
  data.education.forEach((entry, index) => {
    const label = `${entry.degree} at ${entry.school}`;
    const range = externalDateRange(entry.start, entry.end, label);
    if ("error" in range) {
      errors.push(range.error);
    } else {
      educationLines.push(
        `### ${entry.degree} - ${entry.school} (${range.range}) [order: ${index}]`,
      );
      for (const detail of entry.details) {
        educationLines.push(`- ${detail}`);
      }
      educationLines.push("");
    }
  });

  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const lines: string[] = [`# ${data.basics.name}`, ""];
  if (data.basics.location) {
    lines.push(`- Location: ${data.basics.location}`);
  }
  lines.push(`- Email: ${data.basics.email}`);
  if (data.basics.github) {
    lines.push(`- GitHub: ${data.basics.github}`);
  }
  if (data.basics.phone) {
    lines.push(`- Mobile: ${data.basics.phone}`);
  }
  // Mirrored content must never be publicly fetchable on the consumer side.
  lines.push("- Visibility: private");
  lines.push("");

  if (data.summary && data.summary.trim().length > 0) {
    lines.push("## Summary", "", data.summary.trim(), "");
  }

  if (educationLines.length > 0) {
    lines.push("## Education", "", ...educationLines);
  }

  const skills = data.skills.flatMap((group) => group.items);
  if (skills.length > 0) {
    lines.push("## Skills", "");
    // 0% = no proficiency claim; the consumer mandates a percentage on every skill bullet.
    skills.forEach((skill, index) => {
      lines.push(`- ${skill} - 0% [order: ${index}]`);
    });
    lines.push("");
  }

  if (workLines.length > 0) {
    lines.push("## Work Experience", "", ...workLines);
  }

  if (data.projects.length > 0) {
    lines.push("## Portfolio Projects", "");
    data.projects.forEach((project, index) => {
      lines.push(`### ${project.name} [order: ${index}]`);
      if (project.url) {
        lines.push(`- Live: ${project.url}`);
      }
      if (project.keywords.length > 0) {
        lines.push(`- Technologies: ${project.keywords.join(", ")}`);
      }
      if (project.description) {
        lines.push(`- Description: ${project.description}`);
      }
      for (const bullet of project.bullets) {
        lines.push(`- ${bullet}`);
      }
      lines.push("");
    });
  }

  return {
    ok: true,
    markdown: `${lines
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim()}\n`,
  };
}
