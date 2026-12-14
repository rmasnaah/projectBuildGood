import { get, put } from "@vercel/blob";

const PATHNAME = "gesto/campaign.json";

/** Private Blob store, connected to this project over OIDC (see server/app.ts
 * and vercel.json setup notes): no long-lived credential is stored anywhere,
 * so this can never reach any other Vercel project or team resource.
 */
export async function readSelectedCampaignId(): Promise<string | null> {
  // useCache defaults to true, which can serve a stale value right after the
  // organizer changes the selection; this value changes rarely enough that
  // the slower, guaranteed-fresh read is worth it.
  const result = await get(PATHNAME, { access: "private", useCache: false });
  if (!result || result.statusCode !== 200 || !result.stream) return null;
  try {
    const data = JSON.parse(await new Response(result.stream).text());
    return typeof data?.campaignId === "string" && data.campaignId ? data.campaignId : null;
  } catch {
    return null;
  }
}

export async function writeSelectedCampaignId(campaignId: string): Promise<void> {
  await put(PATHNAME, JSON.stringify({ campaignId }), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}
