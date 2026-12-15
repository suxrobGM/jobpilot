import {
  PILOT_EMAIL_AUTONOMY,
  PILOT_LINKEDIN_AUTONOMY,
  type PilotState,
  pilotNetworkingSchema,
  type UpdatePilotSettingsInput,
} from "@jobpilot/contracts/pilot";
import { z } from "zod/v4";

// Mirrors the config block so the section addresses its fields by their real path. Spelled out
// rather than reusing pilotNetworkingSchema, whose defaults make every key optional on input.
const networkingFormSchema = z
  .object({
    email: z.enum(PILOT_EMAIL_AUTONOMY),
    linkedIn: z.enum(PILOT_LINKEDIN_AUTONOMY),
    dailyCap: z.number().int().min(0),
    followupDays: z.number().int().min(0),
  })
  .refine((value) => value.dailyCap > 0 || (value.email === "off" && value.linkedIn === "off"), {
    message: "Allow at least one message a day, or turn both channels off.",
    path: ["dailyCap"],
  });

const resumeTailoringFormSchema = z
  .object({
    mode: z.enum(["off", "internal", "external"]),
    externalBackendUrl: z.string().refine((v) => v === "" || /^https?:\/\//.test(v), {
      message: "Must be an absolute http(s) URL",
    }),
  })
  .refine((value) => value.mode !== "external" || value.externalBackendUrl !== "", {
    message: "Required in external mode",
    path: ["externalBackendUrl"],
  });

export const settingsFormSchema = z.object({
  checkIntervalMinutes: z.number().int().min(5),
  networking: networkingFormSchema,
  resumeTailoring: resumeTailoringFormSchema,
});

export type SettingsFormValues = z.infer<typeof settingsFormSchema>;

/** Shared `defaultValues` the withForm sections type against; real values come from pilot state. */
export const SETTINGS_FORM_DEFAULTS: SettingsFormValues = {
  checkIntervalMinutes: 30,
  networking: pilotNetworkingSchema.parse({}),
  resumeTailoring: { mode: "internal", externalBackendUrl: "" },
};

export function toSettings(value: SettingsFormValues): UpdatePilotSettingsInput {
  return {
    checkIntervalMinutes: value.checkIntervalMinutes,
    networking: value.networking,
    resumeTailoring: {
      mode: value.resumeTailoring.mode,
      externalBackendUrl: value.resumeTailoring.externalBackendUrl || undefined,
    },
  };
}

export function toFormValues(state: PilotState): SettingsFormValues {
  const c = state.config;
  return {
    checkIntervalMinutes: c.checkIntervalMinutes,
    networking: { ...c.networking },
    resumeTailoring: {
      mode: c.resumeTailoring.mode,
      externalBackendUrl: c.resumeTailoring.externalBackendUrl ?? "",
    },
  };
}
