export type SmsMode = "trial" | "standard";
export type SmsSettings = { mode: SmsMode; from: string; phone: string };
export const TRIAL_TEMPLATE = "sms_internal_alerts";
export const TRIAL_ROUTE_KEY = "__twilio_trial_internal_alerts__";
export const TRIAL_MESSAGE_PREVIEW = "Twilio preset: sms_internal_alerts. Twilio supplies the SMS wording; it will NOT contain First Guard movement details. Preview this preset in Twilio’s Try out SMS screen before arming.";

export function smsRouteKey(settings: SmsSettings) {
  return settings.mode === "trial" ? TRIAL_ROUTE_KEY : settings.from;
}
export function sameSmsSettings(a: SmsSettings, b: SmsSettings) {
  return a.mode === b.mode && a.phone === b.phone && (a.mode === "trial" || a.from === b.from);
}
