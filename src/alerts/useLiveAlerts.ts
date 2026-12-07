import { useCallback, useEffect, useRef, useState } from "react";
import { AUTO_ALERT_MESSAGE, BURST_WINDOW_MS, SMS_REPEAT_MS, createBurstTracker, type AutoReceipt, type AutoStatus, type BurstPair } from "./policy";
import { autoAlertApi, type SmsSetupInput } from "../api";

export function useLiveAlerts(authenticated: boolean) {
  const [status, setStatus] = useState<AutoStatus>({ armed: false, nextAllowedAt: 0 });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [firstAt, setFirstAt] = useState<number | null>(null);
  const [lastBurstAt, setLastBurstAt] = useState<number | null>(null);
  const [receipt, setReceipt] = useState<AutoReceipt | null>(null);
  const [lastPair, setLastPair] = useState<BurstPair | null>(null);
  const [clock, setClock] = useState(Date.now);
  const statusRef = useRef(status);
  const tracker = useRef(createBurstTracker());
  const pending = useRef(false);
  const mounted = useRef(true);
  const authorized = useRef(authenticated);
  authorized.current = authenticated;
  statusRef.current = status;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const refresh = useCallback(async () => {
    if (!authorized.current) return;
    try {
      const next = await autoAlertApi.status();
      if (!mounted.current || !authorized.current) return;
      statusRef.current = next; setStatus(next); setReceipt(next.latest ?? null); setError("");
    } catch (err) {
      if (mounted.current) {
        statusRef.current = { armed: false, nextAllowedAt: 0 };
        setStatus(statusRef.current);
        setError(err instanceof Error ? err.message : "Could not check SMS arming status.");
      }
    }
  }, []);
  useEffect(() => { if (authenticated) void refresh(); else { statusRef.current = { armed: false, nextAllowedAt: 0 }; setStatus(statusRef.current); } }, [authenticated, refresh]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = Date.now();
      setClock(now);
      const first = tracker.current.tick(now);
      setFirstAt(first?.occurredAt ?? null);
    }, 500);
    return () => window.clearInterval(timer);
  }, []);
  const reset = useCallback(() => {
    tracker.current = createBurstTracker(); setFirstAt(null); setLastBurstAt(null); setLastPair(null);
  }, []);
  const configure = useCallback(async (input: SmsSetupInput | null) => {
    setBusy(true); setError("");
    try {
      const next = input ? await autoAlertApi.arm({ ...input, consent: true }) : await autoAlertApi.disarm();
      statusRef.current = next; setStatus(next); reset(); setReceipt(null);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not change automatic SMS settings.");
      return false;
    } finally { setBusy(false); }
  }, [reset]);
  const observe = useCallback((speed: number | null, now: number) => {
    const result = tracker.current.update(speed, now);
    if (!result) return null;
    setLastBurstAt(result.burst.occurredAt);
    setFirstAt(result.pair ? null : result.burst.occurredAt);
    if (result.pair) setLastPair(result.pair);
    if (result.pair && statusRef.current.armed && authorized.current && !pending.current) {
      const incidentId = crypto.randomUUID();
      const pair = result.pair;
      if (now < statusRef.current.nextAllowedAt) {
        setReceipt({
          status: "suppressed", incidentId, burstIds: pair.map((b) => b.id), burstTimes: pair.map((b) => b.occurredAt),
          nextAllowedAt: statusRef.current.nextAllowedAt, recordedAt: now,
          mode: statusRef.current.mode,
          error: "Repeat SMS limited to one attempt every five minutes.",
        });
      } else {
        pending.current = true; setSending(true); setError("");
        void autoAlertApi.trigger({ incidentId, bursts: pair }).then((next) => {
          if (!mounted.current) return;
          setReceipt(next);
          setStatus((old) => ({ ...old, nextAllowedAt: next.nextAllowedAt, latest: next }));
          statusRef.current = { ...statusRef.current, nextAllowedAt: next.nextAllowedAt, latest: next };
        }).catch((err) => {
          if (!mounted.current) return;
          const message = err instanceof Error ? err.message : "Automatic SMS request failed.";
          setError(message);
          setReceipt({
            status: "unknown", incidentId, burstIds: pair.map((b) => b.id), burstTimes: pair.map((b) => b.occurredAt),
            nextAllowedAt: Date.now() + SMS_REPEAT_MS, recordedAt: Date.now(), error: message, mode: statusRef.current.mode,
          });
          statusRef.current = { ...statusRef.current, nextAllowedAt: Date.now() + SMS_REPEAT_MS };
          setStatus(statusRef.current);
        }).finally(() => {
          pending.current = false;
          if (mounted.current) setSending(false);
        });
      }
    }
    return result.burst;
  }, []);
  return {
    status, error, busy, sending, firstAt, lastBurstAt, lastPair, receipt, clock,
    windowRemaining: firstAt === null ? 0 : Math.min(30, Math.max(0, Math.ceil((firstAt + BURST_WINDOW_MS - clock) / 1000))),
    cooldownRemaining: Math.min(300, Math.max(0, Math.ceil((status.nextAllowedAt - clock) / 1000))),
    message: AUTO_ALERT_MESSAGE, configure, refresh, reset, observe,
  };
}
