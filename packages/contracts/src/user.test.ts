import { userUpdateSchema } from "./user";
import { describe, expect, it } from "bun:test";

const body = (over: Record<string, unknown> = {}) => ({
  firstName: "Ava",
  lastName: "Ng",
  contactEmail: "ava@example.com",
  usAuthorized: true,
  requiresSponsorship: false,
  willingToRelocate: true,
  preferredLocations: [],
  references: [],
  salaryPreferences: [],
  ...over,
});

describe("agentNotes", () => {
  // Optional by design: the onboarding wizard full-replaces from USER_DEFAULT_VALUES
  // without loading the profile, so a required field or a "" default would wipe stored notes.
  it("is optional with no default", () => {
    const result = userUpdateSchema.parse(body());
    expect("agentNotes" in result).toBe(false);
    expect(result.agentNotes).toBeUndefined();
  });

  it("trims the value", () => {
    expect(userUpdateSchema.parse(body({ agentNotes: "  3 YOE  " })).agentNotes).toBe("3 YOE");
  });

  it("caps at 2000 characters on the trimmed value", () => {
    expect(userUpdateSchema.safeParse(body({ agentNotes: "x".repeat(2000) })).success).toBe(true);
    expect(userUpdateSchema.safeParse(body({ agentNotes: "x".repeat(2001) })).success).toBe(false);
    expect(userUpdateSchema.safeParse(body({ agentNotes: `  ${"x".repeat(1999)} ` })).success).toBe(
      true,
    );
  });
});

describe("browserExtensionToken", () => {
  // Optional like agentNotes: an absent key must leave the stored token alone.
  it("is optional with no default", () => {
    const result = userUpdateSchema.parse(body());
    expect("browserExtensionToken" in result).toBe(false);
    expect(result.browserExtensionToken).toBeUndefined();
  });

  it("trims the value and keeps an empty string", () => {
    expect(
      userUpdateSchema.parse(body({ browserExtensionToken: "  tok-123  " })).browserExtensionToken,
    ).toBe("tok-123");
    expect(userUpdateSchema.parse(body({ browserExtensionToken: "  " })).browserExtensionToken).toBe(
      "",
    );
  });

  it("caps at 512 characters on the trimmed value", () => {
    expect(
      userUpdateSchema.safeParse(body({ browserExtensionToken: "x".repeat(512) })).success,
    ).toBe(true);
    expect(
      userUpdateSchema.safeParse(body({ browserExtensionToken: "x".repeat(513) })).success,
    ).toBe(false);
  });
});
