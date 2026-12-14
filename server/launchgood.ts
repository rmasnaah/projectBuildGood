export type LaunchGoodCampaign = {
  id: string;
  slug: string;
  title: string;
  url: string;
  imageUrl: string | null;
  goalAmount: number;
  raisedAmount: number;
  currency: string;
  fundedPercentage: number;
  donationCount: number;
  daysLeft: number;
  status: string;
  zakatVerified: boolean;
};

type Credentials = { clientId?: string; clientSecret?: string };
type CachedToken = { accessToken: string; expiresAt: number };

const TOKEN_URL = "https://api2.launchgood.com/oauth/token";
const API_BASE = "https://api2.launchgood.com";

/** Read-only client: this app only ever requests the "campaigns:read" (and
 * optionally "organizations:read") scopes. LaunchGood's API has no endpoint to
 * create or record a donation, so money for Gesto moves entirely through
 * Helcim; the organizer must forward the aggregate total to the real
 * LaunchGood campaign separately.
 *
 * GET /campaigns/{id} only resolves public, submitted campaigns; a draft or
 * "not_submitted" campaign 404s there and only shows up under GET
 * /me/campaigns (this app's own account). GET /campaigns (no id) is the
 * public search/browse feed across all of LaunchGood, filtered with a `q`
 * keyword parameter (confirmed by testing against the live API -- the other
 * plausible names, `search`/`query`/`name`/`keyword`/`term`, are all rejected).
 */
export function createLaunchGoodClient(credentials: () => Credentials, http: typeof fetch = fetch) {
  let cached: CachedToken | null = null;

  const configured = () => {
    const { clientId, clientSecret } = credentials();
    return Boolean(clientId && clientSecret);
  };

  const token = async (): Promise<string> => {
    const { clientId, clientSecret } = credentials();
    if (!clientId || !clientSecret) {
      throw new Error("LaunchGood credentials are missing from the server. Add LAUNCHGOOD_CLIENT_ID and LAUNCHGOOD_CLIENT_SECRET.");
    }
    if (cached && cached.expiresAt > Date.now() + 5_000) return cached.accessToken;
    const response = await http(TOKEN_URL, {
      method: "POST",
      headers: {
        Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ grant_type: "client_credentials" }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok || typeof body?.access_token !== "string") {
      throw new Error(`LaunchGood authentication failed (HTTP ${response.status}).`);
    }
    const ttlMs = Number.isFinite(body.expires_in) ? body.expires_in * 1000 : 15 * 60 * 1000;
    // Refresh a little early so a request never races an expiring token.
    cached = { accessToken: body.access_token, expiresAt: Date.now() + ttlMs - 10_000 };
    return cached.accessToken;
  };

  const request = async (path: string): Promise<unknown> => {
    const accessToken = await token();
    const response = await http(`${API_BASE}${path}`, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(10_000),
    });
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`LaunchGood request failed (HTTP ${response.status}).`);
    return body;
  };

  const toCampaign = (raw: unknown): LaunchGoodCampaign | null => {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    const goal = r.goal as { amountMinor?: number; currency?: string } | undefined;
    const raised = r.raised as { amountMinor?: number; currency?: string } | undefined;
    if (r.id === undefined || r.id === null) return null;
    return {
      id: String(r.id),
      slug: typeof r.slug === "string" ? r.slug : "",
      title: typeof r.name === "string" ? r.name : "Untitled campaign",
      url: typeof r.url === "string" ? r.url : "",
      imageUrl: typeof r.imageUrl === "string" ? r.imageUrl : null,
      goalAmount: Number.isFinite(goal?.amountMinor) ? (goal!.amountMinor as number) / 100 : 0,
      raisedAmount: Number.isFinite(raised?.amountMinor) ? (raised!.amountMinor as number) / 100 : 0,
      currency: goal?.currency ?? raised?.currency ?? "USD",
      fundedPercentage: Number.isFinite(r.fundedPercentage) ? (r.fundedPercentage as number) : 0,
      donationCount: Number.isFinite(r.donationCount) ? (r.donationCount as number) : 0,
      daysLeft: Number.isFinite(r.daysLeft) ? (r.daysLeft as number) : 0,
      status: typeof r.status === "string" ? r.status : "unknown",
      zakatVerified: r.zakatVerified === true,
    };
  };

  /** Gesto only ever hands out $1 gestures in USD, and only to campaigns
   * LaunchGood itself has marked zakat-verified -- its closest thing to a
   * general trust/verification signal for a campaign. */
  const selectable = (campaign: LaunchGoodCampaign) =>
    campaign.currency === "USD" && campaign.zakatVerified && campaign.status === "active";

  const fetchOwnCampaigns = async (): Promise<LaunchGoodCampaign[]> => {
    const body = await request("/me/campaigns") as { data?: unknown[] };
    const list = Array.isArray(body?.data) ? body.data : [];
    return list.map(toCampaign).filter((c): c is LaunchGoodCampaign => c !== null);
  };

  const searchCampaigns = async (query: string): Promise<LaunchGoodCampaign[]> => {
    const body = await request(`/campaigns?q=${encodeURIComponent(query)}`) as { data?: unknown[] };
    const list = Array.isArray(body?.data) ? body.data : [];
    return list.map(toCampaign).filter((c): c is LaunchGoodCampaign => c !== null).filter(selectable);
  };

  /** Public lookup by id; only resolves submitted/live campaigns (see module note). */
  const getPublicCampaign = async (id: string): Promise<LaunchGoodCampaign | null> => {
    try { return toCampaign(await request(`/campaigns/${encodeURIComponent(id)}`)); }
    catch { return null; }
  };

  return {
    configured,
    /** Campaigns owned/managed by the LaunchGood account this app was created under,
     * narrowed to ones Gesto could actually pick (USD, zakat-verified, active). */
    async listOwnCampaigns(): Promise<LaunchGoodCampaign[]> {
      return (await fetchOwnCampaigns()).filter(selectable);
    },
    searchCampaigns,
    async getOwnCampaign(id: string): Promise<LaunchGoodCampaign | null> {
      const campaigns = await fetchOwnCampaigns();
      return campaigns.find((c) => c.id === id) ?? null;
    },
    /** Resolves any campaign the organizer could have selected: their own
     * (including drafts), unfiltered, so an existing selection always
     * resolves even if it no longer meets today's selectable criteria. */
    async resolveCampaign(id: string): Promise<LaunchGoodCampaign | null> {
      const owned = await fetchOwnCampaigns();
      return owned.find((c) => c.id === id) ?? await getPublicCampaign(id);
    },
  };
}

export const createEnvironmentLaunchGoodClient = () => createLaunchGoodClient(() => ({
  clientId: process.env.LAUNCHGOOD_CLIENT_ID?.trim(),
  clientSecret: process.env.LAUNCHGOOD_CLIENT_SECRET?.trim(),
}));
