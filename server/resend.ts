import QRCode from "qrcode";

const API_BASE = "https://api.resend.com";
const DEFAULT_FROM = "Gesto <onboarding@resend.dev>";

type Credentials = { apiKey?: string; from?: string };

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[c] as string);
}

/** Until a custom domain is verified in the Resend dashboard, Resend's
 * sandbox sender (onboarding@resend.dev) can only deliver to the Resend
 * account's own email -- not to real donors. Set RESEND_FROM_EMAIL to an
 * address on a verified domain once one exists; no code change needed.
 */
export function createResendClient(credentials: () => Credentials, http: typeof fetch = fetch) {
  const configured = () => Boolean(credentials().apiKey);

  async function sendGestoQrEmail(input: { to: string; donorName: string; donorId: string }): Promise<void> {
    const { apiKey, from } = credentials();
    if (!apiKey) throw new Error("Resend is not configured on the server. Add RESEND_API_KEY.");
    const qrDataUrl = await QRCode.toDataURL(input.donorId, { margin: 1, width: 240 });
    const html = `
      <div style="font-family: sans-serif; max-width: 420px; margin: 0 auto;">
        <h1 style="font-size: 20px;">You're set, ${escapeHtml(input.donorName)}.</h1>
        <p>Save this QR code. Scan it at the event kiosk, then make your gesture to confirm your gift.</p>
        <img src="${qrDataUrl}" alt="Your Gesto QR code" width="240" height="240" style="background:#fff;padding:10px;border-radius:4px;" />
        <p style="color:#888;font-size:12px;">This QR code identifies your account. Keep it private, the way you would a payment card.</p>
      </div>
    `;
    const response = await http(`${API_BASE}/emails`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: from || DEFAULT_FROM, to: input.to, subject: "Your Gesto QR code", html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.message || `Resend request failed (HTTP ${response.status}).`);
    }
  }

  /** Fires once per confirmed vision-check flag (see /api/ai/check), independent of
   * SMS mode/arming -- Twilio trial accounts cannot send this custom text at all,
   * so email is the only channel that reaches the owner for every single flag.
   * Includes the same two actions as the SMS follow-up (tel:911, remote siren),
   * as real buttons here since email supports HTML unlike SMS. */
  async function sendSecurityAlertEmail(input: { to: string; message: string; alarmUrl: string }): Promise<void> {
    const { apiKey, from } = credentials();
    if (!apiKey) throw new Error("Resend is not configured on the server. Add RESEND_API_KEY.");
    const button = (href: string, label: string, color: string) =>
      `<a href="${href}" style="display:inline-block;margin:4px 8px 4px 0;padding:10px 18px;border-radius:4px;background:${color};color:#fff;font-weight:bold;text-decoration:none;font-size:13px;">${label}</a>`;
    const html = `
      <div style="font-family: sans-serif; max-width: 480px; margin: 0 auto;">
        <h1 style="font-size: 18px;">First Guard alert</h1>
        <p>${escapeHtml(input.message)}</p>
        <p style="color:#888;font-size:11px;">Not confirmed. For testing or if you want to act before checking the app:</p>
        <div>${button("tel:911", "Call 911", "#c0392b")}${button(input.alarmUrl, "Sound alarm", "#b8860b")}</div>
      </div>
    `;
    const response = await http(`${API_BASE}/emails`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: from || "First Guard <onboarding@resend.dev>", to: input.to, subject: "First Guard: possible activity flagged", html }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.message || `Resend request failed (HTTP ${response.status}).`);
    }
  }

  return { configured, sendGestoQrEmail, sendSecurityAlertEmail };
}

export const createEnvironmentResendClient = () => createResendClient(() => ({
  apiKey: process.env.RESEND_API_KEY?.trim(),
  from: process.env.RESEND_FROM_EMAIL?.trim(),
}));
