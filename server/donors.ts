import crypto from "node:crypto";
import { del, get, list, put } from "@vercel/blob";

export type Donor = {
  id: string;
  name: string;
  email: string;
  phone: string;
  street1: string;
  postalCode: string;
  cardToken: string;
  cardF6L4?: string;
  gestureTemplate: number[];
  /** Dollars charged per gesture at the kiosk, chosen by the donor at registration. */
  giftAmount: number;
  createdAt: string;
};

const PENDING_TTL_MS = 30 * 60 * 1000;
const donorPath = (id: string) => `gesto/donors/${id}.json`;
const pendingPath = (checkoutToken: string) => `gesto/pending/${checkoutToken}.json`;

export async function createDonor(input: Omit<Donor, "id" | "createdAt">): Promise<Donor> {
  const donor: Donor = { ...input, id: crypto.randomUUID(), createdAt: new Date().toISOString() };
  await put(donorPath(donor.id), JSON.stringify(donor), {
    access: "private", addRandomSuffix: false, allowOverwrite: false, contentType: "application/json",
  });
  return donor;
}

export async function getDonor(id: string): Promise<Donor | null> {
  const result = await get(donorPath(id), { access: "private", useCache: false });
  if (!result || result.statusCode !== 200 || !result.stream) return null;
  try { return JSON.parse(await new Response(result.stream).text()) as Donor; }
  catch { return null; }
}

/** Admin-only listing: every registered donor, newest first. Event-scale
 * (tens to low hundreds), so N+1 reads after list() is fine here. */
export async function listDonors(): Promise<Donor[]> {
  const donors: Donor[] = [];
  let cursor: string | undefined;
  do {
    const page = await list({ prefix: "gesto/donors/", cursor, limit: 1000 });
    const ids = page.blobs.map((blob) => blob.pathname.slice("gesto/donors/".length, -".json".length));
    const fetched = await Promise.all(ids.map((id) => getDonor(id)));
    for (const donor of fetched) if (donor) donors.push(donor);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return donors.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Keyed by Helcim's checkoutToken, not a donor id: this holds a pending
 * registration's secretToken between /register/start and /register/complete
 * (possibly different serverless instances), so it must live in shared
 * storage rather than process memory. */
export async function savePendingCheckout(checkoutToken: string, secretToken: string): Promise<void> {
  await put(pendingPath(checkoutToken), JSON.stringify({ secretToken, createdAt: Date.now() }), {
    access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json",
  });
}

export async function takePendingCheckout(checkoutToken: string): Promise<{ secretToken: string } | null> {
  // useCache defaults to true; this is read moments after it's written during
  // the same registration attempt, so a stale/missed read would wrongly look
  // like an expired session (see the same fix in gesto-store.ts).
  const result = await get(pendingPath(checkoutToken), { access: "private", useCache: false });
  if (!result || result.statusCode !== 200 || !result.stream) return null;
  void del(pendingPath(checkoutToken)).catch(() => undefined);
  try {
    const data = JSON.parse(await new Response(result.stream).text());
    if (typeof data?.secretToken !== "string" || !Number.isFinite(data?.createdAt) || Date.now() - data.createdAt > PENDING_TTL_MS) return null;
    return { secretToken: data.secretToken };
  } catch { return null; }
}
