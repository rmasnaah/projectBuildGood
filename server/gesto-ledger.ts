import { get, put } from "@vercel/blob";

export type ChargeRecord = {
  transactionId: string;
  donorId: string;
  donorName: string;
  campaignId: string;
  amountCents: number;
  chargedAt: string;
};

type Summary = { count: number; totalCents: number; updatedAt: string };

const SUMMARY_PATH = "gesto/ledger-summary.json";
const chargePath = (transactionId: string) => `gesto/charges/${transactionId}.json`;

/** Internal record only: LaunchGood has no API to record a donation, so this
 * is how the organizer finds the total to forward to the real campaign
 * afterward. Not a replacement for Helcim's own transaction records. */
export async function appendCharge(record: ChargeRecord): Promise<void> {
  await put(chargePath(record.transactionId), JSON.stringify(record), {
    access: "private", addRandomSuffix: false, allowOverwrite: false, contentType: "application/json",
  });
  const current = await readSummary();
  const next: Summary = {
    count: current.count + 1,
    totalCents: current.totalCents + record.amountCents,
    updatedAt: new Date().toISOString(),
  };
  await put(SUMMARY_PATH, JSON.stringify(next), {
    access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json",
  });
}

async function readSummary(): Promise<Summary> {
  const result = await get(SUMMARY_PATH, { access: "private", useCache: false });
  if (!result || result.statusCode !== 200 || !result.stream) return { count: 0, totalCents: 0, updatedAt: new Date(0).toISOString() };
  try {
    const data = JSON.parse(await new Response(result.stream).text());
    return {
      count: Number.isFinite(data?.count) ? data.count : 0,
      totalCents: Number.isFinite(data?.totalCents) ? data.totalCents : 0,
      updatedAt: typeof data?.updatedAt === "string" ? data.updatedAt : new Date(0).toISOString(),
    };
  } catch {
    return { count: 0, totalCents: 0, updatedAt: new Date(0).toISOString() };
  }
}

export const getLedgerSummary = readSummary;
