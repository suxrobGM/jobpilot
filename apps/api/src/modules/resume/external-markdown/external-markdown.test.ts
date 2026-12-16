// T136: the conversion pair is the correctness-critical core — golden round-trip plus every
// documented disposition. Errors are data preconditions (422), never runtime failures.

import type { ResumeData } from "@jobpilot/contracts/resume";
import { compatibilityReport } from "./compatibility";
import { parseExternalMarkdown } from "./parse";
import { renderExternalMarkdown } from "./render";
import { describe, expect, it } from "bun:test";

function fixture(): ResumeData {
  return {
    basics: {
      name: "Jane Doe",
      email: "jane@example.com",
      phone: "+1 415 555 2671",
      github: "https://github.com/janedoe",
      location: "New York, NY",
    },
    summary: "Systems engineer.",
    experience: [
      {
        company: "Tech Corp",
        title: "Senior Software Engineer",
        start: "Jan 2020",
        end: "Present",
        bullets: ["Led team of 5", "Improved performance by 40%"],
      },
      {
        company: "Old Corp",
        title: "Engineer",
        start: "2016",
        end: "2019",
        bullets: [],
      },
    ],
    projects: [
      {
        name: "Portfolio",
        url: "https://example.com",
        description: "Built a scalable API",
        bullets: ["Deployed to production"],
        keywords: ["Rust", "Rocket"],
      },
    ],
    skills: [
      { group: "Languages", items: ["Rust", "Python"] },
      { group: "Tools", items: ["Docker"] },
    ],
    education: [
      {
        school: "University of ABC",
        degree: "Bachelor's in Computer Science",
        start: "Sep 2020",
        end: "May 2024",
        details: ["Graduated with honors"],
      },
    ],
    publications: [],
    awards: [],
    certifications: [],
    sections: [],
  };
}

describe("renderExternalMarkdown", () => {
  it("renders the golden fixture into the external grammar", () => {
    const result = renderExternalMarkdown(fixture());
    if (!result.ok) {
      throw new Error(`unexpected errors: ${result.errors.join("; ")}`);
    }
    expect(result.markdown).toContain("# Jane Doe");
    expect(result.markdown).toContain("- Email: jane@example.com");
    expect(result.markdown).toContain("- Visibility: private");
    expect(result.markdown).toContain("- Mobile: +1 415 555 2671");
    expect(result.markdown).toContain("- GitHub: https://github.com/janedoe");
    expect(result.markdown).toContain("- Location: New York, NY");
    expect(result.markdown).toContain("## Summary");
    expect(result.markdown).toContain(
      "### Senior Software Engineer - Tech Corp (Jan 2020 - Present)",
    );
    expect(result.markdown).toContain("### Engineer - Old Corp (2016 - 2019)");
    expect(result.markdown).toContain("- Rust - 0%");
    expect(result.markdown).toContain("- Python - 0%");
    expect(result.markdown).toContain("- Docker - 0%");
    expect(result.markdown).toContain("### Portfolio");
    expect(result.markdown).toContain("- Technologies: Rust, Rocket");
    expect(result.markdown).toContain("- Live: https://example.com");
    expect(result.markdown).toContain(
      "### Bachelor's in Computer Science - University of ABC (Sep 2020 - May 2024)",
    );
    // never emits front matter — no push flow exists
    expect(result.markdown.startsWith("---")).toBe(false);
  });

  it("omits the summary section when empty", () => {
    const data = fixture();
    data.summary = undefined;
    const result = renderExternalMarkdown(data);
    if (!result.ok) {
      throw new Error("unexpected failure");
    }
    expect(result.markdown).not.toContain("## Summary");
  });

  it("fails when the email is missing", () => {
    const data = fixture();
    data.basics.email = "";
    const result = renderExternalMarkdown(data);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.includes("email"))).toBe(true);
    }
  });

  it("fails naming the entry when a date falls outside the consumer grammar", () => {
    const data = fixture();
    data.experience[0].start = "early 2020ish";
    const result = renderExternalMarkdown(data);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.includes("Senior Software Engineer"))).toBe(true);
    }
  });

  it("fails naming unsupported arrays that have content", () => {
    const data = fixture();
    data.publications = [{ title: "A paper" }];
    data.certifications = [{ name: "AWS" }];
    const result = renderExternalMarkdown(data);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.includes("publications"))).toBe(true);
      expect(result.errors.some((e) => e.includes("certifications"))).toBe(true);
    }
  });

  it("accepts ISO and plain-year dates", () => {
    const data = fixture();
    data.experience[0].start = "2020-01-15";
    data.experience[0].end = "2024";
    const result = renderExternalMarkdown(data);
    expect(result.ok).toBe(true);
  });

  it("converts YYYY-MM month-precision dates to Mon YYYY rather than blocking", () => {
    const data = fixture();
    data.experience[0].start = "2020-01";
    data.experience[0].end = "2024-11";
    const result = renderExternalMarkdown(data);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.markdown).toContain("(Jan 2020 - Nov 2024)");
    }
  });

  it("rejects truly unparseable free-text dates naming the entry", () => {
    const data = fixture();
    data.experience[0].start = "early twenties";
    const result = renderExternalMarkdown(data);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors.some((e) => e.includes("early twenties"))).toBe(true);
    }
  });
});

describe("parseExternalMarkdown", () => {
  it("round-trips the golden fixture modulo documented drops", () => {
    const data = fixture();
    const rendered = renderExternalMarkdown(data);
    if (!rendered.ok) {
      throw new Error("render failed");
    }
    const parsed = parseExternalMarkdown(rendered.markdown);
    if (!parsed.ok) {
      throw new Error(`parse failed: ${parsed.errors.join("; ")}`);
    }
    expect(parsed.data.basics.name).toBe("Jane Doe");
    expect(parsed.data.basics.email).toBe("jane@example.com");
    expect(parsed.data.basics.phone).toBe("+1 415 555 2671");
    expect(parsed.data.summary).toBe("Systems engineer.");
    expect(parsed.data.experience).toHaveLength(2);
    expect(parsed.data.experience[0].title).toBe("Senior Software Engineer");
    expect(parsed.data.experience[0].start).toBe("Jan 2020");
    expect(parsed.data.experience[0].end).toBe("Present");
    expect(parsed.data.experience[0].bullets).toEqual([
      "Led team of 5",
      "Improved performance by 40%",
    ]);
    expect(parsed.data.projects[0].keywords).toEqual(["Rust", "Rocket"]);
    expect(parsed.data.projects[0].description).toBe("Built a scalable API");
    expect(parsed.data.education[0].degree).toBe("Bachelor's in Computer Science");
    expect(parsed.data.education[0].school).toBe("University of ABC");
    expect(parsed.data.education[0].details).toEqual(["Graduated with honors"]);
    // flattened skills land in one synthesized group, percentages stripped
    const items = parsed.data.skills.flatMap((g) => g.items);
    expect(items).toEqual(["Rust", "Python", "Docker"]);
  });

  it("parses real user-authored markdown with front matter, order markers and active flags", () => {
    const markdown = `---
resume_id: "01a14093-81f2-7387-aa71-36329ebd0805"
---
# John Smith
- Location: Berlin
- Email: john@example.com
- Mobile: +49123456789

## Summary

Pragmatic builder.

## Work Experience

### CTO - Startup (2021 - Present) [order: 1]
- Description: Runs engineering
- Hired the first ten engineers

### Intern - BigCo (2018 - 2020) [order: 0] [active: false]
- Did things

## Skills

- Go - 85% [order: 0]
- Rust - 60% [order: 1]

## Languages & Frameworks

### Rust [order: 0]
- Rocket
- Actix
`;
    const parsed = parseExternalMarkdown(markdown);
    if (!parsed.ok) {
      throw new Error(`parse failed: ${parsed.errors.join("; ")}`);
    }
    // order markers control ordering; inactive rows are dropped with the PDF
    expect(parsed.data.experience).toHaveLength(1);
    expect(parsed.data.experience[0].title).toBe("CTO");
    // Description: has no native field — prepended so the content survives visibly
    expect(parsed.data.experience[0].bullets[0]).toBe("Runs engineering");
    expect(parsed.data.experience[0].bullets).toContain("Hired the first ten engineers");
    expect(parsed.data.skills.flatMap((g) => g.items)).toEqual(["Go", "Rust"]);
    // Languages & Frameworks land in the catch-all as real content
    expect(parsed.data.sections).toHaveLength(1);
    expect(parsed.data.sections[0].title).toBe("Languages & Frameworks");
    expect(parsed.data.sections[0].entries[0].heading).toBe("Rust");
    expect(parsed.data.sections[0].entries[0].bullets).toEqual(["Rocket", "Actix"]);
  });

  it("drops non-conforming email and phone rather than failing the mirror", () => {
    const markdown = `# Jane
- Email: not-an-email
- Mobile: call me maybe

## Skills

- Go - 50%
`;
    const parsed = parseExternalMarkdown(markdown);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.basics.email ?? "").toBe("");
      expect(parsed.data.basics.phone).toBeUndefined();
    }
  });

  it("keeps phones whose only fault is parenthesized formatting", () => {
    const markdown = `# Jane
- Email: jane@example.com
- Mobile: (+63) 969 643 5518

## Skills

- Go - 50%
`;
    const parsed = parseExternalMarkdown(markdown);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.basics.phone).toBe("+63 969 643 5518");
    }
  });

  it("reports malformed input with parser messages", () => {
    const parsed = parseExternalMarkdown("# Jane\n\n## Nonsense Section\n\n- hi\n");
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.errors.length).toBeGreaterThan(0);
    }
  });

  it("strips item-level active markers on technologies and drops inactive items", () => {
    const data = fixture();
    const rendered = renderExternalMarkdown(data);
    if (!rendered.ok) {
      throw new Error("render failed");
    }
    const withFlags = rendered.markdown.replace(
      "- Technologies: Rust, Rocket",
      "- Technologies: Rust [active: false], Rocket, Axum [active: true]",
    );
    const parsed = parseExternalMarkdown(withFlags);
    if (!parsed.ok) {
      throw new Error(`parse failed: ${parsed.errors.join("; ")}`);
    }
    expect(parsed.data.projects[0].keywords).toEqual(["Rocket", "Axum"]);
  });

  it("drops a work entry that carries no company rather than wedging the mirror", () => {
    // company is optional in the external grammar, so real exports can carry these; a hard-fail
    // would retry-loop every apply on content only the user can fix externally.
    const markdown = [
      "# Jane Doe",
      "",
      "- Email: jane@example.com",
      "",
      "## Work Experience",
      "",
      "### Senior Engineer (2020 - Present)",
      "",
      "- Did things",
      "",
      "### Engineer - Tech Corp (2016 - 2019)",
      "",
      "- Did other things",
      "",
    ].join("\n");
    const parsed = parseExternalMarkdown(markdown);
    if (!parsed.ok) {
      throw new Error(`parse failed: ${parsed.errors.join("; ")}`);
    }
    expect(parsed.data.experience).toHaveLength(1);
    expect(parsed.data.experience[0].company).toBe("Tech Corp");
  });

  it("fails when the H1 name is missing", () => {
    const parsed = parseExternalMarkdown("- Email: a@b.co\n\n## Skills\n\n- Go - 50%\n");
    expect(parsed.ok).toBe(false);
  });
});

describe("compatibilityReport", () => {
  it("reports unsupported arrays, missing email, unparseable dates and dropped basics", () => {
    const data = fixture();
    data.basics.email = "";
    data.basics.website = "https://me.io";
    data.basics.linkedin = "https://linkedin.com/in/jane";
    data.publications = [{ title: "P" }];
    data.experience[0].start = "sometime in 2020";
    const report = compatibilityReport(data);
    expect(report.unsupportedSections).toContain("publications");
    expect(report.missingEmail).toBe(true);
    expect(report.unparseableDates.some((d) => d.includes("Senior Software Engineer"))).toBe(true);
    expect(report.droppedBasics).toContain("website");
    expect(report.droppedBasics).toContain("linkedin");
  });

  it("reports headline, experience locations and project dates the format cannot hold", () => {
    const data = fixture();
    data.basics.headline = "Senior engineer";
    data.experience[0].location = "Remote";
    data.projects[0].start = "2023";
    const report = compatibilityReport(data);
    expect(report.droppedBasics).toContain("headline");
    expect(report.droppedBasics).toContain("experience locations");
    expect(report.droppedBasics).toContain("project dates");
  });

  it("treats a bare a@b email as missing — the consumer requires a domain dot", () => {
    const data = fixture();
    data.basics.email = "a@b";
    expect(compatibilityReport(data).missingEmail).toBe(true);
    expect(renderExternalMarkdown(data).ok).toBe(false);
  });

  it("reports a clean resume as fully compatible", () => {
    const report = compatibilityReport(fixture());
    expect(report.unsupportedSections).toEqual([]);
    expect(report.missingEmail).toBe(false);
    expect(report.unparseableDates).toEqual([]);
    expect(report.droppedBasics).toEqual([]);
  });
});
