import crypto from "node:crypto";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cookieSession from "cookie-session";
import express, { type NextFunction, type Request, type Response as ExpressResponse } from "express";
import { rateLimit } from "express-rate-limit";
import { ReplitConnectors } from "@replit/connectors-sdk";
import { createServer as createViteServer } from "vite";

const app = express();
const port = Number(process.env.PORT) || 5000;
const isProduction = process.env.NODE_ENV === "production";
const rootDir = path.dirname(fileURLToPath(import.meta.url));
const connectors = new ReplitConnectors();
const sessionSecret = process.env.SESSION_SECRET;

if (!sessionSecret) {
  throw new Error("SESSION_SECRET must be configured before the owner session can start.");
}

app.set("trust proxy", 1);
app.disable("x-powered-by");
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

function validAppId(value: unknown): value is string {
  return typeof value === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function publicConnectorError(status: number, body: unknown): string {
  const text = JSON.stringify(body).toLowerCase();
  if (status === 401 || status === 403 || text.includes("app_id")) {
    return "OneSignal could not use this app ID. Check that it belongs to the connected OneSignal account.";
  }
  if (status === 429) return "OneSignal is rate-limiting requests. Wait a moment and try again.";
  if (status >= 500) return "OneSignal is temporarily unavailable. Try again shortly.";
  return "OneSignal rejected the request. Check the app ID, phone number, and SMS subscription settings.";
}

type OneSignalOptions = {
  method: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string;
};

async function callOneSignal(pathname: string, init: OneSignalOptions): Promise<{ response: globalThis.Response; body: unknown }> {
  const response = await connectors.proxy("onesignal", pathname, init);
  const body = await response.json().catch(() => null);
  return { response, body };
}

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

app.post("/api/onesignal/sms/subscribe", requireOwner, async (req, res) => {
  const { appId, externalId, phone, consent } = req.body ?? {};
  if (!validAppId(appId) || !safeString(externalId, 80) || !/^\+[1-9]\d{7,14}$/.test(phone ?? "")) {
    res.status(400).json({ error: "Enter a valid OneSignal App ID, owner ID, and phone number in E.164 format." });
    return;
  }
  if (consent !== true) {
    res.status(400).json({ error: "Confirm that this number agrees to receive security SMS alerts." });
    return;
  }

  try {
    const { response, body } = await callOneSignal(`/apps/${appId}/users`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        identity: { external_id: externalId },
        subscriptions: [{ type: "SMS", token: phone, enabled: true }],
      }),
    });
    if (!response.ok) {
      res.status(502).json({ error: publicConnectorError(response.status, body) });
      return;
    }
    res.json({ subscribed: true });
  } catch (error) {
    console.error("OneSignal SMS subscription failed:", error instanceof Error ? error.message : "unknown error");
    res.status(503).json({ error: "The OneSignal connection is unavailable. Try again later." });
  }
});

app.post("/api/onesignal/sms/send", requireOwner, smsLimiter, async (req, res) => {
  const { appId, externalId, message, confirmed } = req.body ?? {};
  const content = safeString(message, 320);
  if (!validAppId(appId) || !safeString(externalId, 80) || !content) {
    res.status(400).json({ error: "The SMS request is missing valid recipient or message details." });
    return;
  }
  if (confirmed !== true) {
    res.status(400).json({ error: "Owner approval is required before an SMS can be sent." });
    return;
  }

  try {
    const { response, body } = await callOneSignal("/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        app_id: appId,
        include_aliases: { external_id: [externalId] },
        target_channel: "sms",
        contents: { en: content },
        idempotency_key: crypto.randomUUID(),
      }),
    });
    if (!response.ok) {
      res.status(502).json({ error: publicConnectorError(response.status, body) });
      return;
    }
    const result = body as { id?: string } | null;
    if (!result?.id) {
      res.status(409).json({ error: "OneSignal accepted the request but created no message. Confirm the SMS subscription is active." });
      return;
    }
    res.json({ sent: true, messageId: result.id });
  } catch (error) {
    console.error("OneSignal SMS send failed:", error instanceof Error ? error.message : "unknown error");
    res.status(503).json({ error: "The OneSignal connection is unavailable. No SMS was sent." });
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
