import { useCallback, useEffect, useState } from "react";
import type { AutoReceipt, AutoStatus, Burst } from "./alerts/policy";
import type { SmsSettings } from "./alerts/sms";

export type AuthStatus = {
  authenticated: boolean;
  configured: boolean;
};

export type SmsSetupInput = SmsSettings & {
  consent: boolean;
  trialAcknowledged?: boolean;
};

export type ReviewedAlertInput = SmsSettings & {
  message: string;
  confirmed: true;
  trialAcknowledged?: boolean;
};
export type SmsReadiness = {
  configured: boolean;
  configurationError?: string;
  senders: { phoneNumber: string; friendlyName: string }[];
  accountType?: "Trial" | "Full" | "unknown";
  setup?: SmsSettings;
};

async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    ...init,
    credentials: "same-origin",
    headers: {
      "Content-Type": "application/json",
      ...init?.headers,
    },
  });
  const body = (await response.json().catch(() => ({}))) as T & { error?: string };
  if (!response.ok) throw new Error(body.error || `Request failed (${response.status}).`);
  return body;
}

export const autoAlertApi = {
  status: () => apiRequest<AutoStatus>("/api/sms/auto/status"),
  arm: (input: SmsSetupInput) => apiRequest<AutoStatus>("/api/sms/auto/arm", { method: "POST", body: JSON.stringify(input), signal: AbortSignal.timeout(20_000) }),
  disarm: () => apiRequest<AutoStatus>("/api/sms/auto/disarm", { method: "POST" }),
  trigger: (input: { incidentId: string; burst: Burst }) =>
    apiRequest<AutoReceipt>("/api/sms/auto/trigger", { method: "POST", body: JSON.stringify(input), signal: AbortSignal.timeout(20_000) }),
  evaluationAlert: () => apiRequest<AutoReceipt>("/api/sms/evaluation-alert", { method: "POST", signal: AbortSignal.timeout(20_000) }),
};

export type AlarmStatus = { active: boolean; triggeredAt: number };
export const alarmApi = {
  status: () => apiRequest<AlarmStatus>("/api/alarm/status"),
  stop: () => apiRequest<AlarmStatus>("/api/alarm/stop", { method: "POST" }),
};

export type MovementEmailResponse = { status: "sent" | "skipped" | "failed"; error?: string };
export const movementEmailApi = {
  /** Fires on every single movement burst, no Gemini confirmation and no
   * two-burst pairing -- the instant "something moved" email. */
  send: (input: { burstId: string; title: string; detail: string }) =>
    apiRequest<MovementEmailResponse>("/api/alerts/movement-email", { method: "POST", body: JSON.stringify(input), signal: AbortSignal.timeout(10_000) }),
};

export type VisionCheckResponse = {
  status: "ok" | "timeout" | "error";
  result?: { signals: Record<string, boolean>; objectsInHands: string[]; description: string; confidence: "low" | "medium" | "high" };
  error?: string;
  model: string;
  elapsedMs: number;
  followUp: { status: string; error?: string } | null;
};
export const visionApi = {
  /** Server gives the model 20 s (VISION_TIMEOUT_MS); this adds headroom for upload and the follow-up SMS. */
  check: (input: { checkId: string; frames: string[] }) =>
    apiRequest<VisionCheckResponse>("/api/ai/check", { method: "POST", body: JSON.stringify(input), signal: AbortSignal.timeout(28_000) }),
};

export type LabelCheckResponse =
  | { status: "ok"; scores: Record<string, number>; description: string; model: string; elapsedMs: number }
  | { status: "timeout" | "error"; error: string; model: string; elapsedMs: number };
export const labelApi = {
  /** Evaluation page only: scores an arbitrary label set for one window of frames. Server gives
   * the model 20 s; this adds headroom for upload. */
  classify: (input: { checkId: string; frames: string[]; labelSet: "activity" | "intrusion" }) =>
    apiRequest<LabelCheckResponse>("/api/ai/classify", { method: "POST", body: JSON.stringify(input), signal: AbortSignal.timeout(25_000) }),
};

export function useAuthState() {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const next = await apiRequest<AuthStatus>("/api/auth/status");
      setStatus(next);
      setError(null);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not check sign-in status.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);
 
  const login = useCallback(async (pin: string) => {
    setError(null);
    const result = await apiRequest<{ authenticated: true }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ pin }),
    });
    setStatus({ authenticated: result.authenticated, configured: true });
  }, []);

  const logout = useCallback(async () => {
    await apiRequest<{ authenticated: false }>("/api/auth/logout", {
      method: "POST",
    });
    setStatus((current) => current ? { ...current, authenticated: false } : current);
  }, []);

  return { status, loading, error, refresh, login, logout };
}

export function useSmsSetup(authenticated: boolean) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [readiness, setReadiness] = useState<SmsReadiness | null>(null);
  const refresh = useCallback(async () => {
    setLoading(true); setError(null);
    try { setReadiness(await apiRequest<SmsReadiness>("/api/sms/setup")); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not check Twilio."); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { if (authenticated) void refresh(); else setReadiness(null); }, [authenticated, refresh]);
  const save = useCallback(async (input: SmsSetupInput) => {
    setLoading(true);
    setError(null);
    try {
      const result = await apiRequest<{ saved: true; setup: SmsSettings }>("/api/sms/setup", {
        method: "POST",
        body: JSON.stringify(input),
      });
      setReadiness((old) => ({ ...old, configured: true, senders: old?.senders ?? [], setup: result.setup }));
      return result;
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : "Could not configure SMS alerts.";
      setError(message);
      throw requestError;
    } finally {
      setLoading(false);
    }
  }, []);

  return { save, refresh, readiness, loading, error };
}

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
};

export const launchGoodApi = {
  status: () => apiRequest<{ configured: boolean }>("/api/launchgood/status"),
  campaigns: (q?: string) => apiRequest<{ campaigns: LaunchGoodCampaign[] }>(`/api/launchgood/campaigns${q ? `?q=${encodeURIComponent(q)}` : ""}`),
  selected: () => apiRequest<{ campaignId: string | null; campaign: LaunchGoodCampaign | null }>("/api/launchgood/selected"),
  select: (campaignId: string) =>
    apiRequest<{ campaignId: string; campaign: LaunchGoodCampaign }>("/api/launchgood/selected", {
      method: "POST",
      body: JSON.stringify({ campaignId }),
    }),
};

export type GestoRegistrationInput = {
  checkoutToken: string;
  dataJson: string;
  hash: string;
  name: string;
  email: string;
  phone: string;
  street1: string;
  postalCode: string;
  gestureTemplate: number[];
  giftAmount: number;
};

export const gestoRegisterApi = {
  start: () => apiRequest<{ checkoutToken: string }>("/api/gesto/register/start", { method: "POST" }),
  complete: (input: GestoRegistrationInput) =>
    apiRequest<{ donorId: string; emailSent: boolean; emailError?: string }>("/api/gesto/register/complete", { method: "POST", body: JSON.stringify(input) }),
};

export type GestoKioskDonor = { name: string; gestureTemplate: number[] };
export type GestoChargeResult = { status: string; name?: string; error?: string };

export const gestoKioskApi = {
  campaign: () => apiRequest<{ campaign: LaunchGoodCampaign | null }>("/api/gesto/campaign"),
  donor: (id: string) => apiRequest<GestoKioskDonor>(`/api/gesto/kiosk/donor/${encodeURIComponent(id)}`),
  charge: (donorId: string) =>
    apiRequest<GestoChargeResult>("/api/gesto/kiosk/charge", { method: "POST", body: JSON.stringify({ donorId }) }),
  ledgerSummary: () => apiRequest<{ count: number; totalCents: number }>("/api/gesto/ledger/summary"),
};

export type GestoDonorSummary = {
  id: string; name: string; email: string; phone: string; cardF6L4?: string; giftAmount: number; createdAt: string;
};

export const gestoDonorsApi = {
  list: () => apiRequest<{ donors: GestoDonorSummary[] }>("/api/gesto/donors"),
  resendEmail: (id: string) =>
    apiRequest<{ emailSent: boolean; emailError?: string }>(`/api/gesto/donors/${encodeURIComponent(id)}/resend-email`, { method: "POST" }),
};

export function useGestoSetup(authenticated: boolean) {
  const [loading, setLoading] = useState(false);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [configured, setConfigured] = useState<boolean | null>(null);
  const [campaigns, setCampaigns] = useState<LaunchGoodCampaign[]>([]);
  const [searchResults, setSearchResults] = useState<LaunchGoodCampaign[] | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selectedCampaign, setSelectedCampaign] = useState<LaunchGoodCampaign | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const status = await launchGoodApi.status();
      setConfigured(status.configured);
      if (status.configured) {
        const [campaignList, selection] = await Promise.all([launchGoodApi.campaigns(), launchGoodApi.selected()]);
        setCampaigns(campaignList.campaigns);
        setSelectedId(selection.campaignId);
        setSelectedCampaign(selection.campaign);
      } else {
        setCampaigns([]);
        setSelectedId(null);
        setSelectedCampaign(null);
      }
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not reach LaunchGood.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (authenticated) void refresh(); }, [authenticated, refresh]);

  const search = useCallback(async (query: string) => {
    const trimmed = query.trim();
    if (!trimmed) { setSearchResults(null); return; }
    setSearching(true);
    setError(null);
    try {
      const result = await launchGoodApi.campaigns(trimmed);
      setSearchResults(result.campaigns);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not search LaunchGood.");
    } finally {
      setSearching(false);
    }
  }, []);

  const select = useCallback(async (campaignId: string) => {
    setLoading(true);
    setError(null);
    try {
      const result = await launchGoodApi.select(campaignId);
      setSelectedId(result.campaignId);
      setSelectedCampaign(result.campaign);
    } catch (requestError) {
      setError(requestError instanceof Error ? requestError.message : "Could not save the selected campaign.");
      throw requestError;
    } finally {
      setLoading(false);
    }
  }, []);

  return { loading, searching, error, configured, campaigns, searchResults, selectedId, selectedCampaign, refresh, search, select };
}

export function useReviewedAlert() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = useCallback(async (input: ReviewedAlertInput) => {
    setLoading(true);
    setError(null);
    try {
      return await apiRequest<{ queued: true; messageId: string }>("/api/sms/send", {
        method: "POST",
        body: JSON.stringify(input),
      });
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : "Could not send the approved SMS.";
      setError(message);
      throw requestError;
    } finally {
      setLoading(false);
    }
  }, []);

  return { send, loading, error };
}
