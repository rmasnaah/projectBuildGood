import { TRIAL_TEMPLATE } from "../src/alerts/sms.js";

export type SmsSendResult = {
  status: "queued" | "failed" | "unknown";
  messageId?: string;
  error?: string;
};
export type TwilioSender = { phoneNumber: string; friendlyName: string };
type Credentials = { accountSid?: string; authToken?: string; trialFrom?: string };
const PHONE = /^\+[1-9]\d{7,14}$/;
export const validPhone = (value: unknown): value is string => typeof value === "string" && PHONE.test(value);

function publicError(status: number, code?: number) {
  if (status === 401 || status === 403 || code === 20003) return "Twilio authentication failed. Check the server's Twilio credentials and account permissions.";
  if (code === 21608) return "Twilio trial accounts can send only to verified recipients. Verify this recipient in Twilio.";
  if (code === 21610) return "The recipient opted out of SMS. Do not send until they opt back in with Twilio.";
  if (code === 21606) return "This sender is not an SMS-capable number on your Twilio account.";
  if (code === 21211 || code === 21614) return "Twilio could not use this recipient. Check the country code and SMS capability.";
  if (code === 30034) return "Twilio requires sender registration before these messages can be delivered.";
  if (status === 429) return "Twilio is rate limiting requests. Wait before trying again.";
  return `Twilio could not complete the request (HTTP ${status}${code ? `, code ${code}` : ""}). Check account balance, sender registration and messaging permissions.`;
}

/** Server-only transport. No automatic POST retries: Twilio message creation
 * does not provide the OneSignal idempotency contract used by the old adapter.
 */
export function createTwilioClient(credentials: () => Credentials, http: typeof fetch = fetch) {
  const configurationError = () => {
    const value = credentials();
    if (!value.accountSid || !value.authToken) return "Twilio credentials are missing from the server. Add TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN in Secrets.";
    if (!/^AC[0-9a-f]{32}$/i.test(value.accountSid)) return "TWILIO_ACCOUNT_SID has an invalid format. Use the Account SID: AC followed by 32 hexadecimal characters, not an API key SID.";
    return null;
  };
  const configured = () => configurationError() === null;
  const request = async (suffix: string, init?: RequestInit) => {
    const { accountSid, authToken } = credentials();
    if (!configured()) throw new Error("Add valid TWILIO_ACCOUNT_SID and TWILIO_AUTH_TOKEN server secrets before configuring SMS.");
    const response = await http(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}${suffix ? `/${suffix}` : ".json"}`, {
      ...init,
      headers: {
        ...init?.headers,
        Authorization: `Basic ${Buffer.from(`${accountSid}:${authToken}`).toString("base64")}`,
      },
      signal: AbortSignal.timeout(15_000),
      redirect: "error",
    });
    const body = await response.json().catch(() => null);
    return { response, body };
  };
  const accountType = async (): Promise<"Trial" | "Full" | "unknown"> => {
    const { response, body } = await request("");
    if (!response.ok) throw new Error(publicError(response.status, body?.code));
    return body?.type === "Trial" || body?.type === "Full" ? body.type : "unknown";
  };
  const verifyTrialAccount = async () => {
    if (await accountType() !== "Trial") throw new Error("Trial preset sending requires a Twilio Trial account. Use an owned sender in standard mode after upgrading.");
  };
  const createMessage = async (fields: Record<string, string>): Promise<SmsSendResult> => {
    try {
      const { response, body } = await request("Messages.json", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(fields).toString(),
      });
      if (!response.ok) return {
        status: response.status >= 500 ? "unknown" : "failed",
        error: publicError(response.status, body?.code),
      };
      if (typeof body?.sid !== "string" || !/^SM[0-9a-f]{32}$/i.test(body.sid)) {
        return { status: "unknown", error: "Twilio returned no message SID. Delivery is unknown; do not retry automatically." };
      }
      if (["failed", "undelivered", "canceled"].includes(body.status)) {
        return { status: "failed", messageId: body.sid, error: "Twilio reported the message failed or was not delivered." };
      }
      return { status: "queued", messageId: body.sid };
    } catch {
      return { status: "unknown", error: "Could not confirm Twilio's response. Delivery is unknown; automatic retries are disabled to prevent duplicate messages." };
    }
  };
  return {
    configured,
    configurationError,
    accountType,
    verifyTrialAccount,
    async senders(): Promise<TwilioSender[]> {
      const { response, body } = await request("IncomingPhoneNumbers.json?PageSize=1000");
      if (!response.ok) throw new Error(publicError(response.status, body?.code));
      if (!Array.isArray(body?.incoming_phone_numbers)) throw new Error("Twilio returned no usable sender list.");
      return body.incoming_phone_numbers.filter((item: { capabilities?: { sms?: boolean }; phone_number?: string }) =>
        item.capabilities?.sms === true && validPhone(item.phone_number))
        .map((item: { phone_number: string; friendly_name?: string }) => ({
          phoneNumber: item.phone_number, friendlyName: item.friendly_name || item.phone_number,
        }));
    },
    async verifySender(from: string) {
      if (!validPhone(from)) throw new Error("Enter an SMS-capable Twilio sender number in international format.");
      const { response, body } = await request(`IncomingPhoneNumbers.json?PhoneNumber=${encodeURIComponent(from)}&PageSize=1`);
      if (!response.ok) throw new Error(publicError(response.status, body?.code));
      if (!body?.incoming_phone_numbers?.some((item: { phone_number?: string; capabilities?: { sms?: boolean } }) =>
        item.phone_number === from && item.capabilities?.sms === true)) {
        throw new Error("This sender is not an SMS-capable number owned by the configured Twilio account.");
      }
    },
    async send(from: string, to: string, message: string): Promise<SmsSendResult> {
      if (!validPhone(from) || !validPhone(to) || !message.trim() || message.length > 320) {
        return { status: "failed", error: "A valid sender, recipient and message are required." };
      }
      return createMessage({ From: from, To: to, Body: message });
    },
    async sendTrial(to: string): Promise<SmsSendResult> {
      if (!/^\+1\d{10}$/.test(to)) return { status: "failed", error: "Trial SMS requires a verified US recipient in +1 international format." };
      const { trialFrom } = credentials();
      // Twilio assigns a trial account's sender per verified recipient, with no
      // documented API to discover it -- it only appears in the Console's own
      // "Try out SMS" page. Confirmed live: omitting From gets a 403 (error
      // 572003, "the 'from' number isn't assigned to this verified messaging
      // recipient"), so this must be copied in once from the Console.
      if (!validPhone(trialFrom)) return { status: "failed", error: "Add TWILIO_TRIAL_FROM_NUMBER: the sender shown on Twilio's \"Try out SMS\" Console page (there is no API to look this up)." };
      try { await verifyTrialAccount(); }
      catch (error) {
        return { status: "failed", error: error instanceof Error ? error.message : "Could not verify trial eligibility. No message request was submitted." };
      }
      // Never include a custom message beyond this fixed preset -- Twilio trial
      // accounts reject arbitrary custom body text.
      return createMessage({ From: trialFrom, To: to, Body: TRIAL_TEMPLATE });
    },
  };
}

export const createEnvironmentTwilioClient = () => createTwilioClient(() => ({
  accountSid: process.env.TWILIO_ACCOUNT_SID?.trim(),
  authToken: process.env.TWILIO_AUTH_TOKEN?.trim(),
  trialFrom: process.env.TWILIO_TRIAL_FROM_NUMBER?.trim(),
}));
