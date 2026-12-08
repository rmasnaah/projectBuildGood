import crypto from "node:crypto";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cookieSession from "cookie-session";
import express, { type NextFunction, type Request, type Response as ExpressResponse } from "express";
import { rateLimit } from "express-rate-limit";
import { createServer as createViteServer } from "vite";
import { createAutoAlertService, validatePair } from "./auto-alerts";
import { createEnvironmentTwilioClient } from "./twilio";
import { checkFrames, followUpMessage, validFrames, MAX_FRAMES, MAX_FRAME_CHARS } from "./vision-check";
import { hasSmsConsent, parseSmsSettings } from "./sms-settings";
import { sameSmsSettings, smsRouteKey, TRIAL_ROUTE_KEY, TRIAL_TEMPLATE, type SmsSettings } from "../src/alerts/sms";

const app = express();
const port = Number(process.env.PORT) || 5000;
const isProduction = process.env.NODE_ENV === "production";
const rootDir = path.dirname(fileURLToPath(import.meta.url));
const sessionSecret = process.env.SESSION_SECRET;

if (!sessionSecret) {
  throw new Error("SESSION_SECRET must be configured before the owner session can start.");
}

app.set("trust proxy", 1);
app.disable("x-powered-by");
// Face-masked frames for the vision check are larger than every other request body.
app.use("/api/ai/check", express.json({ limit: `${Math.ceil((MAX_FRAMES * MAX_FRAME_CHARS) / 1024) + 16}kb` }));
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
const automaticAlerts = createAutoAlertService(
  path.resolve(rootDir, "../.local/state/automatic-sms.json"),
  (from, to, message) => from === TRIAL_ROUTE_KEY ? twilio.sendTrial(to) : twilio.send(from, to, message),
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
  const { incidentId, bursts } = req.body ?? {};
  if (typeof incidentId !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(incidentId) ||
    !validatePair(bursts, Date.now())) {
    res.status(400).json({ error: "Expected two distinct recent movement bursts, separated by at least one second and no more than 30 seconds." }); return;
  }
  try {
    res.json(await automaticAlerts.trigger(smsRouteKey(config), config.phone, incidentId, bursts));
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
/** Follow-up SMS bookkeeping: one per check id, at most one every two minutes per recipient. In-memory, single instance. */
const followUpsSent = new Set<string>();
const lastFollowUpAt = new Map<string, number>();
const FOLLOW_UP_GAP_MS = 2 * 60 * 1000;

app.get("/api/ai/status", requireOwner, (_req, res) => {
  res.json({ configured: Boolean(process.env.GEMINI_API_KEY), model: process.env.GEMINI_MODEL || undefined });
});

app.post("/api/ai/check", requireOwner, visionLimiter, async (req, res) => {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) { res.status(503).json({ error: "Add GEMINI_API_KEY in Secrets to turn on the second check." }); return; }
  const { checkId, frames } = req.body ?? {};
  if (typeof checkId !== "string" || !/^[0-9a-f-]{36}$/i.test(checkId) || !validFrames(frames)) {
    res.status(400).json({ error: "Expected a check id and 1-6 face-masked JPEG frames." }); return;
  }
  const outcome = await checkFrames(frames, { apiKey, model: process.env.GEMINI_MODEL });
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

app.use("/api", (_req, res) => {
  res.status(404).json({ error: "API route not found." });
});

async function start(): Promise<void> {
  const httpServer = createServer(app);
  if (isProduction) {
    app.use(express.static(path.resolve(rootDir, "../dist")));
    app.get(/.*/, (_req, res) => res.sendFile(path.resolve(rootDir, "../dist/index.html")));
  } else {
    const vite = await createViteServer({
      configFile: path.resolve(rootDir, "../vite.config.ts"),
      // Share the application listener instead of opening Vite's separate
      // WebSocket port, which can be mistaken for the public web service.
      server: {
        middlewareMode: true,
        ws: { server: httpServer },
      },
      appType: "spa",
    });
    app.use(vite.middlewares);
  }

  httpServer.listen(port, "0.0.0.0", () => {
    console.log(`AI Guard listening on port ${port}`);
  });
}

start().catch((error) => {
  console.error("Failed to start AI Guard:", error);
  process.exit(1);
});
