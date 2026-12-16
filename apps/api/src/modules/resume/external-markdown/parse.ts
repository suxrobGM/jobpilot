import { optionalPhoneSchema } from "@jobpilot/contracts/phone";
import type { ResumeData } from "@jobpilot/contracts/resume";

export type ParseResult = { ok: true; data: ResumeData } | { ok: false; errors: string[] };

const KNOWN_SECTIONS = new Set([
  "Summary",
  "Education",
  "Skills",
  "Work Experience",
  "Portfolio Projects",
  "Languages & Frameworks",
]);

const EMAIL_SHAPE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

interface Marked {
  text: string;
  order: number | null;
  active: boolean;
  malformedActive: boolean;
}

/** Strips trailing `[order: N]` / `[active: true|false]` markers in either order. */
function stripMarkers(raw: string): Marked {
  let text = raw.trimEnd();
  let order: number | null = null;
  let active = true;
  let malformedActive = false;
  for (;;) {
    const tail = /\[([^\]]*)\]\s*$/.exec(text);
    if (!tail) {
      break;
    }
    const inner = tail[1].trim();
    const orderMatch = /^order:\s*(-?\d+)$/.exec(inner);
    const activeMatch = /^active:\s*(.*)$/.exec(inner);
    if (orderMatch) {
      order = Number(orderMatch[1]);
    } else if (activeMatch) {
      const value = activeMatch[1].trim();
      if (value === "true" || value === "false") {
        active = value === "true";
      } else {
        malformedActive = true;
      }
    } else {
      break;
    }
    text = text.slice(0, tail.index).trimEnd();
  }
  return { text, order, active, malformedActive };
}

interface Dated {
  title: string;
  range: { start: string; end: string } | null;
}

/** Splits `<title> (<start> - <end>)` — the final parenthesized segment is the range. */
function splitDateRange(text: string): Dated {
  const match = /\(([^()]*)\)\s*$/.exec(text);
  if (!match?.[1].includes("-")) {
    return { title: text.trim(), range: null };
  }
  const inner = match[1];
  const sep = inner.indexOf(" - ");
  if (sep === -1) {
    return { title: text.trim(), range: null };
  }
  return {
    title: text.slice(0, match.index).trim(),
    range: { start: inner.slice(0, sep).trim(), end: inner.slice(sep + 3).trim() },
  };
}

function splitPair(text: string): { head: string; tail: string } {
  const sep = text.indexOf(" - ");
  if (sep === -1) {
    return { head: text.trim(), tail: "" };
  }
  return { head: text.slice(0, sep).trim(), tail: text.slice(sep + 3).trim() };
}

function byOrder<T extends { order: number | null }>(rows: T[]): T[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => (a.row.order ?? a.index) - (b.row.order ?? b.index) || a.index - b.index)
    .map((entry) => entry.row);
}

/**
 * Full external-grammar parse for mirroring externally-authored content back into ResumeData.
 * Lenient where the mirror must not fail: non-conforming contact fields are dropped, declared
 * drops are documented in the spec, inactive rows match what the PDF renders.
 */
export function parseExternalMarkdown(markdown: string): ParseResult {
  const errors: string[] = [];
  const lines = markdown.replace(/^﻿/, "").split("\n");

  // Front matter: first non-blank `---` fence through its close is metadata, never content.
  let cursor = 0;
  while (cursor < lines.length && lines[cursor].trim() === "") {
    cursor += 1;
  }
  if (lines[cursor]?.trim() === "---") {
    cursor += 1;
    while (cursor < lines.length && lines[cursor].trim() !== "---") {
      cursor += 1;
    }
    cursor += 1;
  }

  let name = "";
  const header: Record<string, string> = {};
  interface H3 {
    head: string;
    order: number | null;
    active: boolean;
    bullets: { text: string; active: boolean }[];
  }
  interface Section {
    title: string;
    entries: H3[];
    bullets: { text: string; order: number | null; active: boolean }[];
    body: string[];
  }
  const sections: Section[] = [];
  let section: Section | null = null;
  let entry: H3 | null = null;

  for (; cursor < lines.length; cursor += 1) {
    const line = lines[cursor];
    const trimmed = line.trim();
    if (trimmed === "") {
      continue;
    }
    if (!name && line.startsWith("# ")) {
      name = line.slice(2).trim();
      continue;
    }
    if (line.startsWith("## ")) {
      const title = line.slice(3).trim();
      if (!KNOWN_SECTIONS.has(title)) {
        errors.push(`unknown section '${title}'`);
      }
      section = { title, entries: [], bullets: [], body: [] };
      sections.push(section);
      entry = null;
      continue;
    }
    if (line.startsWith("### ")) {
      if (!section) {
        errors.push(`entry '${trimmed.slice(0, 40)}' outside any section`);
        continue;
      }
      const marked = stripMarkers(line.slice(4));
      if (marked.malformedActive) {
        errors.push(`malformed [active:] marker on '${marked.text.slice(0, 40)}'`);
      }
      entry = { head: marked.text, order: marked.order, active: marked.active, bullets: [] };
      section.entries.push(entry);
      continue;
    }
    if (trimmed.startsWith("- ")) {
      const marked = stripMarkers(trimmed.slice(2));
      if (!section) {
        // header bullets before the first section
        const colon = marked.text.indexOf(":");
        if (colon > 0) {
          header[marked.text.slice(0, colon).trim()] = marked.text.slice(colon + 1).trim();
        }
        continue;
      }
      if (entry) {
        entry.bullets.push({ text: marked.text, active: marked.active });
      } else {
        section.bullets.push({ text: marked.text, order: marked.order, active: marked.active });
      }
      continue;
    }
    if (section && !entry) {
      section.body.push(trimmed);
    }
  }

  if (!name) {
    errors.push("missing '# Name' header");
  }
  if (errors.length > 0) {
    return { ok: false, errors };
  }

  const email = header.Email ?? "";
  const mobile = header.Mobile;
  // libphonenumber rejects a leading '(' before the country code, a common hand-written
  // formatting — retry with parentheses stripped before dropping the number entirely.
  const phoneParsed = mobile
    ? (["raw", "deparenthesized"] as const)
        .map((mode) =>
          optionalPhoneSchema.safeParse(mode === "raw" ? mobile : mobile.replace(/[()]/g, "")),
        )
        .find((attempt) => attempt.success)
    : null;

  const data: ResumeData = {
    basics: {
      name,
      email: EMAIL_SHAPE.test(email) ? email : "",
      phone: phoneParsed?.success && phoneParsed.data ? phoneParsed.data : undefined,
      github: header.GitHub || undefined,
      location: header.Location || undefined,
    },
    summary: undefined,
    experience: [],
    projects: [],
    skills: [],
    education: [],
    publications: [],
    awards: [],
    certifications: [],
    sections: [],
  };

  for (const sec of sections) {
    if (sec.title === "Summary") {
      const text = sec.body.join("\n").trim();
      if (text) {
        data.summary = text;
      }
      continue;
    }
    if (sec.title === "Skills") {
      const items = byOrder(sec.bullets.filter((b) => b.active)).map((b) => {
        const pct = /^(.*?)\s+-\s+\d{1,3}%\s*$/.exec(b.text);
        return (pct ? pct[1] : b.text).trim();
      });
      if (items.length > 0) {
        // The flat consumer list has no groups — one synthesized group carries them all.
        data.skills.push({ group: "Skills", items });
      }
      continue;
    }
    if (sec.title === "Work Experience") {
      for (const row of byOrder(sec.entries.filter((e) => e.active))) {
        const dated = splitDateRange(row.head);
        const pair = splitPair(dated.title);
        const bullets: string[] = [];
        let description = "";
        for (const bullet of row.bullets.filter((b) => b.active)) {
          if (bullet.text.startsWith("Description:")) {
            description = bullet.text.slice("Description:".length).trim();
          } else {
            bullets.push(bullet.text);
          }
        }
        // No description field exists locally — prepended so the content survives visibly.
        if (description) {
          bullets.unshift(description);
        }
        if (!pair.tail || !pair.head) {
          // company is optional in the consumer grammar but required by ResumeData — dropped
          // rather than 422, the same named loss as non-conforming contact fields: a hard-fail
          // here wedges every apply into a mirror failure loop the user cannot fix locally.
          continue;
        }
        data.experience.push({
          company: pair.tail,
          title: pair.head,
          start: dated.range?.start ?? "",
          end: dated.range?.end,
          bullets,
        });
      }
      continue;
    }
    if (sec.title === "Education") {
      for (const row of byOrder(sec.entries.filter((e) => e.active))) {
        const dated = splitDateRange(row.head);
        const pair = splitPair(dated.title);
        const details: string[] = [];
        let degree = "";
        let description = "";
        for (const bullet of row.bullets.filter((b) => b.active)) {
          if (bullet.text.startsWith("Degree:")) {
            degree = bullet.text.slice("Degree:".length).trim();
          } else if (bullet.text.startsWith("Description:")) {
            description = bullet.text.slice("Description:".length).trim();
          } else {
            details.push(bullet.text);
          }
        }
        if (description) {
          details.unshift(description);
        }
        if (!pair.tail) {
          errors.push(
            `education entry '${pair.head}' has no school — the mirror cannot represent it`,
          );
          continue;
        }
        data.education.push({
          school: pair.tail,
          degree: degree || pair.head,
          start: dated.range?.start,
          end: dated.range?.end,
          details,
        });
      }
      continue;
    }
    if (sec.title === "Portfolio Projects") {
      for (const row of byOrder(sec.entries.filter((e) => e.active))) {
        const marked = stripMarkers(row.head);
        const bullets: string[] = [];
        let url: string | undefined;
        let description: string | undefined;
        let keywords: string[] = [];
        for (const bullet of row.bullets.filter((b) => b.active)) {
          if (bullet.text.startsWith("Live:")) {
            url = bullet.text.slice("Live:".length).trim() || undefined;
          } else if (bullet.text.startsWith("Technologies:")) {
            // The grammar carries item-level [active:] flags inside the comma list; inactive
            // items never render, so the mirror drops them rather than leaking the marker text.
            keywords = bullet.text
              .slice("Technologies:".length)
              .split(",")
              .map((item) => stripMarkers(item))
              .filter((item) => item.active && item.text.trim().length > 0)
              .map((item) => item.text.trim());
          } else if (bullet.text.startsWith("Description:")) {
            description = bullet.text.slice("Description:".length).trim() || undefined;
          } else if (
            bullet.text.startsWith("Source:") ||
            bullet.text.startsWith("Image:") ||
            bullet.text.startsWith("Video:")
          ) {
            // declared drop — no local representation
          } else {
            bullets.push(bullet.text);
          }
        }
        data.projects.push({
          name: marked.text,
          url,
          description,
          bullets,
          keywords,
        });
      }
      continue;
    }
    if (sec.title === "Languages & Frameworks") {
      data.sections.push({
        title: "Languages & Frameworks",
        entries: byOrder(sec.entries.filter((e) => e.active)).map((row) => ({
          heading: stripMarkers(row.head).text,
          bullets: row.bullets.filter((b) => b.active).map((b) => b.text),
        })),
      });
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, data };
}
