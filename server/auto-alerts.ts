import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  AUTO_ALERT_MESSAGE, SMS_REPEAT_MS,
  type AutoReceipt, type Burst,
} from "../src/alerts/policy.js";
import { MOVEMENT_THRESHOLD } from "../src/evaluation/movement.js";
import type { SmsSendResult } from "./twilio.js";
import { TRIAL_ROUTE_KEY } from "../src/alerts/sms.js";

type Entry = { nextAllowedAt: number; receipts: AutoReceipt[] };
type Ledger = Record<string, Entry>;
type Sender = (from: string, to: string, message: string, incidentId: string) => Promise<SmsSendResult>;

export function validateBurst(value: unknown, now: number): value is Burst {
  if (!value || typeof value !== "object") return false;
  const burst = value as Record<string, unknown>;
  return typeof burst.id === "string" && /^[0-9a-f-]{36}$/i.test(burst.id) &&
    typeof burst.occurredAt === "number" && Number.isFinite(burst.occurredAt) &&
    typeof burst.speed === "number" && Number.isFinite(burst.speed) && burst.speed > MOVEMENT_THRESHOLD &&
    burst.occurredAt <= now + 2_000 && burst.occurredAt >= now - 60_000;
}

/** A small durable development ledger: reserve before sending, serialize writes,
 * and keep incident IDs even when the provider response is ambiguous.
 * It is not shared across multiple server instances.
 */
export function createAutoAlertService(file: string, send: Sender, now = Date.now) {
  let chain = Promise.resolve();
  const locked = <T,>(work: () => Promise<T>): Promise<T> => {
    const result = chain.then(work, work);
    chain = result.then(() => undefined, () => undefined);
    return result;
  };
  const load = async (): Promise<Ledger> => {
    try {
      const data = JSON.parse(await readFile(file, "utf8"));
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("Invalid SMS ledger.");
      for (const entry of Object.values(data) as Entry[]) {
        if (!entry || !Number.isFinite(entry.nextAllowedAt) || !Array.isArray(entry.receipts) ||
          !entry.receipts.every((receipt) => receipt && typeof receipt.incidentId === "string" && Array.isArray(receipt.burstIds))) {
          throw new Error("Invalid SMS ledger entry.");
        }
      }
      return data;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw error;
    }
  };
  const save = async (ledger: Ledger) => {
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(`${file}.tmp`, JSON.stringify(ledger), { mode: 0o600 });
    await rename(`${file}.tmp`, file);
  };
  const keyFor = (_from: string, to: string) =>
    createHash("sha256").update(`twilio:${to}`).digest("hex");
  return {
    async status(from: string, to: string) {
      return locked(async () => {
        const entry = (await load())[keyFor(from, to)];
        return { nextAllowedAt: entry?.nextAllowedAt ?? 0, latest: entry?.receipts.at(-1) };
      });
    },
    async trigger(from: string, to: string, incidentId: string, burst: Burst): Promise<AutoReceipt> {
      const key = keyFor(from, to);
      const reservation = await locked(async () => {
        const ledger = await load();
        const entry = ledger[key] ?? { nextAllowedAt: 0, receipts: [] };
        const duplicate = entry.receipts.find((receipt) => receipt.incidentId === incidentId);
        if (duplicate) return { receipt: duplicate, send: false };
        const overlapping = entry.receipts.find((receipt) => receipt.burstIds.includes(burst.id));
        const recordedAt = now();
        if (overlapping || entry.nextAllowedAt > recordedAt) return {
          send: false,
          receipt: {
            status: "suppressed", burstIds: [burst.id], burstTimes: [burst.occurredAt], incidentId,
            nextAllowedAt: entry.nextAllowedAt, recordedAt,
            mode: from === TRIAL_ROUTE_KEY ? "trial" : "standard",
            error: "Repeat SMS limited to one attempt every five minutes.",
          } satisfies AutoReceipt,
        };
        // A crash or timeout after this write remains unknown, not retried with a new key.
        const receipt: AutoReceipt = {
          status: "unknown", burstIds: [burst.id], burstTimes: [burst.occurredAt], incidentId,
          nextAllowedAt: recordedAt + SMS_REPEAT_MS, recordedAt,
          mode: from === TRIAL_ROUTE_KEY ? "trial" : "standard",
          error: "The provider outcome is not yet known. Do not assume delivery.",
        };
        entry.nextAllowedAt = receipt.nextAllowedAt;
        entry.receipts = [...entry.receipts.slice(-99), receipt];
        ledger[key] = entry;
        await save(ledger);
        return { receipt, send: true };
      });
      if (!reservation.send) return reservation.receipt;
      const receipt = reservation.receipt;
      try {
        const result = await send(from, to, AUTO_ALERT_MESSAGE, incidentId);
        receipt.status = result.status;
        if (result.messageId) receipt.messageId = result.messageId;
        if (result.error) receipt.error = result.error;
        else delete receipt.error;
      } catch {
        receipt.status = "unknown";
        receipt.error = "Connection to the SMS provider failed. Delivery is unknown; automatic retries are disabled to prevent duplicates.";
      }
      await locked(async () => {
        const ledger = await load();
        const entry = ledger[key];
        if (!entry) throw new Error("SMS ledger entry disappeared.");
        entry.receipts = entry.receipts.map((item) => item.incidentId === incidentId ? receipt : item);
        await save(ledger);
      });
      return receipt;
    },
    /** For alerts with no live burst to validate or dedupe against (the
     * Evaluation page's recorded-footage flags). Same per-recipient cooldown
     * and incidentId idempotency as trigger(), without the burst machinery. */
    async sendAdHoc(from: string, to: string, incidentId: string, message: string): Promise<AutoReceipt> {
      const key = keyFor(from, to);
      const reservation = await locked(async () => {
        const ledger = await load();
        const entry = ledger[key] ?? { nextAllowedAt: 0, receipts: [] };
        const duplicate = entry.receipts.find((receipt) => receipt.incidentId === incidentId);
        if (duplicate) return { receipt: duplicate, send: false };
        const recordedAt = now();
        if (entry.nextAllowedAt > recordedAt) return {
          send: false,
          receipt: {
            status: "suppressed", burstIds: [], incidentId,
            nextAllowedAt: entry.nextAllowedAt, recordedAt,
            mode: from === TRIAL_ROUTE_KEY ? "trial" : "standard",
            error: "Repeat SMS limited to one attempt every five minutes.",
          } satisfies AutoReceipt,
        };
        const receipt: AutoReceipt = {
          status: "unknown", burstIds: [], incidentId,
          nextAllowedAt: recordedAt + SMS_REPEAT_MS, recordedAt,
          mode: from === TRIAL_ROUTE_KEY ? "trial" : "standard",
          error: "The provider outcome is not yet known. Do not assume delivery.",
        };
        entry.nextAllowedAt = receipt.nextAllowedAt;
        entry.receipts = [...entry.receipts.slice(-99), receipt];
        ledger[key] = entry;
        await save(ledger);
        return { receipt, send: true };
      });
      if (!reservation.send) return reservation.receipt;
      const receipt = reservation.receipt;
      try {
        const result = await send(from, to, message, incidentId);
        receipt.status = result.status;
        if (result.messageId) receipt.messageId = result.messageId;
        if (result.error) receipt.error = result.error;
        else delete receipt.error;
      } catch {
        receipt.status = "unknown";
        receipt.error = "Connection to the SMS provider failed. Delivery is unknown; automatic retries are disabled to prevent duplicates.";
      }
      await locked(async () => {
        const ledger = await load();
        const entry = ledger[key];
        if (!entry) throw new Error("SMS ledger entry disappeared.");
        entry.receipts = entry.receipts.map((item) => item.incidentId === incidentId ? receipt : item);
        await save(ledger);
      });
      return receipt;
    },
  };
}
