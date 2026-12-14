import { createHash, timingSafeEqual } from "node:crypto";

const API_BASE = "https://api.helcim.com/v2";

/** Helcim's error responses are inconsistent across endpoints: sometimes
 * `errors` is an array of strings, sometimes an object mapping field name to
 * message. Handle both rather than assuming one shape. */
function formatHelcimErrors(body: unknown): string | null {
  const errors = (body as { errors?: unknown } | null)?.errors;
  if (Array.isArray(errors)) return errors.join(" ");
  if (errors && typeof errors === "object") return Object.values(errors).join(" ");
  return null;
}

export type HelcimCheckoutSession = { checkoutToken: string; secretToken: string };
export type HelcimCardResult = { cardToken: string; cardF6L4?: string; transactionId: string };
export type HelcimChargeResult =
  | { status: "approved"; transactionId: string }
  | { status: "declined" | "error"; error: string };

type Credentials = { apiToken?: string };

/** Card data never touches this server: HelcimPay.js runs Helcim's own hosted
 * iframe in the browser, and this client only ever handles the resulting
 * cardToken, never a raw card number. See server/app.ts for how the
 * initialize -> browser iframe -> validate round trip is wired together.
 */
export function createHelcimClient(credentials: () => Credentials, http: typeof fetch = fetch) {
  const configured = () => Boolean(credentials().apiToken);

  const request = async (path: string, init: RequestInit & { idempotencyKey?: string } = {}) => {
    const { apiToken } = credentials();
    if (!apiToken) throw new Error("Helcim is not configured on the server. Add HELCIM_API_TOKEN.");
    const { idempotencyKey, ...rest } = init;
    const response = await http(`${API_BASE}${path}`, {
      ...rest,
      headers: {
        accept: "application/json",
        "content-type": "application/json",
        "api-token": apiToken,
        ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}),
        ...rest.headers,
      },
      signal: AbortSignal.timeout(15_000),
    });
    const body = await response.json().catch(() => null);
    return { response, body };
  };

  return {
    configured,

    /** Starts a HelcimPay.js "verify" session: tokenizes and verifies a card
     * with no lasting charge. Returns a checkoutToken for the browser iframe
     * and a secretToken that must stay server-side for validating the result. */
    async initializeCardVerification(): Promise<HelcimCheckoutSession> {
      const { response, body } = await request("/helcim-pay/initialize", {
        method: "POST",
        body: JSON.stringify({ paymentType: "verify", amount: 0, currency: "USD" }),
      });
      if (!response.ok || typeof body?.checkoutToken !== "string" || typeof body?.secretToken !== "string") {
        throw new Error(formatHelcimErrors(body) || `Helcim could not start card verification (HTTP ${response.status}).`);
      }
      return { checkoutToken: body.checkoutToken, secretToken: body.secretToken };
    },

    /** Validates the window.postMessage payload HelcimPay.js sends the browser
     * after card entry, per Helcim's documented hash scheme (sha256 of the
     * re-encoded JSON data plus the session's secretToken). Throws if the hash
     * doesn't match, since that means the response was not genuinely from Helcim. */
    validateCardVerification(dataJson: string, hash: string, secretToken: string): HelcimCardResult {
      const cleaned = JSON.stringify(JSON.parse(dataJson));
      const expected = createHash("sha256").update(cleaned + secretToken).digest("hex");
      const expectedBuf = Buffer.from(expected);
      const actualBuf = Buffer.from(hash);
      if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
        throw new Error("Helcim card verification response failed validation.");
      }
      const data = JSON.parse(cleaned);
      if (typeof data?.cardToken !== "string" || typeof data?.transactionId === "undefined") {
        throw new Error("Helcim did not return a usable card token.");
      }
      return { cardToken: data.cardToken, cardF6L4: typeof data.cardF6L4 === "string" ? data.cardF6L4 : undefined, transactionId: String(data.transactionId) };
    },

    /** Charges a previously saved card token. `street1`/`postalCode` are the
     * minimum billingAddress fields Helcim's purchase endpoint requires. */
    async chargeSavedCard(input: { cardToken: string; amount: number; name: string; street1: string; postalCode: string; ipAddress: string; idempotencyKey: string }): Promise<HelcimChargeResult> {
      const { response, body } = await request("/payment/purchase", {
        method: "POST",
        idempotencyKey: input.idempotencyKey,
        body: JSON.stringify({
          ipAddress: input.ipAddress,
          currency: "USD",
          amount: input.amount,
          billingAddress: { name: input.name, street1: input.street1, postalCode: input.postalCode },
          cardData: { cardToken: input.cardToken },
        }),
      });
      if (!response.ok) return { status: "error", error: formatHelcimErrors(body) || `Helcim charge request failed (HTTP ${response.status}).` };
      if (body?.status === "APPROVED" && typeof body?.transactionId !== "undefined") return { status: "approved", transactionId: String(body.transactionId) };
      return { status: "declined", error: body?.warning || "Helcim declined the charge." };
    },
  };
}

export const createEnvironmentHelcimClient = () => createHelcimClient(() => ({
  apiToken: process.env.HELCIM_API_TOKEN?.trim(),
}));
