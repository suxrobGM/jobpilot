import { pilotConfigSchema, updatePilotSettingsSchema } from "./config";
import { describe, expect, it } from "bun:test";

describe("updatePilotSettingsSchema", () => {
  it("keeps a one-key patch to that key, so the rest of the saved config survives", () => {
    expect(updatePilotSettingsSchema.parse({ boards: ["linkedin.com"] })).toEqual({
      boards: ["linkedin.com"],
    });
  });
});

describe("resumeTailoring config", () => {
  it("defaults to internal when absent", () => {
    expect(pilotConfigSchema.parse({}).resumeTailoring.mode).toBe("internal");
  });

  it("parses a full external object", () => {
    const config = pilotConfigSchema.parse({
      resumeTailoring: { mode: "external", externalBackendUrl: "http://localhost:8000" },
    });
    expect(config.resumeTailoring.mode).toBe("external");
    expect(config.resumeTailoring.externalBackendUrl).toBe("http://localhost:8000");
  });

  it("write schema requires mode explicitly inside the object", () => {
    expect(() => updatePilotSettingsSchema.parse({ resumeTailoring: {} })).toThrow();
    expect(
      updatePilotSettingsSchema.parse({ resumeTailoring: { mode: "off" } }).resumeTailoring,
    ).toEqual({ mode: "off" });
  });

  it("write schema rejects non-http(s) backend urls", () => {
    expect(() =>
      updatePilotSettingsSchema.parse({
        resumeTailoring: { mode: "external", externalBackendUrl: "ftp://example.com" },
      }),
    ).toThrow();
  });

  it("write schema requires externalBackendUrl when mode is external", () => {
    expect(() =>
      updatePilotSettingsSchema.parse({ resumeTailoring: { mode: "external" } }),
    ).toThrow();
    expect(
      updatePilotSettingsSchema.parse({
        resumeTailoring: { mode: "external", externalBackendUrl: "http://localhost:8000" },
      }).resumeTailoring,
    ).toEqual({ mode: "external", externalBackendUrl: "http://localhost:8000" });
    // off and internal carry no URL requirement.
    expect(
      updatePilotSettingsSchema.parse({ resumeTailoring: { mode: "internal" } }).resumeTailoring,
    ).toEqual({ mode: "internal" });
  });

  it("stored config rejects a partial nested object on read", () => {
    // A write that silently dropped mode must not be storable: the read schema has no mode default
    // once the key is present with an invalid shape.
    expect(() => pilotConfigSchema.parse({ resumeTailoring: { mode: "bogus" } })).toThrow();
  });
});
