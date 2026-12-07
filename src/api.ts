import { useCallback, useEffect, useState } from "react";
import type { AutoReceipt, AutoStatus, BurstPair } from "./alerts/policy";

export type AuthStatus = {
  authenticated: boolean;
  configured: boolean;
};

export type SmsSetupInput = {
  appId: string;
  externalId: string;
  phone: string;
  consent: boolean;
};

export type ReviewedAlertInput = {
  appId: string;
  externalId: string;
  message: string;
  confirmed: true;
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
  status: () => apiRequest<AutoStatus>("/api/onesignal/sms/auto/status"),
  arm: (input: SmsSetupInput) => apiRequest<AutoStatus>("/api/onesignal/sms/auto/arm", { method: "POST", body: JSON.stringify(input), signal: AbortSignal.timeout(20_000) }),
  disarm: () => apiRequest<AutoStatus>("/api/onesignal/sms/auto/disarm", { method: "POST" }),
  trigger: (input: { incidentId: string; bursts: BurstPair }) =>
    apiRequest<AutoReceipt>("/api/onesignal/sms/auto/trigger", { method: "POST", body: JSON.stringify(input), signal: AbortSignal.timeout(20_000) }),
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

export function useSmsSetup() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const subscribe = useCallback(async (input: SmsSetupInput) => {
    setLoading(true);
    setError(null);
    try {
      return await apiRequest<{ subscribed: true }>("/api/onesignal/sms/subscribe", {
        method: "POST",
        body: JSON.stringify(input),
      });
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : "Could not configure SMS alerts.";
      setError(message);
      throw requestError;
    } finally {
      setLoading(false);
    }
  }, []);

  return { subscribe, loading, error };
}

export function useReviewedAlert() {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = useCallback(async (input: ReviewedAlertInput) => {
    setLoading(true);
    setError(null);
    try {
      return await apiRequest<{ sent: true; messageId: string }>("/api/onesignal/sms/send", {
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
