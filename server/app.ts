import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cookieSession from "cookie-session";
import express, { type NextFunction, type Request, type Response as ExpressResponse } from "express";
import { rateLimit } from "express-rate-limit";
import { createAutoAlertService, validateBurst } from "./auto-alerts.js";
import { createDonor, getDonor, listDonors, savePendingCheckout, takePendingCheckout } from "./donors.js";
import { appendCharge, getLedgerSummary } from "./gesto-ledger.js";
import { readSelectedCampaignId, writeSelectedCampaignId } from "./gesto-store.js";
import { createEnvironmentHelcimClient } from "./helcim.js";
import { createEnvironmentLaunchGoodClient } from "./launchgood.js";
import { createEnvironmentResendClient } from "./resend.js";
import { getAlarmStatus, getOrCreateAlarmToken, stopAlarm, triggerAlarm } from "./alarm.js";
import { createEnvironmentTwilioClient } from "./twilio.js";
import { checkFrames, followUpMessage, validFrames, MAX_FRAMES, MAX_FRAME_CHARS } from "./vision-check.js";
import { classifyLabels } from "./label-check.js";
import { hasSmsConsent, parseSmsSettings } from "./sms-settings.js";
import { sameSmsSettings, smsRouteKey, TRIAL_ROUTE_KEY, TRIAL_TEMPLATE, type SmsSettings } from "../src/alerts/sms.js";
import { EVALUATION_ALERT_MESSAGE } from "../src/alerts/policy.js";

export const app = express();
export const rootDir = path.dirname(fileURLToPath(import.meta.url));
export const isProduction = process.env.NODE_ENV === "production";
const sessionSecret = process.env.SESSION_SECRET;

if (!sessionSecret) {
  throw new Error("SESSION_SECRET must be configured before the owner session can start.");
}

app.set("trust proxy", 1);
app.disable("x-powered-by");
// Face-masked frames for the vision check are larger than every other request body.
app.use("/api/ai/check", express.json({ limit: `${Math.ceil((MAX_FRAMES * MAX_FRAME_CHARS) / 1024) + 16}kb` }));
app.use("/api/ai/classify", express.json({ limit: `${Math.ceil((MAX_FRAMES * MAX_FRAME_CHARS) / 1024) + 16}kb` }));
app.use(express.json({ limit: "20kb" }));

app.use((req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(self), geolocation=()");
  next();
});

app.use(
  cookieSession({
    name: "ai_guard_session",
    keys: [sessionSecret],
    httpOnly: true,
    sameSite: "strict",
    secure: isProduction,
    maxAge: 12 * 60 * 60 * 1000,
  }),
);

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});

const smsLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 3,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});

const gestoRegisterLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});

const gestoKioskLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});

const DONOR_ID_RE = /^[0-9a-f-]{36}$/i;

type SessionRequest = Request & {
  session?: {
    owner?: boolean;
    smsSetup?: SmsSettings;
    autoAlert?: SmsSettings & { provider: "twilio"; recipient: string };
  } | null;
};

function isOwner(req: Request): boolean {
  return Boolean((req as SessionRequest).session?.owner);
}

function requireOwner(req: Request, res: ExpressResponse, next: NextFunction): void {
  if (!isOwner(req)) {
    res.status(401).json({ error: "Sign in to continue." });
    return;
  }
  next();
}

function safeString(value: unknown, maxLength: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLength ? trimmed : null;
}

const twilio = createEnvironmentTwilioClient();
const launchGood = createEnvironmentLaunchGoodClient();
const helcim = createEnvironmentHelcimClient();
const resend = createEnvironmentResendClient();
let cachedSelectedCampaign: { id: string; campaign: import("./launchgood.js").LaunchGoodCampaign | null; fetchedAt: number } | null = null;
const SELECTED_CAMPAIGN_CACHE_MS = 30_000;

const PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL
  || (process.env.VERCEL_PROJECT_PRODUCTION_URL && `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`)
  || `http://localhost:${process.env.PORT || 5000}`;

/** Appended to every automatic alert SMS (standard mode only -- Twilio trial
 * accounts force a fixed preset text with no room for this). tel:911 needs no
 * server support; the alarm link lets the owner remotely sound a siren on
 * whichever device is running First Guard, from a phone that was never
 * signed into the app. */
async function alarmTriggerUrl(): Promise<string> {
  const token = await getOrCreateAlarmToken();
  return `${PUBLIC_BASE_URL}/api/alarm/trigger/${token}`;
}
async function alarmActionsText(): Promise<string> {
  return `Call 911: tel:911 Sound alarm: ${await alarmTriggerUrl()}`;
}

const automaticAlerts = createAutoAlertService(
  path.resolve(rootDir, "../.local/state/automatic-sms.json"),
  async (from, to, message) => {
    if (from === TRIAL_ROUTE_KEY) return twilio.sendTrial(to);
    const actions = await alarmActionsText();
    return twilio.send(from, to, `${message} ${actions}`);
  },
);
const verifySmsSettings = (settings: SmsSettings) => settings.mode === "trial" ?
  twilio.verifyTrialAccount() : twilio.verifySender(settings.from);
const armedStatus = (config: SmsSettings & { recipient: string }) => ({
  armed: true, mode: config.mode, recipient: config.recipient,
  sender: config.mode === "trial" ? "Twilio-provided trial sender" : `•••• ${config.from.slice(-4)}`,
  ...(config.mode === "trial" ? { template: TRIAL_TEMPLATE } : {}),
});

app.get("/api/auth/status", (req, res) => {
  res.json({
    authenticated: isOwner(req),
    configured: Boolean(process.env.APP_ACCESS_PIN),
  });
});

app.post("/api/auth/login", loginLimiter, (req, res) => {
  const configuredPin = process.env.APP_ACCESS_PIN;
  if (!configuredPin) {
    res.status(503).json({ error: "Owner access PIN is not configured in project Secrets." });
    return;
  }

  const submittedPin = safeString(req.body?.pin, 128);
  if (!submittedPin) {
    res.status(400).json({ error: "Enter the owner access PIN." });
    return;
  }

  const expected = Buffer.from(configuredPin);
  const actual = Buffer.from(submittedPin);
  const matches = expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  if (!matches) {
    res.status(401).json({ error: "That PIN did not match." });
    return;
  }

  (req as SessionRequest).session = { owner: true };
  res.json({ authenticated: true });
});

app.post("/api/auth/logout", requireOwner, (req, res) => {
  (req as SessionRequest).session = null;
  res.json({ authenticated: false });
});

app.get("/api/sms/setup", requireOwner, async (req, res) => {
  if (!twilio.configured()) { res.json({ configured: false, senders: [], configurationError: twilio.configurationError() }); return; }
  try {
    const [senders, accountType] = await Promise.all([twilio.senders(), twilio.accountType()]);
    res.json({ configured: true, senders, accountType, setup: parseSmsSettings((req as SessionRequest).session?.smsSetup) ?? undefined });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : "Could not check Twilio sender numbers." });
  }
});

app.post("/api/sms/setup", requireOwner, smsLimiter, async (req, res) => {
  const settings = parseSmsSettings(req.body);
  if (!settings || !hasSmsConsent(req.body, settings)) {
    res.status(400).json({ error: "Choose a mode and enter a consenting recipient. Trial mode also requires a US +1 recipient and confirmation that you verified it in Twilio and previewed the trial preset." }); return;
  }
  try {
    await verifySmsSettings(settings);
    const session = (req as SessionRequest).session!;
    delete session.autoAlert;
    session.smsSetup = settings;
    res.json({ saved: true, setup: session.smsSetup });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : "Could not verify the Twilio sender. No settings were saved." });
  }
});

app.get("/api/sms/auto/status", requireOwner, async (req, res) => {
  const config = (req as SessionRequest).session?.autoAlert;
  if (config?.provider !== "twilio" || !parseSmsSettings(config)) { res.json({ armed: false, nextAllowedAt: 0 }); return; }
  try {
    res.json({ ...armedStatus(config), ...await automaticAlerts.status(smsRouteKey(config), config.phone) });
  } catch {
    res.status(503).json({ error: "Cannot read the automatic SMS safety ledger. Alerts cannot send until storage is available." });
  }
});

app.post("/api/sms/auto/arm", requireOwner, smsLimiter, async (req, res) => {
  const settings = parseSmsSettings(req.body);
  const saved = parseSmsSettings((req as SessionRequest).session?.smsSetup);
  if (!settings || !saved || !hasSmsConsent(req.body, settings) || !sameSmsSettings(saved, settings)) {
    res.status(400).json({ error: "Save this mode and recipient in Settings before arming, then confirm the message preview. Trial mode requires acknowledgement of the verified US recipient and Twilio preset." }); return;
  }
  try {
    await verifySmsSettings(settings);
    const safety = await automaticAlerts.status(smsRouteKey(settings), settings.phone);
    const config = { ...settings, provider: "twilio" as const, recipient: `•••• ${settings.phone.slice(-4)}` };
    (req as SessionRequest).session!.autoAlert = config;
    res.json({ ...armedStatus(config), ...safety });
  } catch (error) {
    res.status(503).json({ error: error instanceof Error ? error.message : "Could not verify Twilio readiness or safety storage. Automatic SMS was not armed." });
  }
});

app.post("/api/sms/auto/disarm", requireOwner, (req, res) => {
  delete (req as SessionRequest).session!.autoAlert;
  res.json({ armed: false, nextAllowedAt: 0 });
});

app.post("/api/sms/auto/trigger", requireOwner, smsLimiter, async (req, res) => {
  const config = (req as SessionRequest).session?.autoAlert;
  if (config?.provider !== "twilio" || !parseSmsSettings(config)) { res.status(409).json({ error: "Automatic SMS is not armed for the current mode. Save the Twilio setup and arm it in Settings." }); return; }
  const { incidentId, burst } = req.body ?? {};
  if (typeof incidentId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(incidentId) ||
    !validateBurst(burst, Date.now())) {
    res.status(400).json({ error: "Expected a single recent movement burst." }); return;
  }
  try {
    res.json(await automaticAlerts.trigger(smsRouteKey(config), config.phone, incidentId, burst));
  } catch {
    res.status(503).json({ error: "Automatic SMS safety storage failed. Provider outcome may be unknown; do not assume delivery or retry with a new incident." });
  }
});

const visionLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 12,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
// Separate bucket from visionLimiter: an Evaluation-page label pass over a long clip
// makes many calls and must never starve the live second-opinion check's budget.
const labelLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 20,
  standardHeaders: "draft-8",
  legacyHeaders: false,
});
/** Follow-up SMS bookkeeping: one per check id, at most one every two minutes per recipient. In-memory, single instance. */
const followUpsSent = new Set<string>();
const lastFollowUpAt = new Map<string, number>();
const FOLLOW_UP_GAP_MS = 2 * 60 * 1000;
/** Movement-flag email bookkeeping: one per burst id, no cooldown -- every
 * single flagged burst should reach the owner's inbox instantly, independent
 * of the (slower, less sensitive) Gemini second check above. */
const movementEmailsSent = new Set<string>();

app.get("/api/ai/status", requireOwner, (_req, res) => {
  res.json({ configured: Boolean(process.env.GEMINI_API_KEY), model: process.env.GEMINI_MODEL || undefined });
});

app.post("/api/ai/check", requireOwner, visionLimiter, async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) { res.status(503).json({ error: "Add GEMINI_API_KEY in Secrets to turn on the second check." }); return; }
  const { checkId, frames } = req.body ?? {};
  if (typeof checkId !== "string" || !/^[0-9a-f-]{36}$/i.test(checkId) || !validFrames(frames)) {
    console.error("Second check rejected request:", {
      hasCheckId: typeof checkId === "string", frameCount: Array.isArray(frames) ? frames.length : null,
      frameLengths: Array.isArray(frames) ? frames.map((f: unknown) => typeof f === "string" ? f.length : null) : null,
    });
    res.status(400).json({ error: "Expected a check id and 1-6 face-masked JPEG frames." }); return;
  }
  const outcome = await checkFrames(frames, { apiKey, model: process.env.GEMINI_MODEL });
  if (outcome.status !== "ok") console.error("Second check failed:", outcome.status, outcome.error, `elapsedMs=${outcome.elapsedMs}`);
  let followUp: { status: string; error?: string } | null = null;
  const config = (req as SessionRequest).session?.autoAlert;
  const message = outcome.status === "ok" ? followUpMessage(outcome.result) : null;
  if (message && config?.provider === "twilio" && parseSmsSettings(config) && !followUpsSent.has(checkId)) {
    if (config.mode !== "standard") followUp = { status: "skipped", error: "Trial mode can only send the Twilio preset, so no follow-up text was sent." };
    else if (Date.now() - (lastFollowUpAt.get(config.phone) ?? 0) < FOLLOW_UP_GAP_MS) followUp = { status: "suppressed", error: "A follow-up was sent less than two minutes ago." };
    else {
      followUpsSent.add(checkId);
      lastFollowUpAt.set(config.phone, Date.now());
      try {
        const result = await twilio.send(config.from, config.phone, message);
        followUp = { status: result.status, ...(result.error ? { error: result.error } : {}) };
      } catch {
        followUp = { status: "unknown", error: "Could not confirm the follow-up SMS. Not retried." };
      }
    }
  }
  res.json({ ...outcome, followUp });
});

// Fires once the vision second check above confirms a signal on a burst
// (kicking, weapon, tool, etc) -- tried firing unconditionally on every raw
// burst instead, but nearly all of those were ordinary motion the second
// check itself said "nothing seen" on. Independent of SMS mode/arming, so
// it's the one channel that doesn't need standard-mode Twilio to reach the
// owner for a confirmed flag.
app.post("/api/alerts/movement-email", requireOwner, smsLimiter, async (req, res) => {
  const alertEmail = process.env.ALERT_EMAIL?.trim();
  if (!alertEmail || !resend.configured()) { res.status(503).json({ status: "skipped", error: "Add ALERT_EMAIL and RESEND_API_KEY in Secrets to turn on instant movement emails." }); return; }
  const burstId = safeString(req.body?.burstId, 64);
  const title = safeString(req.body?.title, 120);
  const detail = safeString(req.body?.detail, 600);
  if (!burstId || !/^[0-9a-f-]{36}$/i.test(burstId) || !title || !detail) {
    res.status(400).json({ status: "failed", error: "Expected a burst id, title, and detail." }); return;
  }
  if (movementEmailsSent.has(burstId)) { res.json({ status: "skipped", error: "Already sent for this burst." }); return; }
  movementEmailsSent.add(burstId);
  try {
    await resend.sendSecurityAlertEmail({ to: alertEmail, message: `${title}. ${detail}`, alarmUrl: await alarmTriggerUrl() });
    res.json({ status: "sent" });
  } catch (error) {
    res.status(502).json({ status: "failed", error: error instanceof Error ? error.message : "Email delivery failed." });
  }
});

app.post("/api/ai/classify", requireOwner, labelLimiter, async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) { res.status(503).json({ error: "Add GEMINI_API_KEY in Secrets to turn on the AI label pass." }); return; }
  const { checkId, frames, labelSet } = req.body ?? {};
  if (typeof checkId !== "string" || !/^[0-9a-f-]{36}$/i.test(checkId) || !validFrames(frames) ||
    (labelSet !== "activity" && labelSet !== "intrusion")) {
    res.status(400).json({ error: "Expected a check id, 1-6 JPEG frames, and a label set." }); return;
  }
  res.json(await classifyLabels(frames, { apiKey, model: process.env.GEMINI_MODEL, labelSet }));
});

app.post("/api/sms/send", requireOwner, smsLimiter, async (req, res) => {
  const { message, confirmed, trialAcknowledged } = req.body ?? {};
  const setup = parseSmsSettings((req as SessionRequest).session?.smsSetup);
  const expectedSetup = parseSmsSettings(req.body);
  const content = safeString(message, 320);
  if (!setup || (setup.mode === "standard" && !content)) {
    res.status(400).json({ error: "Save a Twilio mode and recipient in Settings before sending a message." });
    return;
  }
  if (!expectedSetup || !sameSmsSettings(setup, expectedSetup)) {
    res.status(409).json({ error: "The saved SMS mode, recipient or sender changed. Refresh Settings and review the message again." }); return;
  }
  if (confirmed !== true || (setup.mode === "trial" && trialAcknowledged !== true)) {
    res.status(400).json({ error: "Owner approval is required before an SMS can be sent." });
    return;
  }

  try {
    await verifySmsSettings(setup);
    const result = setup.mode === "trial" ? await twilio.sendTrial(setup.phone) : await twilio.send(setup.from, setup.phone, content!);
    if (result.status !== "queued") {
      res.status(502).json({ error: result.error || "Twilio did not confirm queue acceptance." }); return;
    }
    res.json({ queued: true, messageId: result.messageId });
  } catch {
    res.status(503).json({ error: "Could not confirm the Twilio SMS request. Do not assume delivery or retry automatically." });
  }
});

// Fires whenever the Evaluation page's recorded-footage analysis flags
// possible activity -- same armed config, consent, and five-minute cooldown
// as a live automatic alert, just without a live burst to validate.
app.post("/api/sms/evaluation-alert", requireOwner, smsLimiter, async (req, res) => {
  const config = (req as SessionRequest).session?.autoAlert;
  if (config?.provider !== "twilio" || !parseSmsSettings(config)) {
    res.status(400).json({ error: "Arm automatic SMS alerts in Settings before the Evaluation page can send this." }); return;
  }
  try {
    const incidentId = crypto.randomUUID();
    const actions = await alarmActionsText();
    const receipt = config.mode === "trial"
      ? await automaticAlerts.sendAdHoc(TRIAL_ROUTE_KEY, config.phone, incidentId, EVALUATION_ALERT_MESSAGE)
      : await automaticAlerts.sendAdHoc(config.from, config.phone, incidentId, `${EVALUATION_ALERT_MESSAGE} ${actions}`);
    res.json(receipt);
  } catch (error) {
    res.status(503).json({ error: error instanceof Error ? error.message : "Could not send the evaluation alert." });
  }
});

app.get("/api/alarm/status", requireOwner, async (_req, res) => {
  res.json(await getAlarmStatus());
});

app.post("/api/alarm/stop", requireOwner, async (_req, res) => {
  await stopAlarm();
  res.json({ active: false });
});

// Public (no owner session): tapped from the alert SMS on the owner's own
// phone, which is never signed into the app. The long-lived token (see
// server/alarm.ts) is the only gate, so this returns a plain HTML page, not JSON.
app.get("/api/alarm/trigger/:token", async (req, res) => {
  const token = safeString(req.params.token, 128);
  const ok = token ? await triggerAlarm(token) : false;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.status(ok ? 200 : 404).send(
    `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>` +
    `<body style="font-family:sans-serif;background:#06110d;color:#d6ecdb;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:24px;text-align:center;">` +
    `<div><h1>${ok ? "Alarm triggered." : "Link not recognized."}</h1>` +
    `<p>${ok ? "It will sound on whichever device is running First Guard." : "This alarm link is no longer valid."}</p></div>` +
    `</body></html>`,
  );
});

app.get("/api/launchgood/status", requireOwner, (_req, res) => {
  res.json({ configured: launchGood.configured() });
});

app.get("/api/launchgood/campaigns", requireOwner, async (req, res) => {
  if (!launchGood.configured()) {
    res.status(503).json({ error: "Add LAUNCHGOOD_CLIENT_ID and LAUNCHGOOD_CLIENT_SECRET in Secrets to list campaigns." });
    return;
  }
  const q = safeString(req.query?.q, 120);
  try {
    res.json({ campaigns: q ? await launchGood.searchCampaigns(q) : await launchGood.listOwnCampaigns() });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : "Could not reach LaunchGood." });
  }
});

app.get("/api/launchgood/selected", requireOwner, async (_req, res) => {
  const campaignId = await readSelectedCampaignId();
  if (!campaignId) { res.json({ campaignId: null, campaign: null }); return; }
  try {
    res.json({ campaignId, campaign: await launchGood.resolveCampaign(campaignId) });
  } catch {
    res.json({ campaignId, campaign: null });
  }
});

app.post("/api/launchgood/selected", requireOwner, async (req, res) => {
  const campaignId = safeString(req.body?.campaignId, 64);
  if (!campaignId) { res.status(400).json({ error: "Select a campaign." }); return; }
  if (!launchGood.configured()) {
    res.status(503).json({ error: "Add LAUNCHGOOD_CLIENT_ID and LAUNCHGOOD_CLIENT_SECRET in Secrets first." });
    return;
  }
  try {
    const campaign = await launchGood.resolveCampaign(campaignId);
    if (!campaign) { res.status(404).json({ error: "LaunchGood did not return that campaign." }); return; }
    if (campaign.currency !== "USD" || !campaign.zakatVerified || campaign.status !== "active") {
      res.status(400).json({ error: "Gesto can only use an active, zakat-verified, USD campaign." });
      return;
    }
    await writeSelectedCampaignId(campaignId);
    cachedSelectedCampaign = { id: campaignId, campaign, fetchedAt: Date.now() };
    res.json({ campaignId, campaign });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : "Could not reach LaunchGood." });
  }
});

// Public (no owner session): the kiosk runs unattended at the event and reads
// the selected campaign's public title/progress for on-screen context only.
app.get("/api/gesto/campaign", async (_req, res) => {
  const campaignId = await readSelectedCampaignId();
  if (!campaignId) { res.json({ campaign: null }); return; }
  if (cachedSelectedCampaign?.id === campaignId && Date.now() - cachedSelectedCampaign.fetchedAt < SELECTED_CAMPAIGN_CACHE_MS) {
    res.json({ campaign: cachedSelectedCampaign.campaign });
    return;
  }
  try {
    const campaign = await launchGood.resolveCampaign(campaignId);
    cachedSelectedCampaign = { id: campaignId, campaign, fetchedAt: Date.now() };
    res.json({ campaign });
  } catch {
    // Serve the last known snapshot rather than breaking the kiosk screen over a transient LaunchGood error.
    res.json({ campaign: cachedSelectedCampaign?.id === campaignId ? cachedSelectedCampaign.campaign : null });
  }
});

function validGestureTemplate(value: unknown): value is number[] {
  return Array.isArray(value) && value.length >= 10 && value.length <= 200 &&
    value.every((n) => typeof n === "number" && Number.isFinite(n));
}

app.post("/api/gesto/register/start", gestoRegisterLimiter, async (_req, res) => {
  if (!helcim.configured()) { res.status(503).json({ error: "Add HELCIM_API_TOKEN in Secrets to turn on donor registration." }); return; }
  try {
    const session = await helcim.initializeCardVerification();
    await savePendingCheckout(session.checkoutToken, session.secretToken);
    res.json({ checkoutToken: session.checkoutToken });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : "Could not start card verification with Helcim." });
  }
});

function validGiftAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 && value <= 500;
}

app.post("/api/gesto/register/complete", gestoRegisterLimiter, async (req, res) => {
  const { checkoutToken, dataJson, hash, name, email, phone, street1, postalCode, gestureTemplate, giftAmount } = req.body ?? {};
  const fields = {
    name: safeString(name, 120), email: safeString(email, 254), phone: safeString(phone, 30),
    street1: safeString(street1, 120), postalCode: safeString(postalCode, 20),
  };
  // Default to $1 when omitted; otherwise the donor's chosen amount must be a sane dollar figure.
  const resolvedGiftAmount = giftAmount === undefined || giftAmount === null ? 1 : giftAmount;
  if (typeof checkoutToken !== "string" || typeof dataJson !== "string" || typeof hash !== "string" ||
    !fields.name || !fields.email || !fields.phone || !fields.street1 || !fields.postalCode ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(fields.email) || !validGestureTemplate(gestureTemplate) ||
    !validGiftAmount(resolvedGiftAmount)) {
    res.status(400).json({ error: "Enter a name, email, phone, street address, postal code, a gift amount between $1 and $500, and register a gesture before saving." });
    return;
  }
  const pending = await takePendingCheckout(checkoutToken);
  if (!pending) { res.status(410).json({ error: "This card verification session expired or was already used. Start again." }); return; }
  try {
    const card = helcim.validateCardVerification(dataJson, hash, pending.secretToken);
    const donor = await createDonor({
      name: fields.name, email: fields.email, phone: fields.phone,
      street1: fields.street1, postalCode: fields.postalCode,
      cardToken: card.cardToken, cardF6L4: card.cardF6L4, gestureTemplate,
      giftAmount: resolvedGiftAmount,
    });
    let emailSent = false;
    let emailError: string | undefined;
    if (resend.configured()) {
      // A failed email never blocks registration, since the QR is already
      // returned to the browser (and saved there) either way -- but the
      // outcome is still reported, rather than swallowed, so a delivery
      // failure (e.g. Resend's sandbox sender rejecting a non-owner
      // recipient) is visible instead of silently invisible.
      try {
        await resend.sendGestoQrEmail({ to: donor.email, donorName: donor.name, donorId: donor.id });
        emailSent = true;
      } catch (error) {
        emailError = error instanceof Error ? error.message : "Email delivery failed.";
        console.error("Gesto QR email failed:", emailError);
      }
    }
    res.json({ donorId: donor.id, emailSent, emailError });
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : "Could not verify the card response." });
  }
});

// Owner-only: lets the organizer look up a donor again (e.g. to resend their
// QR) without depending on that donor's own browser or a working email send.
// Never returns cardToken or the raw gestureTemplate.
app.get("/api/gesto/donors", requireOwner, async (_req, res) => {
  try {
    const donors = await listDonors();
    res.json({
      donors: donors.map((d) => ({
        id: d.id, name: d.name, email: d.email, phone: d.phone,
        cardF6L4: d.cardF6L4, giftAmount: d.giftAmount ?? 1, createdAt: d.createdAt,
      })),
    });
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : "Could not list donors." });
  }
});

app.post("/api/gesto/donors/:id/resend-email", requireOwner, async (req, res) => {
  const id = safeString(req.params.id, 64);
  if (!id || !DONOR_ID_RE.test(id)) { res.status(400).json({ error: "Invalid donor id." }); return; }
  const donor = await getDonor(id);
  if (!donor) { res.status(404).json({ error: "Donor not found." }); return; }
  if (!resend.configured()) { res.status(503).json({ error: "Add RESEND_API_KEY in Secrets to send email." }); return; }
  try {
    await resend.sendGestoQrEmail({ to: donor.email, donorName: donor.name, donorId: donor.id });
    res.json({ emailSent: true });
  } catch (error) {
    res.json({ emailSent: false, emailError: error instanceof Error ? error.message : "Email delivery failed." });
  }
});

// Public (no owner session): the kiosk identifies a donor by the id encoded
// in their personal QR code, and only ever returns their name and gesture
// template -- never card, address, or contact details.
app.get("/api/gesto/kiosk/donor/:id", gestoKioskLimiter, async (req, res) => {
  const id = safeString(req.params.id, 64);
  if (!id || !DONOR_ID_RE.test(id)) { res.status(400).json({ error: "Invalid donor id." }); return; }
  const donor = await getDonor(id);
  if (!donor) { res.status(404).json({ error: "QR code not recognized." }); return; }
  res.json({ name: donor.name, gestureTemplate: donor.gestureTemplate });
});

app.post("/api/gesto/kiosk/charge", gestoKioskLimiter, async (req, res) => {
  const donorId = safeString(req.body?.donorId, 64);
  if (!donorId || !DONOR_ID_RE.test(donorId)) { res.status(400).json({ error: "Invalid donor id." }); return; }
  const donor = await getDonor(donorId);
  if (!donor) { res.status(404).json({ error: "QR code not recognized." }); return; }

  const campaignId = await readSelectedCampaignId();
  if (!campaignId) { res.status(503).json({ error: "No campaign is set up for this event." }); return; }
  let campaign;
  try {
    campaign = await launchGood.resolveCampaign(campaignId);
  } catch {
    res.status(502).json({ error: "Could not confirm the event campaign with LaunchGood." });
    return;
  }
  if (!campaign || campaign.currency !== "USD" || !campaign.zakatVerified || campaign.status !== "active") {
    res.status(503).json({ error: "The selected campaign is no longer eligible. Ask the organizer to pick another." });
    return;
  }

  // Older donor records predate the per-donor amount field; default to $1.
  const giftAmount = donor.giftAmount ?? 1;
  const result = await helcim.chargeSavedCard({
    cardToken: donor.cardToken,
    amount: giftAmount,
    name: donor.name,
    street1: donor.street1,
    postalCode: donor.postalCode,
    ipAddress: req.ip || "0.0.0.0",
    idempotencyKey: crypto.randomUUID(),
  });

  if (result.status !== "approved") {
    res.status(402).json({ status: result.status, error: "error" in result ? result.error : undefined, name: donor.name });
    return;
  }

  await appendCharge({
    transactionId: result.transactionId,
    donorId,
    donorName: donor.name,
    campaignId,
    amountCents: Math.round(giftAmount * 100),
    chargedAt: new Date().toISOString(),
  });
  res.json({ status: "approved", name: donor.name });
});

app.get("/api/gesto/ledger/summary", async (_req, res) => {
  res.json(await getLedgerSummary());
});

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "API route not found." });
});
