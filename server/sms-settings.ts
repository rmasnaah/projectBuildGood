import type { SmsSettings } from "../src/alerts/sms.js";
import { validPhone } from "./twilio.js";

export function parseSmsSettings(value: unknown): SmsSettings | null {
  if (!value || typeof value !== "object") return null;
  const { mode, from, phone } = value as Record<string, unknown>;
  if (!validPhone(phone)) return null;
  if (mode === "trial") {
    // This validates NANP formatting, not residence or verification. The owner
    // must attest US verification, and Twilio authoritatively enforces eligibility.
    return /^\+1\d{10}$/.test(phone) ? { mode, from: "", phone } : null;
  }
  if (mode === "standard" && validPhone(from)) return { mode, from, phone };
  return null;
}
export function hasSmsConsent(input: unknown, settings: SmsSettings) {
  const value = input as { consent?: boolean; trialAcknowledged?: boolean } | null;
  return value?.consent === true && (settings.mode !== "trial" || value.trialAcknowledged === true);
}
