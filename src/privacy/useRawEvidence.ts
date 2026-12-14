import { useCallback, useEffect, useRef, useState } from "react";
import { createEvidenceBuffer, type PersistOrder, type RawSegment } from "./evidence-buffer";
import { createVault, importLockKey, openSegment, sealSegment, unlockVault } from "./evidence-crypto";
import * as store from "./evidence-store";

/** Raw segments are cut this often so each one is a standalone, playable file. */
const SEGMENT_MS = 10_000;
const PURGE_EVERY_MS = 10 * 60_000;

export type UnlockedSegment = { startedAt: number; endedAt: number; url: string; mimeType: string };

/**
 * Break-glass raw evidence. Raw camera video is recorded ONLY when a vault exists, held in memory,
 * and written (encrypted) only around a flag. With no flag, nothing raw reaches storage.
 */
/**
 * `enabled` gates the vault check/purge effect below: pass true only on routes that
 * actually need it (Monitor, for camera flagging; Settings, for the vault card).
 * Otherwise this hook would open IndexedDB on every page just by being mounted in
 * App, including pages (like Evaluation) that must never touch storage on load.
 */
export function useRawEvidence(enabled: boolean) {
  const [vaultReady, setVaultReady] = useState<boolean | null>(null);
  const [storageError, setStorageError] = useState("");
  const lockKeyRef = useRef<CryptoKey | null>(null);
  const bufferRef = useRef(createEvidenceBuffer<Blob>());
  const recorderRef = useRef<{ recorder: MediaRecorder; timer: number; stream: MediaStream } | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const refreshVault = useCallback(async () => {
    try {
      const vault = await store.loadVault();
      lockKeyRef.current = vault ? await importLockKey(vault) : null;
      setVaultReady(Boolean(vault));
    } catch { lockKeyRef.current = null; setVaultReady(false); setStorageError("Encrypted evidence storage is unavailable in this browser."); }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void refreshVault();
    const purge = () => void store.purgeExpired().catch(() => undefined);
    purge();
    const timer = window.setInterval(purge, PURGE_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [enabled, refreshVault]);

  const persist = useCallback(async (order: PersistOrder<Blob>) => {
    const lockKey = lockKeyRef.current;
    if (!lockKey) return;
    for (const segment of order.segments) {
      try {
        const sealed = await sealSegment(lockKey, await segment.data.arrayBuffer());
        await store.putSegment({ ...sealed, id: crypto.randomUUID(), incidentId: order.incidentId, startedAt: segment.startedAt, endedAt: segment.endedAt, mimeType: segment.data.type || "video/webm" });
      } catch { setStorageError("A raw evidence segment could not be encrypted or saved (storage may be full)."); }
    }
  }, []);

  const recordSegment = useCallback((stream: MediaStream) => {
    if (streamRef.current !== stream || !lockKeyRef.current) return;
    const chunks: Blob[] = [];
    const startedAt = Date.now();
    let recorder: MediaRecorder;
    try { recorder = new MediaRecorder(stream, { videoBitsPerSecond: 2_500_000 }); }
    catch { setStorageError("This browser cannot record raw evidence."); return; }
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    recorder.onstop = () => {
      const endedAt = Date.now();
      const stillRunning = streamRef.current === stream;
      if (chunks.length) {
        const segment: RawSegment<Blob> = { startedAt, endedAt, data: new Blob(chunks, { type: recorder.mimeType || chunks[0].type || "video/webm" }) };
        const order = bufferRef.current.addSegment(segment, endedAt);
        if (order) void persist(order);
      }
      if (stillRunning) recordSegment(stream);
      else bufferRef.current.clear();
    };
    recorder.start();
    const timer = window.setTimeout(() => { if (recorder.state === "recording") recorder.stop(); }, SEGMENT_MS);
    recorderRef.current = { recorder, timer, stream };
  }, [persist]);

  /** Start buffering raw video in memory. Does nothing until the owner has created a vault. */
  const start = useCallback((stream: MediaStream) => {
    if (!lockKeyRef.current || !("MediaRecorder" in window)) return;
    streamRef.current = stream;
    recordSegment(stream);
  }, [recordSegment]);

  /** Stop recording. A segment in progress during an open incident is still saved; the in-memory ring is dropped. */
  const stop = useCallback(() => {
    streamRef.current = null;
    const current = recorderRef.current;
    recorderRef.current = null;
    if (!current) { bufferRef.current.clear(); return; }
    window.clearTimeout(current.timer);
    if (current.recorder.state === "recording") current.recorder.stop();
    else bufferRef.current.clear();
  }, []);

  /** A flag fired: keep the pre-event window and the next two minutes, encrypted. Returns the incident id, or null if raw evidence is off. */
  const flag = useCallback((): string | null => {
    if (!lockKeyRef.current || !recorderRef.current) return null;
    const order = bufferRef.current.flag(Date.now(), () => crypto.randomUUID());
    void persist(order);
    return order.incidentId;
  }, [persist]);

  useEffect(() => stop, [stop]);

  const setup = useCallback(async (passphrase: string) => {
    await store.saveVault(await createVault(passphrase));
    await refreshVault();
  }, [refreshVault]);

  /** Decrypts an incident in memory. Caller must revoke the returned object URLs. */
  const unlock = useCallback(async (incidentId: string, passphrase: string): Promise<UnlockedSegment[]> => {
    const vault = await store.loadVault();
    if (!vault) throw new Error("No evidence vault exists on this device.");
    const key = await unlockVault(vault, passphrase);
    const segments = await store.incidentSegments(incidentId);
    return Promise.all(segments.map(async (s) => ({
      startedAt: s.startedAt, endedAt: s.endedAt, mimeType: s.mimeType,
      url: URL.createObjectURL(new Blob([await openSegment(key, s)], { type: s.mimeType })),
    })));
  }, []);

  const forget = useCallback(async () => {
    stop();
    await store.forgetVault();
    await refreshVault();
  }, [refreshVault, stop]);

  return { vaultReady, storageError, start, stop, flag, setup, unlock, forget, deleteIncident: store.deleteIncident };
}
