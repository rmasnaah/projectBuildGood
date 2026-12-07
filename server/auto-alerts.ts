import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  AUTO_ALERT_MESSAGE, BURST_WINDOW_MS, QUIET_SEPARATION_MS, SMS_REPEAT_MS,
  type AutoReceipt, type BurstPair,
} from "../src/alerts/policy";
import { MOVEMENT_THRESHOLD } from "../src/evaluation/movement";

type Entry = { nextAllowedAt: number; receipts: AutoReceipt[] };
type Ledger = Record<string, Entry>;
type Proxy = (pathname: string, init: { method: "POST"; headers: Record<string, string>; body: string }) =>
  Promise<{ response: { ok: boolean; status: number }; body: unknown }>;

export function validatePair(value: unknown, now: number): value is BurstPair {
  if (!Array.isArray(value) || value.length !== 2) return false;
  const [a, b] = value;
  return [a, b].every((burst) => burst && typeof burst.id === "string" &&
    /^[0-9a-f-]{36}$/i.test(burst.id) && Number.isFinite(burst.occurredAt) &&
    Number.isFinite(burst.speed) && burst.speed > MOVEMENT_THRESHOLD &&
    burst.occurredAt <= now + 2_000 && burst.occurredAt >= now - 60_000) &&
    a.id !== b.id && b.occurredAt - a.occurredAt >= QUIET_SEPARATION_MS &&
    b.occurredAt - a.occurredAt <= BURST_WINDOW_MS;
}

/** A small durable development ledger: reserve before sending, serialize writes,
 * and keep idempotency keys even when the provider response is ambiguous.
 * It is not shared across multiple server instances.
 */
export function createAutoAlertService(file: string, proxy: Proxy, now = Date.now) {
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
  const keyFor = (appId: string, externalId: string) =>
    createHash("sha256").update(`${appId}:${externalId}`).digest("hex");
  return {
    async status(appId: string, externalId: string) {
      return locked(async () => {
        const entry = (await load())[keyFor(appId, externalId)];
        return { nextAllowedAt: entry?.nextAllowedAt ?? 0, latest: entry?.receipts.at(-1) };
      });
    },
    async trigger(appId: string, externalId: string, incidentId: string, bursts: BurstPair): Promise<AutoReceipt> {
      const key = keyFor(appId, externalId);
      const reservation = await locked(async () => {
        const ledger = await load();
        const entry = ledger[key] ?? { nextAllowedAt: 0, receipts: [] };
        const duplicate = entry.receipts.find((receipt) => receipt.incidentId === incidentId);
        if (duplicate) return { receipt: duplicate, send: false };
        const overlapping = entry.receipts.find((receipt) => receipt.burstIds.some((id) => bursts.some((burst) => burst.id === id)));
        const recordedAt = now();
        if (overlapping || entry.nextAllowedAt > recordedAt) return {
          send: false,
          receipt: {
            status: "suppressed", burstIds: bursts.map((b) => b.id), burstTimes: bursts.map((b) => b.occurredAt), incidentId,
            nextAllowedAt: entry.nextAllowedAt, recordedAt,
            error: "Repeat SMS limited to one attempt every five minutes.",
          } satisfies AutoReceipt,
        };
        // A crash or timeout after this write remains unknown, not retried with a new key.
        const receipt: AutoReceipt = {
          status: "unknown", burstIds: bursts.map((b) => b.id), burstTimes: bursts.map((b) => b.occurredAt), incidentId,
          nextAllowedAt: recordedAt + SMS_REPEAT_MS, recordedAt,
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
        const { response, body } = await proxy("/notifications", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            app_id: appId, include_aliases: { external_id: [externalId] },
            target_channel: "sms", contents: { en: AUTO_ALERT_MESSAGE },
            idempotency_key: incidentId,
          }),
        });
        const result = body as { id?: string } | null;
        if (response.ok && typeof result?.id === "string" && result.id) {
          receipt.status = "queued"; receipt.messageId = result.id; delete receipt.error;
        } else {
          receipt.status = response.status >= 500 ? "unknown" : "failed";
          receipt.error = response.ok ? "OneSignal created no message. Check the active SMS subscription." :
            `OneSignal rejected or could not complete the request (HTTP ${response.status}). Check SMS setup.`;
        }
      } catch {
        receipt.status = "unknown";
        receipt.error = "Connection to OneSignal failed. Delivery is unknown; automatic retries are disabled to prevent duplicates.";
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
