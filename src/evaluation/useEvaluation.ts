import { useCallback, useEffect, useRef, useState } from "react";
import { autoAlertApi } from "../api";
import { analyzeClip } from "./analyze";
import { runLabelPass } from "./labelAnalyze";
import type { LabelSetId, SampleDensity } from "./labels";
import { EVALUATION_RULE, validateWindow, type TestClip } from "./results";
import type { DecodeStatus } from "./videoDecode";

const KEY = "ai-guard.evaluation.v1";
function read(): TestClip[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) || "[]");
    if (!Array.isArray(value)) throw new Error("Invalid evaluation history.");
    return value.filter((v): v is TestClip =>
      v && typeof v.id === "string" && typeof v.name === "string" &&
      ["unlabeled", "normal", "gesture", "unknown"].includes(v.expected) &&
      ["tuning", "held-out"].includes(v.split));
  } catch { return []; }
}
export function useEvaluation() {
  const [clips, setClips] = useState<TestClip[]>(read);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const [phase, setPhase] = useState<DecodeStatus["phase"]>("analyzing");
  const [error, setError] = useState("");
  const [storageError, setStorageError] = useState("");
  const files = useRef(new Map<string, File>());
  const controller = useRef<AbortController | null>(null);
  const alive = useRef(true);
  const [labelActiveId, setLabelActiveId] = useState<string | null>(null);
  const [labelProgress, setLabelProgress] = useState(0);
  const [labelPhase, setLabelPhase] = useState<DecodeStatus["phase"]>("analyzing");
  const [labelError, setLabelError] = useState("");
  const labelController = useRef<AbortController | null>(null);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; controller.current?.abort(); labelController.current?.abort(); files.current.clear(); };
  }, []);
  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(clips)); setStorageError(""); }
    catch { setStorageError("Browser storage is unavailable or full. Export your results before leaving; changes are in memory only."); }
  }, [clips]);

  const attach = useCallback((selected: File[]) => {
    setError("");
    const accepted = selected.filter((file) => file.size > 0 && file.size <= 150 * 1024 * 1024 &&
      (file.type.startsWith("video/") || /\.(mp4|webm|mov|m4v)$/i.test(file.name)));
    if (accepted.length !== selected.length) setError("Some files were skipped. Select non-empty videos up to 150 MB each.");
    const next = [...clips];
    for (const file of accepted) {
      const existing = next.find((clip) => clip.name === file.name && clip.size === file.size && clip.lastModified === file.lastModified);
      const id = existing?.id ?? crypto.randomUUID();
      files.current.set(id, file);
      if (!existing) next.push({
        id, name: file.name, size: file.size, lastModified: file.lastModified,
        expected: "unlabeled", split: "tuning", notes: "", onset: 0, end: 1,
      });
    }
    // File matching uses name/size/date, not a content hash.
    setClips(next);
  }, [clips]);

  const update = useCallback((id: string, patch: Partial<Pick<TestClip, "expected" | "split" | "notes" | "onset" | "end">>) => {
    setClips((current) => current.map((clip) => clip.id === id ? { ...clip, ...patch } : clip));
  }, []);
  const remove = useCallback((id: string) => {
    if ((controller.current && activeId === id) || (labelController.current && labelActiveId === id)) return;
    files.current.delete(id);
    setClips((current) => current.filter((clip) => clip.id !== id));
  }, [activeId, labelActiveId]);

  const run = useCallback(async (clip: TestClip) => {
    if (controller.current || labelController.current) return;
    const file = files.current.get(clip.id);
    if (!file) { setError("Reattach this video before running it. Video files are not saved across reloads."); return; }
    const validation = validateWindow(clip);
    if (validation) { setError(validation); return; }
    const abort = new AbortController();
    controller.current = abort;
    setActiveId(clip.id); setProgress(0); setPhase("analyzing"); setError("");
    try {
      const result = await analyzeClip(
        file, abort.signal,
        (value) => { if (alive.current) setProgress(value); },
        (status) => { if (alive.current) setPhase(status.phase); },
        (converted) => files.current.set(clip.id, converted),
      );
      if (!alive.current || abort.signal.aborted) return;
      const windowError = validateWindow({ ...clip, duration: result.duration });
      setClips((current) => current.map((entry) => entry.id === clip.id ?
        { ...entry, duration: result.duration, result } : entry));
      if (windowError) setError(windowError);
      // Every flag from this clip's analysis gets the same automatic SMS as a
      // live detection (armed config, 911/alarm links); see server/app.ts's
      // /api/sms/evaluation-alert. Best-effort: never blocks showing the result.
      if (result.candidateTimes.length > 0) void autoAlertApi.evaluationAlert().catch(() => undefined);
    } catch (requestError) {
      if (alive.current) setError(abort.signal.aborted ? "Evaluation cancelled. No partial result was saved." :
        requestError instanceof Error ? requestError.message : "Evaluation failed.");
    } finally {
      controller.current = null;
      if (alive.current) { setActiveId(null); setProgress(0); setPhase("analyzing"); }
    }
  }, []);

  const runLabels = useCallback(async (clip: TestClip, labelSet: LabelSetId, density: SampleDensity, motionPrefilter: boolean) => {
    if (controller.current || labelController.current) return;
    const file = files.current.get(clip.id);
    if (!file) { setLabelError("Reattach this video before running the AI label pass."); return; }
    const abort = new AbortController();
    labelController.current = abort;
    setLabelActiveId(clip.id); setLabelProgress(0); setLabelPhase("analyzing"); setLabelError("");
    try {
      const labelRun = await runLabelPass(
        file, labelSet, density, motionPrefilter, abort.signal,
        (value) => { if (alive.current) setLabelProgress(value); },
        (status) => { if (alive.current) setLabelPhase(status.phase); },
        (converted) => files.current.set(clip.id, converted),
      );
      if (!alive.current || abort.signal.aborted) return;
      setClips((current) => current.map((entry) => entry.id === clip.id ? { ...entry, labelRun } : entry));
    } catch (requestError) {
      if (alive.current) setLabelError(abort.signal.aborted ? "AI label pass cancelled. No partial result was saved." :
        requestError instanceof Error ? requestError.message : "AI label pass failed.");
    } finally {
      labelController.current = null;
      if (alive.current) { setLabelActiveId(null); setLabelProgress(0); setLabelPhase("analyzing"); }
    }
  }, []);

  const exportResults = useCallback(() => {
    const blob = new Blob([JSON.stringify({
      exportedAt: new Date().toISOString(), rule: EVALUATION_RULE,
      limitations: "Timestamp-normalized image-coordinate speed; offline 15 fps sampling is not live alarm validation. Brief motion, pose noise, decoding, and dropped frames can differ. Comparisons reset after tracking loss or gaps over 250 ms. Unknown if tracked coverage is below 80% or the result rule differs from the current rule; historical per-clip rule IDs are retained. Videos are excluded.",
      clips,
    }, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url; link.download = "ai-guard-evaluation.json"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [clips]);

  return {
    clips, activeId, progress, phase, error, storageError, attach, update, remove, run, exportResults,
    cancel: () => controller.current?.abort(),
    isAttached: (id: string) => files.current.has(id),
    getFile: (id: string) => files.current.get(id),
    labelActiveId, labelProgress, labelPhase, labelError, runLabels,
    cancelLabels: () => labelController.current?.abort(),
  };
}
