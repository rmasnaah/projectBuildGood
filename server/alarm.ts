import crypto from "node:crypto";
import { get, put } from "@vercel/blob";

const TOKEN_PATH = "alarm/token.json";
const STATE_PATH = "alarm/state.json";

/** One long-lived token, reused across every alert SMS: tapping the "sound
 * alarm" link needs to work from the owner's phone, which is never signed
 * into the app, so this endpoint can't require the owner session. The
 * action itself (play a sound on the monitoring device) is low-stakes, so a
 * single non-rotating token is an acceptable tradeoff -- unlike the owner
 * PIN or any payment credential elsewhere in this app. */
export async function getOrCreateAlarmToken(): Promise<string> {
  const existing = await get(TOKEN_PATH, { access: "private", useCache: false });
  if (existing && existing.statusCode === 200 && existing.stream) {
    try {
      const data = JSON.parse(await new Response(existing.stream).text());
      if (typeof data?.token === "string" && data.token) return data.token;
    } catch { /* fall through to minting a new one */ }
  }
  const token = crypto.randomBytes(24).toString("hex");
  await put(TOKEN_PATH, JSON.stringify({ token }), {
    access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json",
  });
  return token;
}

export async function triggerAlarm(token: string): Promise<boolean> {
  const expected = await getOrCreateAlarmToken();
  const expectedBuf = Buffer.from(expected);
  const actualBuf = Buffer.from(token);
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) return false;
  await put(STATE_PATH, JSON.stringify({ active: true, triggeredAt: Date.now() }), {
    access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json",
  });
  return true;
}

export async function stopAlarm(): Promise<void> {
  await put(STATE_PATH, JSON.stringify({ active: false, triggeredAt: 0 }), {
    access: "private", addRandomSuffix: false, allowOverwrite: true, contentType: "application/json",
  });
}

export async function getAlarmStatus(): Promise<{ active: boolean; triggeredAt: number }> {
  const result = await get(STATE_PATH, { access: "private", useCache: false });
  if (!result || result.statusCode !== 200 || !result.stream) return { active: false, triggeredAt: 0 };
  try {
    const data = JSON.parse(await new Response(result.stream).text());
    return { active: data?.active === true, triggeredAt: Number.isFinite(data?.triggeredAt) ? data.triggeredAt : 0 };
  } catch {
    return { active: false, triggeredAt: 0 };
  }
}
