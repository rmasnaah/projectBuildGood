import { useCallback, useEffect, useState } from "react";
import type { AutoReceipt, AutoStatus, BurstPair } from "./alerts/policy";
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
  trigger: (input: { incidentId: string; bursts: BurstPair }) =>
    apiRequest<AutoReceipt>("/api/sms/auto/trigger", { method: "POST", body: JSON.stringify(input), signal: AbortSignal.timeout(20_000) }),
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
  /** Server gives the model 6 s; this adds headroom for upload and the follow-up SMS. */
  check: (input: { checkId: string; frames: string[] }) =>
    apiRequest<VisionCheckResponse>("/api/ai/check", { method: "POST", body: JSON.stringify(input), signal: AbortSignal.timeout(15_000) }),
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
