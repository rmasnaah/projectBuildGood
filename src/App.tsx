import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FilesetResolver, PoseLandmarker } from "@mediapipe/tasks-vision";
import {
  Activity, AlertTriangle, ArrowDownToLine, Bell, Camera, Check, CheckCircle2,
  ChevronRight, CircleHelp, Clock3, Eye, EyeOff, FileText, Fingerprint,
  HeartHandshake, Home, LockKeyhole, LogOut, MessageSquare, Monitor, Moon, MoreHorizontal,
  Play, Plus, Radio, RefreshCw, ShieldCheck, Siren, Smartphone,
  Sparkles, Square, Trash2, UserRound, Video, X, Zap,
} from "lucide-react";
import { alarmApi, labelApi, movementEmailApi, useAuthState, useReviewedAlert, useSmsSetup, visionApi } from "./api";
import { rankScores } from "./evaluation/labels";
import { startSiren, stopSiren, unlockAudio } from "./alerts/siren";
import type { AiCheck, SecurityEvent, CameraStatus } from "./types";
import EvaluationPage from "./evaluation/EvaluationPage";
import DemoPage from "./demo/DemoPage";
import GestoPage from "./gesto/GestoPage";
import GestoDonorsPage from "./gesto/GestoDonorsPage";
import GestoRegisterPage from "./gesto/GestoRegisterPage";
import GestoKioskPage from "./gesto/GestoKioskPage";
import { createMovementDetector, createRegionTracker, jointPositions, MOVEMENT_RULE, regionLabel } from "./evaluation/movement";
import { useLiveAlerts } from "./alerts/useLiveAlerts";
import { createPrivacyCompositor } from "./privacy/composite";
import { useRawEvidence } from "./privacy/useRawEvidence";
import { createMaskedFrameRing } from "./privacy/masked-frames";
import { EvidenceUnlockModal, EvidenceVaultCard } from "./privacy/EvidenceVault";
import AutoAlertPanel from "./alerts/AutoAlertPanel";
import TwilioSetupCard from "./alerts/TwilioSetupCard";
import { TRIAL_MESSAGE_PREVIEW, TRIAL_TEMPLATE, type SmsSettings } from "./alerts/sms";

const STORAGE_KEY = "ai-guard.events.v1";
const DB_NAME = "ai-guard-local-clips";
const DB_STORE = "approved-clips";
type Route = "/" | "/events" | "/summary" | "/settings" | "/evaluation" | "/demo" | "/gesto" | "/gesto/donors" | "/gesto/register" | "/gesto/kiosk";
type ClipRecord = { blob: Blob; createdAt: string };

function readEvents(): SecurityEvent[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]") as SecurityEvent[];
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}
function openClipDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(DB_STORE, { keyPath: "key" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
async function saveClip(key: string, blob: Blob) {
  const db = await openClipDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(DB_STORE, "readwrite");
    tx.objectStore(DB_STORE).put({ key, blob, createdAt: new Date().toISOString() });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}
async function getClip(key: string): Promise<Blob | undefined> {
  const db = await openClipDb();
  const found = await new Promise<ClipRecord | undefined>((resolve, reject) => {
    const request = db.transaction(DB_STORE, "readonly").objectStore(DB_STORE).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  db.close();
  return found?.blob;
}
function IconLabel({ children }: { children: React.ReactNode }) { return <>{children}</>; }
function timeLabel(date: string) {
  return new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(date));
}
function dateLabel(date: Date) {
  return new Intl.DateTimeFormat(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" }).format(date);
}

export default function App() {
  const [route, setRoute] = useState<Route>((location.pathname as Route) || "/");
  const [events, setEvents] = useState<SecurityEvent[]>(readEvents);
  const auth = useAuthState();
  const sms = useSmsSetup(Boolean(auth.status?.authenticated));
  const alert = useReviewedAlert();
  const liveAlerts = useLiveAlerts(Boolean(auth.status?.authenticated));
  const { observe: observeMovement, reset: resetLiveAlerts } = liveAlerts;
  const rawEvidence = useRawEvidence(route === "/" || route === "/settings");
  const { start: startRawEvidence, stop: stopRawEvidence, flag: flagRawEvidence } = rawEvidence;
  const [evidenceIncident, setEvidenceIncident] = useState<string | null>(null);
  const eventsRef = useRef(events);
  const [cameraStatus, setCameraStatus] = useState<CameraStatus>("idle");
  const [cameraError, setCameraError] = useState("");
  const [movementScore, setMovementScore] = useState<number | null>(null);
  const [showRawView, setShowRawView] = useState(false);
  const [candidateModal, setCandidateModal] = useState(false);
  const [smsEvent, setSmsEvent] = useState<SecurityEvent | null>(null);
  const [loginPin, setLoginPin] = useState("");
  const [loginError, setLoginError] = useState("");
  const [filter, setFilter] = useState("all");
  const [viewingClip, setViewingClip] = useState<string | null>(null);
  const [clipUrl, setClipUrl] = useState("");
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  /** Composited privacy frames (room downsampled, people erased). The only stream ever recorded. */
  const privacyStreamRef = useRef<MediaStream | null>(null);
  const landmarkerRef = useRef<PoseLandmarker | null>(null);
  const rafRef = useRef<number>(0);
  const videoFrameRef = useRef<number | null>(null);
  const clipChunksRef = useRef<Blob[]>([]);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recorderTimerRef = useRef<number | null>(null);
  const startRecorderRef = useRef<(stream: MediaStream) => void>(() => undefined);
  const memoryClipsRef = useRef<Map<string, Blob>>(new Map());
  /** One face-masked JPEG per event, in memory only -- same lifetime as memoryClipsRef's
   * unapproved clips, never written to localStorage with the rest of the event metadata. */
  const thumbnailsRef = useRef<Map<string, string>>(new Map());
  const lastScoreUpdateRef = useRef(0);
  /** Last ~3 s of face-masked frames, in memory only, for the second check. */
  const maskedFramesRef = useRef<ReturnType<typeof createMaskedFrameRing> | null>(null);
  const [smsForm, setSmsForm] = useState<SmsSettings>(() => {
    try {
      const saved = JSON.parse(localStorage.getItem("ai-guard.twilio.settings.v1") || "{}") as Partial<SmsSettings>;
      const mode = saved.mode === "trial" || saved.mode === "standard" ? saved.mode : saved.from ? "standard" : "trial";
      return { mode, from: mode === "standard" && typeof saved.from === "string" ? saved.from : "", phone: typeof saved.phone === "string" ? saved.phone : "" };
    } catch {
      return { mode: "trial", from: "", phone: "" };
    }
  });
  const [smsConsent, setSmsConsent] = useState(false);
  const [manualTitle, setManualTitle] = useState("");
  const [manualDetail, setManualDetail] = useState("");
  const [toast, setToast] = useState("");
  const [alarmActive, setAlarmActive] = useState(false);
  useEffect(() => {
    if (sms.readiness?.setup) setSmsForm(sms.readiness.setup);
  }, [sms.readiness?.setup]);

  // Polls for a remotely-triggered alarm (tapped from the action link in an
  // alert SMS, on a phone that is never signed into this app) while signed in.
  useEffect(() => {
    if (!auth.status?.authenticated) return;
    let cancelled = false;
    const poll = () => {
      void alarmApi.status().then((status) => { if (!cancelled) setAlarmActive(status.active); }).catch(() => undefined);
    };
    poll();
    const interval = window.setInterval(poll, 4000);
    return () => { cancelled = true; window.clearInterval(interval); };
  }, [auth.status?.authenticated]);

  useEffect(() => {
    if (alarmActive) { unlockAudio(); startSiren(); }
    else stopSiren();
    return () => { if (alarmActive) stopSiren(); };
  }, [alarmActive]);

  const stopAlarmNow = async () => {
    setAlarmActive(false);
    try { await alarmApi.stop(); } catch { setToast("Could not confirm the alarm was stopped on the server."); }
  };

  const saveEvents = useCallback((next: SecurityEvent[]) => {
    eventsRef.current = next;
    setEvents(next);
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { setToast("Local storage is unavailable; event changes could not be saved."); }
  }, []);
  const addEvent = useCallback((input: Pick<SecurityEvent, "kind" | "title" | "detail" | "movementScore" | "detectorRule" | "burstId" | "speed" | "region" | "evidenceId">, clip?: Blob, thumbnail?: string) => {
    const id = crypto.randomUUID();
    const event: SecurityEvent = { ...input, id, createdAt: new Date().toISOString(), status: "pending" };
    if (clip) memoryClipsRef.current.set(id, clip);
    if (thumbnail) thumbnailsRef.current.set(id, thumbnail);
    saveEvents([event, ...eventsRef.current]);
    setToast("Review candidate added on this device.");
    return event;
  }, [saveEvents]);
  useEffect(() => {
    const receipt = liveAlerts.receipt;
    if (!receipt) return;
    saveEvents(eventsRef.current.map((event) => event.burstId && receipt.burstIds.includes(event.burstId) ?
      { ...event, smsStatus: receipt.status, smsError: receipt.error, smsMessageId: receipt.messageId, smsMode: receipt.mode } : event));
  }, [liveAlerts.receipt, saveEvents]);
  // Merges rather than replaces: the boolean signal check and the percentage-score
  // classify call below run independently (different latencies) and both write into
  // the same event's aiCheck, so neither can clobber the other's fields.
  const setAiCheck = useCallback((eventId: string, patch: Partial<AiCheck>) => {
    saveEvents(eventsRef.current.map((event) => event.id === eventId ?
      { ...event, aiCheck: { status: "pending", ...event.aiCheck, ...patch } } : event));
  }, [saveEvents]);
  /** Fires once per flagged burst, unconditionally -- tried gating this on the strict
   * boolean second check instead, but that silently dropped real flags whenever the
   * model's own confirmation threshold wasn't met (e.g. a genuine but low-confidence
   * "10% holding a tool" read). Firing from the percentage breakdown instead means
   * every flag gets an email, and the message carries the actual confidence instead
   * of a binary confirmed/not-confirmed call. */
  const sendMovementEmail = useCallback((eventId: string, burstId: string, title: string, detail: string) => {
    void movementEmailApi.send({ burstId, title, detail })
      .then((r) => saveEvents(eventsRef.current.map((event) => event.id === eventId ? { ...event, emailAlert: { status: r.status, error: r.error } } : event)))
      .catch((err) => saveEvents(eventsRef.current.map((event) => event.id === eventId ? { ...event, emailAlert: { status: "failed", error: err instanceof Error ? err.message : "Could not reach the server." } } : event)));
  }, [saveEvents]);
  /** Second check. Runs after the event (and any SMS) is already under way; it never blocks or cancels them. */
  const runAiCheck = useCallback((eventId: string, frames: string[]) => {
    if (!frames.length) { setAiCheck(eventId, { status: "no-frames", error: "No face-masked frames were available (no person located, or a head could not be masked)." }); return; }
    setAiCheck(eventId, { status: "pending" });
    void visionApi.check({ checkId: crypto.randomUUID(), frames }).then((r) => {
      setAiCheck(eventId, {
        status: r.status, model: r.model, elapsedMs: r.elapsedMs, error: r.error, followUp: r.followUp,
        ...(r.result ? { signals: Object.entries(r.result.signals).filter(([, on]) => on).map(([s]) => s), objectsInHands: r.result.objectsInHands, description: r.result.description, confidence: r.result.confidence } : {}),
      });
    }).catch((err) => setAiCheck(eventId, { status: /GEMINI_API_KEY/.test(String(err?.message)) ? "off" : "error", error: err instanceof Error ? err.message : "Second check failed." }));
  }, [setAiCheck]);
  /** Percentage breakdown across the full intrusion label set -- a separate, additional
   * reactive call (same masked frames, fired once per burst, never continuous) alongside
   * the boolean check above. This is also what now drives the instant per-flag email,
   * since it always resolves to a concrete top label and score, confirmed or not. */
  const runLabelScores = useCallback((eventId: string, burstId: string | undefined, title: string, frames: string[]) => {
    if (!frames.length) return;
    void labelApi.classify({ checkId: crypto.randomUUID(), frames, labelSet: "intrusion" })
      .then((r) => {
        if (r.status !== "ok") return;
        setAiCheck(eventId, { labelScores: { scores: r.scores, description: r.description, elapsedMs: r.elapsedMs } });
        if (burstId) {
          const top = rankScores("intrusion", r.scores)[0];
          sendMovementEmail(eventId, burstId, title, `${r.description} Top signal: ${top.title} (${(top.score * 100).toFixed(0)}% confidence).`);
        }
      })
      .catch(() => undefined);
  }, [setAiCheck, sendMovementEmail]);
  const counts = useMemo(() => ({
    total: events.length,
    pending: events.filter((event) => event.status === "pending").length,
    approved: events.filter((event) => event.status === "approved").length,
  }), [events]);

  useEffect(() => {
    const onPop = () => setRoute((location.pathname as Route) || "/");
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  useEffect(() => {
    if (toast) { const timer = window.setTimeout(() => setToast(""), 3200); return () => clearTimeout(timer); }
  }, [toast]);
  const navigate = (to: Route) => {
    if (route === "/" && to !== "/" && cameraStatus !== "idle") stopCamera();
    history.pushState({}, "", to);
    setRoute(to);
    window.scrollTo(0, 0);
  };

  const stopCamera = useCallback(() => {
    resetLiveAlerts();
    stopRawEvidence();
    maskedFramesRef.current?.clear();
    maskedFramesRef.current = null;
    cancelAnimationFrame(rafRef.current);
    if (videoFrameRef.current !== null) videoRef.current?.cancelVideoFrameCallback(videoFrameRef.current);
    videoFrameRef.current = null;
    landmarkerRef.current?.close();
    landmarkerRef.current = null;
    const activeStream = streamRef.current;
    streamRef.current = null;
    if (recorderTimerRef.current !== null) window.clearTimeout(recorderTimerRef.current);
    recorderTimerRef.current = null;
    recorderRef.current?.stop();
    recorderRef.current = null;
    activeStream?.getTracks().forEach((track) => track.stop());
    privacyStreamRef.current?.getTracks().forEach((track) => track.stop());
    privacyStreamRef.current = null;
    clipChunksRef.current = [];
    memoryClipsRef.current.clear();
    thumbnailsRef.current.clear();
    setCameraStatus("idle");
    setMovementScore(null);
    setShowRawView(false);
    const canvas = canvasRef.current;
    if (canvas) canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  }, [resetLiveAlerts, stopRawEvidence]);

  useEffect(() => {
    if (auth.status && !auth.status.authenticated) stopCamera();
  }, [auth.status?.authenticated, stopCamera]);

  startRecorderRef.current = (activeStream) => {
    const privacyStream = privacyStreamRef.current;
    if (streamRef.current !== activeStream || !privacyStream || !("MediaRecorder" in window)) return;
    try {
      const segmentChunks: Blob[] = [];
      // Record the composited privacy canvas, never the raw camera stream.
      const recorder = new MediaRecorder(privacyStream);
      recorder.ondataavailable = (event) => {
        if (event.data.size) segmentChunks.push(event.data);
      };
      recorder.onstop = () => {
        if (streamRef.current !== activeStream) return;
        if (segmentChunks.length) {
          const type = recorder.mimeType || segmentChunks[0].type || "video/webm";
          clipChunksRef.current = [new Blob(segmentChunks, { type })];
        }
        startRecorderRef.current(activeStream);
      };
      recorder.start(1000);
      recorderRef.current = recorder;
      recorderTimerRef.current = window.setTimeout(() => {
        if (recorder.state === "recording") recorder.stop();
      }, 5000);
    } catch {
      recorderRef.current = null;
    }
  };

  const startCamera = useCallback(async () => {
    resetLiveAlerts();
    setCameraStatus("starting");
    setCameraError("");
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot access a camera. Use a secure, up-to-date browser.");
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: { ideal: "user" } },
        audio: false,
      });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) throw new Error("Camera preview could not be initialized.");
      video.srcObject = stream;
      await video.play();
      const vision = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm");
      const modelAssetPath = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
      let landmarker: PoseLandmarker;
      try {
        landmarker = await PoseLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath, delegate: "GPU" },
          runningMode: "VIDEO",
          numPoses: 1,
          outputSegmentationMasks: true,
        });
      } catch {
        landmarker = await PoseLandmarker.createFromOptions(vision, {
          baseOptions: { modelAssetPath, delegate: "CPU" },
          runningMode: "VIDEO",
          numPoses: 1,
          outputSegmentationMasks: true,
        });
      }
      landmarkerRef.current = landmarker;
      const privacyCanvas = canvasRef.current;
      if (!privacyCanvas || typeof privacyCanvas.captureStream !== "function") throw new Error("This browser cannot build the privacy view needed for clip recording.");
      privacyCanvas.width = video.videoWidth; privacyCanvas.height = video.videoHeight;
      const compositor = createPrivacyCompositor(privacyCanvas);
      maskedFramesRef.current = createMaskedFrameRing();
      privacyStreamRef.current = privacyCanvas.captureStream(15);
      const detector = createMovementDetector();
      const regionTracker = createRegionTracker();
      let lastVideoTime = -Infinity;
      setCameraStatus("monitoring");
      startRecorderRef.current(stream);
      // Break-glass: raw video is buffered in memory and only saved (encrypted) around a flag. No-op without a vault.
      startRawEvidence(stream);
      const scheduleFrame = () => {
        if (typeof video.requestVideoFrameCallback === "function") {
          videoFrameRef.current = video.requestVideoFrameCallback((_now, metadata) => render(metadata.mediaTime * 1000));
        } else {
          // Older browsers only expose approximate playback time, not presented-frame time.
          rafRef.current = requestAnimationFrame(() => render(video.currentTime * 1000));
        }
      };
      const render = (timeMs: number) => {
        const canvas = canvasRef.current;
        if (!canvas || !videoRef.current || !landmarkerRef.current) return;
        const videoEl = videoRef.current;
        // Prefer actual presented-frame media timestamps over animation cadence.
        if (videoEl.readyState >= 2 && timeMs !== lastVideoTime) {
          lastVideoTime = timeMs;
          try {
            const result = landmarkerRef.current.detectForVideo(videoEl, performance.now());
            try {
              const masks = (result.segmentationMasks ?? []).map((m) => ({ confidence: m.getAsFloat32Array(), width: m.width, height: m.height }));
              compositor.draw(videoEl, masks, result.landmarks ?? []);
              if (result.landmarks?.length) maskedFramesRef.current?.capture(videoEl, result.landmarks, performance.now());
            } finally { result.close(); }
            const landmarks = result.landmarks?.[0];
            if (landmarks?.length) {
              const active = jointPositions(landmarks);
              const reading = detector.update(active, timeMs);
              const region = regionTracker.update(landmarks, timeMs);
              if (reading) {
                if (Date.now() - lastScoreUpdateRef.current >= 250) {
                  lastScoreUpdateRef.current = Date.now();
                  setMovementScore(reading.score);
                }
                const burst = observeMovement(reading.speed, Date.now());
                if (burst) {
                  const clip = clipChunksRef.current.at(-1);
                  const evidenceId = flagRawEvidence() ?? undefined;
                  const maskedFrames = maskedFramesRef.current?.take() ?? [];
                  const flagged = addEvent({
                    kind: "possible-activity", title: "Movement burst",
                    detail: `Upper-body/hip pose speed ${reading.speed.toFixed(2)} crossed the 1.05 normalized-units/second threshold.${region ? ` ${regionLabel(region)}` : ""} This single burst is enough to request an automatic SMS and email, once armed. This is not confirmed forced entry.`,
                    movementScore: reading.score, speed: reading.speed, region: region ?? undefined,
                    burstId: burst.id,
                    detectorRule: `${MOVEMENT_RULE}; live-burst-quiet1s-singleburst`,
                    evidenceId,
                  }, clip, maskedFrames.at(-1));
                  runAiCheck(flagged.id, maskedFrames);
                  runLabelScores(flagged.id, flagged.burstId, flagged.title, maskedFrames);
                }
              } else { observeMovement(null, Date.now()); setMovementScore(null); }
            } else { detector.update(null, timeMs); regionTracker.update(null, timeMs); observeMovement(null, Date.now()); setMovementScore(null); }
          } catch {
            // Inference failed: still draw the downsampled room so the recorded stream never falls back to raw pixels.
            try { compositor.draw(videoEl, [], []); } catch { compositor.clear(); }
            detector.update(null, timeMs);
            regionTracker.update(null, timeMs);
            observeMovement(null, Date.now());
            setMovementScore(null);
          }
        }
        scheduleFrame();
      };
      scheduleFrame();
    } catch (error) {
      stopRawEvidence();
      const activeStream = streamRef.current;
      streamRef.current = null;
      if (recorderTimerRef.current !== null) window.clearTimeout(recorderTimerRef.current);
      recorderTimerRef.current = null;
      recorderRef.current?.stop();
      recorderRef.current = null;
      activeStream?.getTracks().forEach((track) => track.stop());
      privacyStreamRef.current?.getTracks().forEach((track) => track.stop());
      privacyStreamRef.current = null;
      clipChunksRef.current = [];
      memoryClipsRef.current.clear();
      thumbnailsRef.current.clear();
      landmarkerRef.current?.close();
      landmarkerRef.current = null;
      setCameraStatus("error");
      setCameraError(error instanceof Error ? error.message : "Camera or pose model could not be started.");
    }
  }, [addEvent, observeMovement, resetLiveAlerts, startRawEvidence, stopRawEvidence, flagRawEvidence, runAiCheck, runLabelScores]);

  useEffect(() => () => {
    cancelAnimationFrame(rafRef.current);
    if (videoFrameRef.current !== null) videoRef.current?.cancelVideoFrameCallback(videoFrameRef.current);
    videoFrameRef.current = null;
    const activeStream = streamRef.current;
    streamRef.current = null;
    if (recorderTimerRef.current !== null) window.clearTimeout(recorderTimerRef.current);
    recorderRef.current?.stop();
    activeStream?.getTracks().forEach((track) => track.stop());
    privacyStreamRef.current?.getTracks().forEach((track) => track.stop());
    landmarkerRef.current?.close();
    memoryClipsRef.current.clear();
    thumbnailsRef.current.clear();
    clipChunksRef.current = [];
  }, []);

  const approveEvent = async (event: SecurityEvent) => {
    const clip = memoryClipsRef.current.get(event.id);
    let clipKey: string | undefined;
    if (clip) {
      clipKey = `clip-${event.id}`;
      try { await saveClip(clipKey, clip); memoryClipsRef.current.delete(event.id); }
      catch { setToast("Could not save the clip locally. Event metadata is still available."); clipKey = undefined; }
    }
    saveEvents(eventsRef.current.map((entry) => entry.id === event.id ? { ...entry, status: "approved", approvedAt: new Date().toISOString(), ...(clipKey ? { clipKey } : {}) } : entry));
    setToast(clipKey ? "Approved. Clip saved to this device." : "Event approved. No clip was available to save.");
  };
  const dismissEvent = (event: SecurityEvent) => {
    memoryClipsRef.current.delete(event.id);
    thumbnailsRef.current.delete(event.id);
    saveEvents(eventsRef.current.map((entry) => entry.id === event.id ? { ...entry, status: "dismissed" } : entry));
    setToast("Candidate dismissed.");
  };
  const createManual = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualTitle.trim()) return;
    addEvent({ kind: "manual-review", title: manualTitle.trim(), detail: manualDetail.trim() || "Added by the owner for manual review." });
    setManualTitle(""); setManualDetail(""); setCandidateModal(false);
  };
  const openLocalClip = async (event: SecurityEvent) => {
    if (!event.clipKey) return;
    try {
      const blob = await getClip(event.clipKey);
      if (!blob) { setToast("This approved clip is not available in local storage."); return; }
      setClipUrl(URL.createObjectURL(blob)); setViewingClip(event.id);
    } catch { setToast("Could not open the locally saved clip."); }
  };
  const closeClip = () => { if (clipUrl) URL.revokeObjectURL(clipUrl); setClipUrl(""); setViewingClip(null); };
  const clearSavedClips = async () => {
    if (!confirm("Delete all approved video clips stored in this browser? Event metadata will remain.")) return;
    try {
      const db = await openClipDb();
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction(DB_STORE, "readwrite");
        tx.objectStore(DB_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      db.close();
      saveEvents(eventsRef.current.map((event) => ({ ...event, clipKey: undefined })));
      setToast("Approved clips deleted from this browser.");
    } catch {
      setToast("Saved clips could not be deleted.");
    }
  };
  const login = async (e: React.FormEvent) => {
    e.preventDefault(); setLoginError("");
    unlockAudio(); // a real click, ahead of any possible remote alarm trigger
    try { await auth.login(loginPin); setLoginPin(""); }
    catch (error) { setLoginError(error instanceof Error ? error.message : "Could not sign in."); }
  };
  const saveSmsSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!smsConsent) return;
    try {
      if (liveAlerts.status.armed && !await liveAlerts.configure(null)) {
        setToast("Could not disarm the previous recipient. SMS setup was not changed.");
        return;
      }
      await sms.save({ ...smsForm, consent: true, trialAcknowledged: smsForm.mode === "trial" });
      try { localStorage.setItem("ai-guard.twilio.settings.v1", JSON.stringify(smsForm)); }
      catch { setToast("Twilio settings saved for this session. Browser storage is unavailable."); return; }
      setToast(smsForm.mode === "trial" ? "Trial preset and recipient saved. No SMS sent. Arm trial alerts when ready." : "Twilio sender verified and recipient saved. No SMS sent. Arm automatic SMS when ready.");
    } catch { /* Hook exposes inline error. */ }
  };
  const todayEvents = events.filter((event) => new Date(event.createdAt).toDateString() === new Date().toDateString()).sort((a,b) => a.createdAt.localeCompare(b.createdAt));
  // events is newest-first (see addEvent); the first one with a finished breakdown is the latest.
  const latestAnalyzed = events.find((event) => event.aiCheck?.labelScores);
  const approvedSms = async () => {
    if (!smsEvent || !sms.readiness?.setup) return;
    try {
      await alert.send({ ...sms.readiness.setup, message: sms.readiness.setup.mode === "trial" ? TRIAL_TEMPLATE : `First Guard: ${smsEvent.title}. ${smsEvent.detail}`.slice(0, 320), confirmed: true, trialAcknowledged: sms.readiness.setup.mode === "trial" });
      setSmsEvent(null); setToast("Twilio accepted the SMS request. Delivery is not yet confirmed.");
    } catch { /* Hook exposes inline error. */ }
  };

  if (route === "/gesto/register") return <GestoRegisterPage />;
  if (route === "/gesto/kiosk") return <GestoKioskPage />;

  if (auth.loading && !auth.status) return <div className="login-page"><div className="login-art"><Brand /></div><div className="login-form-wrap"><div className="login-form"><div className="skeleton" style={{ height: 32, width: 220, marginBottom: 16 }} /><div className="skeleton" style={{ height: 13, width: 290, marginBottom: 30 }} /><div className="skeleton" style={{ height: 42, width: "100%" }} /></div></div></div>;
  if (!auth.status) return <main className="login-page"><section className="login-art"><Brand /></section><section className="login-form-wrap"><div className="login-form"><div className="eyebrow">OWNER ACCESS</div><h2>Could not verify access.</h2><p>{auth.error || "The security service did not respond."}</p><button className="btn btn-primary" onClick={() => void auth.refresh()}>Retry</button></div></section></main>;
  if (!auth.status.configured) return <main className="login-page">
    <section className="login-art"><Brand /><div className="login-copy"><div className="eyebrow">OWNER ACCESS REQUIRED</div><h1>Private by default.</h1><p>Set the APP_ACCESS_PIN environment variable for this deployment before using the camera or notification controls.</p></div></section>
    <section className="login-form-wrap"><div className="login-form"><div className="eyebrow">SETUP REQUIRED</div><h2>Owner sign-in is not configured.</h2><p>Add the access PIN as an environment variable for this deployment, then reload this page. The app will remain locked until it is available.</p>{auth.error && <div className="notice error">{auth.error}</div>}<button className="btn btn-primary" onClick={() => void auth.refresh()}>Check again</button></div></section>
  </main>;
  if (!auth.status.authenticated) return <main className="login-page">
    <section className="login-art"><Brand /><div className="login-copy"><div className="eyebrow">PRIVATE BY DESIGN</div><h1>Your place.<br/>Your eyes.</h1><p>Camera frames and pose processing stay in this browser. Sign in to manage owner-only alert settings.</p></div><div className="login-foot">LOCAL CAMERA · HUMAN REVIEW · OWNER CONTROL</div></section>
    <section className="login-form-wrap"><form className="login-form" onSubmit={login}><div className="eyebrow">OWNER ACCESS</div><h2>Welcome back.</h2><p>Enter your access PIN to continue to First Guard.</p><div className="form-field"><label htmlFor="pin">Owner access PIN</label><input id="pin" type="password" inputMode="numeric" autoComplete="current-password" value={loginPin} onChange={(e) => setLoginPin(e.target.value)} required /></div>{loginError && <div className="notice error" role="alert">{loginError}</div>}{auth.error && <div className="notice error" role="alert">{auth.error}<button type="button" className="text-link" onClick={() => void auth.refresh()}>Retry status check</button></div>}<button className="btn btn-primary" type="submit" disabled={!loginPin}>Sign in <ChevronRight size={15}/></button><div className="notice info" style={{marginTop:17}}>Local monitoring and event history remain on this device.</div></form></section>
  </main>;

  const nav: { path: Route; label: string; icon: React.ReactNode }[] = [
    { path: "/", label: "Monitor", icon: <Monitor/> }, { path: "/events", label: "Events", icon: <Activity/> },
    { path: "/summary", label: "Daily digest", icon: <FileText/> }, { path: "/evaluation", label: "Evaluation", icon: <Activity/> },
    { path: "/demo", label: "Demo", icon: <Sparkles/> }, { path: "/gesto", label: "Gesto", icon: <HeartHandshake/> },
    { path: "/settings", label: "Settings", icon: <MoreHorizontal/> },
  ];
  const visibleEvents = events.filter((event) => filter === "all" || event.status === filter).sort((a,b) => b.createdAt.localeCompare(a.createdAt));
  return <div className="app-shell">
    {alarmActive && <div className="alarm-banner" role="alert">
      <Siren /> <strong>Alarm triggered remotely.</strong> It's sounding on this device.
      <button className="btn btn-light btn-small" onClick={() => void stopAlarmNow()}>Stop alarm</button>
    </div>}
    <aside className="sidebar">
      <Brand />
      <div className="nav-label">PROPERTY</div>
      <nav className="nav-list" aria-label="Main navigation">
        {nav.map((item) => <a key={item.path} href={item.path} className={`nav-link ${route === item.path ? "active" : ""}`} aria-current={route === item.path ? "page" : undefined} onClick={(e) => { e.preventDefault(); navigate(item.path); }}>{item.icon}{item.label}</a>)}
      </nav>
      <div className="sidebar-bottom"><div className="local-badge"><strong><span className="pulse-dot"/>{cameraStatus === "monitoring" ? "Monitoring locally" : "Private by default"}</strong><p>Video and pose analysis never leave this browser.</p></div><button className="account-link" onClick={() => auth.status?.authenticated ? void auth.logout().then(() => auth.refresh()) : navigate("/settings")}><span className="account-avatar">OW</span><span style={{flex:1}}>Property owner</span>{auth.status?.authenticated ? <LogOut size={14}/> : <UserRound size={14}/>}</button></div>
    </aside>
    <main className="main">
      <header className="topbar"><div className="breadcrumb">FIRST GUARD / {route === "/" ? "LIVE MONITOR" : route.slice(1).replace("-", " ").toUpperCase()}</div><div className="top-right"><span className="top-date">{new Intl.DateTimeFormat(undefined,{weekday:"short",month:"short",day:"numeric"}).format(new Date())}</span><span className="status-chip"><span className="pulse-dot"/>{cameraStatus === "monitoring" ? "LIVE · LOCAL" : "DEVICE PRIVATE"}</span></div></header>

      {route === "/" && <section className="page">
        <div className="page-heading"><div><div className="eyebrow">AT A GLANCE / PROPERTY FRONT</div><h1>Live monitor</h1><p className="lede">One camera. Processed here, never sent away.</p></div></div>
        <div className="monitor-layout">
          <section className="panel monitor-panel">
            <div className="panel-head"><div className="panel-title"><Camera/> FRONT CAMERA <span className="tag">{cameraStatus === "monitoring" ? "ACTIVE" : cameraStatus === "starting" ? "STARTING" : "STANDBY"}</span></div><span className="mono" style={{fontSize:9,color:"var(--muted)"}}>CAM 01 · THIS DEVICE</span></div>
            <div className="camera-window">
              <video ref={videoRef} className="camera-source" muted playsInline aria-hidden="true" style={{display:cameraStatus === "monitoring" && showRawView ? "block" : "none"}} />
              <canvas ref={canvasRef} className="camera-canvas" aria-label="Local privacy view: blurred room, people replaced by silhouettes and stick figures" style={{display:showRawView ? "none" : "block"}} />
              {cameraStatus !== "monitoring" && <div className="camera-empty">
                <div className="camera-reticle"><b/><div className="camera-icon">{cameraStatus === "error" ? <AlertTriangle/> : <Camera/>}</div></div>
                <h2>{cameraStatus === "starting" ? "Preparing local monitor" : cameraStatus === "error" ? "Camera could not start" : "No signal"}</h2>
                <p>{cameraStatus === "error" ? cameraError : cameraStatus === "starting" ? "Requesting camera access and loading the on-device pose model." : "Start monitoring when you are ready. Your browser will ask for camera permission."}</p>
                {cameraStatus === "error" ? <button className="btn btn-light" onClick={() => void startCamera()}><RefreshCw/> Try again</button> : cameraStatus === "idle" && <button className="btn btn-light" onClick={() => void startCamera()}><Play/> Start local monitor</button>}
              </div>}
              {cameraStatus === "monitoring" && <><div className="camera-overlay-label"><span className="pulse-dot"/> LOCAL POSE VIEW</div><div className="camera-overlay-right">NO RAW IMAGE DISPLAYED</div></>}
            </div>
            <div className="camera-caption"><span><strong>{showRawView ? "Raw camera view" : "Privacy view"}</strong> · {showRawView ? "Visible on this device only" : "Room blurred, people erased to silhouettes, processed on-device"}</span><div style={{display:"flex",gap:14,alignItems:"center"}}>{cameraStatus === "monitoring" && <button className="btn btn-danger btn-small" type="button" onClick={stopCamera}><Square size={12}/> Stop camera</button>}<button className="text-link" type="button" disabled={cameraStatus !== "monitoring"} onClick={() => {
              if (showRawView) setShowRawView(false);
              else if (confirm("Show the raw camera feed on this device? It stays in this browser and is not uploaded.")) setShowRawView(true);
            }}>{showRawView ? "Return to privacy view" : "Reveal raw view"}</button></div></div>
          </section>
          <div className="monitor-side">
            <section className="panel monitor-live">
              <div className="panel-head"><div className="panel-title"><Activity/> LIVE ANALYSIS</div>{latestAnalyzed && <span className="mono" style={{fontSize:9,color:"var(--muted)"}}>{timeLabel(latestAnalyzed.createdAt)}</span>}</div>
              <div className="monitor-live-body">
                {latestAnalyzed?.aiCheck?.labelScores ? (
                  <>
                    {latestAnalyzed.aiCheck.description && <p className="event-ai-caption" style={{marginTop:0}}>“{latestAnalyzed.aiCheck.description}”</p>}
                    <RankedScoreRows labelScores={latestAnalyzed.aiCheck.labelScores}/>
                  </>
                ) : <Empty icon={<Activity/>} title="Waiting for the first flagged movement" text="Once a movement burst is flagged, its live breakdown appears here next to the footage."/>}
              </div>
            </section>
          </div>
        </div>
        <div className="section-row"><h2>Recent activity</h2><a className="text-link" href="/events" onClick={(e)=>{e.preventDefault();navigate("/events");}}>Review event log <ChevronRight size={13}/></a></div>
        <div className="panel">{events.length ? <EventList events={events.slice().sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,4)} thumbnails={thumbnailsRef.current} onApprove={approveEvent} onDismiss={dismissEvent} onSms={setSmsEvent} onOpenClip={openLocalClip} onOpenEvidence={setEvidenceIncident}/> : <Empty icon={<ShieldCheck/>} title="All clear, for now" text="No review candidates have been recorded on this device."/>}</div>
        <div className="summary-strip">
          <Metric title="Today's events" value={String(todayEvents.length)} detail="Stored on this device"/>
          <Metric title="Awaiting clip review" value={String(counts.pending)} detail="SMS does not require clip approval"/>
          <Metric title="Approved clips" value={String(events.filter(e=>e.clipKey).length)} detail="Saved locally in this browser"/>
        </div>
        <div className="disclaimer"><strong>Prototype limits.</strong> Activity cues are experimental: the body-region label (legs/arms/torso) is only a relative-speed estimate, not a trained action classifier, and never a confirmed kick or door-handle attempt. Once armed, a single distinct movement burst triggers automatic SMS, limited to one attempt every five minutes. Clip saving still needs approval. Monitoring pauses off this page or when the tab closes or sleeps. No emergency calls are made.</div>
      </section>}

      {route === "/events" && <section className="page events-page">
        <div className="page-heading"><div><div className="eyebrow">ON THIS DEVICE</div><h1>Event review</h1><p className="lede">Review the metadata locally. Nothing here is a confirmed incident.</p></div><button className="btn btn-primary" onClick={()=>setCandidateModal(true)}><Plus/> Add manual review</button></div>
        <div className="toolbar" style={{marginBottom:14}}>{["all","pending","approved","dismissed"].map(item=><button key={item} className={`filter-btn ${filter===item?"selected":""}`} onClick={()=>setFilter(item)}>{item === "all" ? `All · ${events.length}` : `${item[0].toUpperCase()+item.slice(1)} · ${events.filter(e=>e.status===item).length}`}</button>)}</div>
        <div className="panel">{visibleEvents.length ? <EventList events={visibleEvents} thumbnails={thumbnailsRef.current} onApprove={approveEvent} onDismiss={dismissEvent} onSms={setSmsEvent} onOpenClip={openLocalClip} onOpenEvidence={setEvidenceIncident}/> : <Empty icon={<Activity/>} title={filter==="all"?"No events stored yet":`No ${filter} events`} text={filter==="all"?"Possible activity appears here for your review. You can also add a manual review entry.":"Try another filter to see locally stored event metadata."}/>}</div>
        <div className="disclaimer"><strong>Review, not a verdict.</strong> Pose/movement logic only creates a possible-activity candidate. It cannot establish forced entry, identify objects or people, or infer intent.</div>
      </section>}

      {route === "/summary" && <section className="page">
        <div className="page-heading"><div><div className="eyebrow">LOCAL EVENT METADATA</div><h1>Daily digest</h1><p className="lede">{dateLabel(new Date())} · Derived only from events stored in this browser.</p></div><span className="status-chip"><LockKeyhole size={13}/> ON DEVICE</span></div>
        <div className="digest-grid">
          <section className="digest-hero"><div className="eyebrow">TODAY / {todayEvents.length ? "ACTIVITY LOGGED" : "QUIET LOG"}</div><h2>{todayEvents.length ? `${todayEvents.length} ${todayEvents.length===1?"review candidate":"review candidates"} recorded today.` : "No review candidates logged today."}</h2><p>{todayEvents.length ? "This digest reflects local event metadata only. It is not an assessment of whether an incident occurred." : "No activity candidates have been saved today. An empty log cannot confirm the property is secure."}</p><div className="digest-stat-row"><div className="digest-stat"><b>{todayEvents.length}</b><span>Total today</span></div><div className="digest-stat"><b>{todayEvents.filter(e=>e.status==="pending").length}</b><span>Pending</span></div><div className="digest-stat"><b>{todayEvents.filter(e=>e.status==="approved").length}</b><span>Approved</span></div></div></section>
          <section className="panel digest-card"><h3>Review status</h3><div className="bar-chart">{(["pending","approved","dismissed"] as const).map((status)=>{const n=todayEvents.filter(e=>e.status===status).length;return <div className="chart-line" key={status}><span>{status[0].toUpperCase()+status.slice(1)}</span><div className="chart-track"><span style={{width:`${todayEvents.length?Math.max(n?8:0,n/todayEvents.length*100):0}%`,background:status==="pending"?"var(--amber)":status==="approved"?"var(--forest)":"var(--red)"}}/></div><b className="mono">{n}</b></div>})}</div><div className="notice info">Counts include only events created on this device today. No external activity data is used.</div></section>
        </div>
        <div className="section-row"><h2>Today's timeline</h2><a href="/events" className="text-link" onClick={(e)=>{e.preventDefault();navigate("/events");}}>Open all events <ChevronRight size={13}/></a></div>
        <section className="panel digest-activity">{todayEvents.length ? todayEvents.map(event=><div key={event.id} className="activity-item"><span className="activity-time">{timeLabel(event.createdAt)}</span><div><strong>{event.title} <span className={`tag ${event.status}`}>{event.status}</span></strong><p>{event.detail}</p></div></div>) : <Empty icon={<Clock3/>} title="Nothing recorded today" text="New locally generated candidates will appear here once the monitor is running."/>}</section>
        <div className="disclaimer"><strong>This digest is a log, not a security conclusion.</strong> A possible-activity candidate may be a false positive. No alerts are automatically sent from this page.</div>
      </section>}

      {route === "/evaluation" && <EvaluationPage />}
      {route === "/demo" && <DemoPage />}
      {route === "/gesto" && <GestoPage />}
      {route === "/gesto/donors" && <GestoDonorsPage />}
      {route === "/settings" && <section className="page">
        <div className="page-heading"><div><div className="eyebrow">OWNER CONTROL</div><h1>Settings</h1><p className="lede">Privacy, camera access, and automatic single-burst SMS alerts.</p></div>{auth.status?.authenticated && <button className="btn btn-quiet" onClick={()=>void auth.logout().then(()=>auth.refresh())}><LogOut/> Sign out</button>}</div>
        <AutoAlertPanel alerts={liveAlerts} settings={smsForm} cameraStatus={cameraStatus} />
        <div className="settings-grid">
          <section className="panel settings-card"><div className="panel-title" style={{marginBottom:8}}><Fingerprint/> PRIVACY & CAMERA</div><p>Browser-only processing is the default. Camera access is granted only after you press start.</p><div className="setting-row"><div><strong>Camera permission</strong><span>{cameraStatus==="monitoring"?"Camera active in this browser":cameraStatus==="error"?"Camera could not start":"Not requested until you start monitoring"}</span></div><span className="tag">{cameraStatus==="monitoring"?"ACTIVE":"LOCAL"}</span></div><div className="setting-row"><div><strong>Pose processing</strong><span>MediaPipe model runs inside this browser session.</span></div><span className="tag">ON DEVICE</span></div><div className="setting-row"><div><strong>Unapproved clips</strong><span>Held in memory only; discarded when monitoring ends.</span></div><span className="tag">MEMORY</span></div><div className="setting-row"><div><strong>Approved clips</strong><span>Saved in this browser's IndexedDB only.</span></div><button className="btn btn-danger btn-small" onClick={()=>void clearSavedClips()}><Trash2/> Delete clips</button></div><div className="setting-row"><div><strong>Event metadata</strong><span>Stored in this browser's localStorage.</span></div><button className="btn btn-danger btn-small" onClick={()=>{if(confirm("Delete all locally stored event metadata? Saved clips are not deleted.")){memoryClipsRef.current.clear();thumbnailsRef.current.clear();saveEvents([]);setToast("Local event metadata deleted.");}}}><Trash2/> Clear events</button></div></section>
          <EvidenceVaultCard evidence={rawEvidence} cameraActive={cameraStatus === "monitoring"} />
          <TwilioSetupCard settings={smsForm} onChange={setSmsForm} onSave={saveSmsSetup} consent={smsConsent} onConsent={setSmsConsent} setup={sms} />
          <section className="panel settings-card"><div className="panel-title" style={{marginBottom:8}}><Radio/> CAMERA CONNECTION</div><p>Camera-side audio is intentionally not simulated.</p><div className="setting-row"><div><strong>Intercom / talk-through</strong><span>Unavailable until a compatible camera-side speaker is paired.</span></div><span className="tag">UNAVAILABLE</span></div><div className="notice info">First Guard does not access a microphone or transmit audio.</div></section>
          <section className="panel settings-card"><div className="panel-title" style={{marginBottom:8}}><ShieldCheck/> OWNER ACCESS</div><p>Local camera monitoring remains private to this browser. Twilio actions use the owner-protected server; Twilio credentials never reach the browser.</p><div className="setting-row"><div><strong>Owner status</strong><span>{auth.status?.authenticated?"Signed in":"Not signed in"}</span></div>{auth.status?.authenticated?<span className="tag approved">VERIFIED</span>:<button className="btn btn-light btn-small" onClick={()=>navigate("/")}>Sign in</button>}</div>{auth.error && <div className="notice error">{auth.error} <button className="text-link" onClick={()=>void auth.refresh()}>Retry</button></div>}</section>
        </div>
        <div className="disclaimer"><strong>Local means local.</strong> Camera frames, pose landmarks, and event clips are not uploaded. Sender verification and SMS alerts use Twilio. The browser must remain open on Monitor; this MVP does not run in the background. Automatic arming lasts for this signed-in browser session.</div>
      </section>}
    </main>
    {candidateModal && <div className="modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setCandidateModal(false);}}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="manual-title"><div className="modal-head"><div><h2 id="manual-title">Add manual review</h2><p>Create a local metadata entry. No clip or alert is created.</p></div><button className="icon-btn" aria-label="Close dialog" onClick={()=>setCandidateModal(false)}><X/></button></div><form onSubmit={createManual}><div className="form-field"><label htmlFor="manual-title-field">Entry title</label><input id="manual-title-field" autoFocus value={manualTitle} onChange={e=>setManualTitle(e.target.value)} placeholder="For example, check side gate" required maxLength={90}/></div><div className="form-field"><label htmlFor="manual-detail">Notes</label><textarea id="manual-detail" value={manualDetail} onChange={e=>setManualDetail(e.target.value)} placeholder="Optional note for your own review" maxLength={300}/></div><div className="modal-actions"><button type="button" className="btn btn-quiet" onClick={()=>setCandidateModal(false)}>Cancel</button><button className="btn btn-primary" disabled={!manualTitle.trim()}>Add to local log</button></div></form></section></div>}
    {smsEvent && <div className="modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)setSmsEvent(null);}}>
      <section className="modal" role="dialog" aria-modal="true" aria-labelledby="sms-preview">
        <div className="modal-head"><div><div className="eyebrow">OWNER CONFIRMATION</div>
          <h2 id="sms-preview">{sms.readiness?.setup?.mode === "trial" ? "Confirm trial preset SMS" : "Inspect SMS before sending"}</h2>
          <p>This sends an actual external SMS through Twilio to the saved recipient.</p></div>
          <button className="icon-btn" aria-label="Close dialog" onClick={()=>setSmsEvent(null)}><X/></button></div>
        <div className="notice info">Event: <strong>{smsEvent.title}</strong><br/>
          From: <strong>{sms.readiness?.setup?.mode === "trial" ? "Twilio-provided trial sender" : sms.readiness?.setup?.from || "No sender saved"}</strong><br/>
          Recipient: <strong>{sms.readiness?.setup?.phone || "No recipient saved"}</strong></div>
        <div className="form-field"><label htmlFor="sms-message">{sms.readiness?.setup?.mode === "trial" ? "Trial preset information — not literal SMS wording" : "Message preview"}</label>
          <textarea id="sms-message" readOnly value={sms.readiness?.setup?.mode === "trial" ? TRIAL_MESSAGE_PREVIEW : `First Guard: ${smsEvent.title}. ${smsEvent.detail}`.slice(0,320)}/></div>
        {alert.error&&<div className="notice error" role="alert">{alert.error}</div>}
        <div className="notice error">Sending cannot be undone and consumes trial allowance or incurs Twilio charges. This manual message is separate from armed automatic alerts. First Guard will not call emergency services.</div>
        {sms.readiness?.setup?.mode === "trial" && <p>By confirming, you acknowledge that you verified this US recipient and previewed the sms_internal_alerts preset in Twilio. The SMS will not contain this event’s details.</p>}
        <div className="modal-actions"><button className="btn btn-quiet" onClick={()=>setSmsEvent(null)}>Not now</button>
          <button className="btn btn-primary" disabled={alert.loading||!sms.readiness?.setup} onClick={()=>void approvedSms()}>{alert.loading?"Sending…":sms.readiness?.setup?.mode === "trial" ? "Confirm and send trial preset" : "Confirm and send SMS"}</button></div>
      </section></div>}
    {viewingClip && <div className="modal-backdrop" role="presentation" onMouseDown={e=>{if(e.target===e.currentTarget)closeClip();}}><section className="modal" role="dialog" aria-modal="true" aria-labelledby="clip-title"><div className="modal-head"><div><h2 id="clip-title">Approved local clip</h2><p>This clip is stored in this browser only.</p></div><button className="icon-btn" aria-label="Close clip" onClick={closeClip}><X/></button></div><video controls autoPlay src={clipUrl} style={{width:"100%",borderRadius:4,background:"#040d0b"}}/><div className="modal-actions"><a className="btn btn-light" href={clipUrl} download={`ai-guard-${viewingClip}.webm`}><ArrowDownToLine/> Download local copy</a><button className="btn btn-quiet" onClick={closeClip}>Close</button></div></section></div>}
    {evidenceIncident && <EvidenceUnlockModal evidence={rawEvidence} incidentId={evidenceIncident} onClose={()=>setEvidenceIncident(null)} />}
    {toast&&<div role="status" aria-live="polite" style={{position:"fixed",right:18,bottom:85,zIndex:30,background:"var(--card-raised)",border:"1px solid var(--line)",color:"var(--ink)",padding:"12px 16px",borderRadius:4,fontSize:11,boxShadow:"0 8px 24px #00000070"}}>{toast}</div>}
  </div>;
}

function Brand() {
  return <div className="brand"><div className="brand-mark"><ShieldCheck size={19}/></div><div><div className="brand-name">First Guard</div><div className="brand-sub">LOCAL SECURITY</div></div></div>;
}
function Metric({title,value,detail}:{title:string;value:string;detail:string}) {
  return <div className="panel metric-card"><div className="metric-title">{title}</div><div className="metric-value">{value}</div><div className="metric-detail">{detail}</div></div>;
}
function Empty({icon,title,text}:{icon:React.ReactNode;title:string;text:string}) {
  return <div className="empty-state"><div className="empty-icon">{icon}</div><strong>{title}</strong><p>{text}</p></div>;
}
const SIGNAL_TEXT: Record<string, string> = { holding_tool: "holding a tool", prying_lock: "prying at lock", kicking_door: "kicking door", breaking_glass: "breaking glass", pouring_liquid: "pouring liquid", weapon_visible: "possible weapon" };
function AiCheckTag({check}:{check:AiCheck}) {
  const secs = check.elapsedMs !== undefined ? ` · ${(check.elapsedMs/1000).toFixed(1)}s` : "";
  const label = check.status === "pending" ? "SECOND CHECK RUNNING…" : check.status === "ok" ? (check.signals?.length ? `SECOND CHECK: POSSIBLE ${check.signals.map((s) => SIGNAL_TEXT[s] ?? s).join(", ").toUpperCase()} (${check.confidence?.toUpperCase()})` : "SECOND CHECK: NOTHING SEEN") : check.status === "timeout" ? "SECOND CHECK TIMED OUT" : check.status === "off" ? "SECOND CHECK OFF" : check.status === "no-frames" ? "SECOND CHECK: NO MASKED FRAMES" : `SECOND CHECK FAILED${check.error ? `: ${check.error}` : ""}`;
  const title = [check.description, check.objectsInHands?.length ? `In hands: ${check.objectsInHands.join(", ")}` : "", check.error, check.followUp ? `Follow-up SMS: ${check.followUp.status}${check.followUp.error ? ` (${check.followUp.error})` : ""}` : "", check.model].filter(Boolean).join(" · ");
  return <span className={`tag ${check.status === "ok" && check.signals?.length ? "pending" : ""}`} title={title}>{label}{secs}</span>;
}
const RANK_ROW_HEIGHT = 30;
function RankedScoreRows({labelScores}:{labelScores: NonNullable<AiCheck["labelScores"]>}) {
  const ranked = rankScores("intrusion", labelScores.scores);
  const top = ranked[0];
  return (
    <div className="event-rank-wrap">
      <div className="event-rank-head">FULL BREAKDOWN · INTRUSION SIGNALS <span className="mono">{labelScores.elapsedMs}MS</span></div>
      <div className="event-rank-list" style={{height: ranked.length * RANK_ROW_HEIGHT}}>
        {ranked.map((entry, index) => (
          <div key={entry.key} className={`event-rank-row${entry.key === top.key ? (top.alert ? " alert" : " top") : ""}`}
            style={{transform: `translateY(${index * RANK_ROW_HEIGHT}px)`}}>
            <span className="event-rank-pct mono">{(entry.score * 100).toFixed(1)}%</span>
            <span className="event-rank-title">{entry.title.toUpperCase()}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
function EventList({events,thumbnails,onApprove,onDismiss,onSms,onOpenClip,onOpenEvidence}:{events:SecurityEvent[];thumbnails:Map<string,string>;onApprove:(event:SecurityEvent)=>void;onDismiss:(event:SecurityEvent)=>void;onSms:(event:SecurityEvent)=>void;onOpenClip:(event:SecurityEvent)=>void;onOpenEvidence:(incidentId:string)=>void}) {
  return <div className="event-list">{events.map(event=>{const thumbnail=thumbnails.get(event.id);return <article className="event-row" key={event.id}>
    <div className={`event-mark ${event.kind==="possible-activity"?"alert":""}`}>{event.kind==="possible-activity"?<Zap/>:<FileText/>}</div>
    <div className="event-copy"><div className="event-title-line"><strong>{event.title}</strong><span className="event-time">{timeLabel(event.createdAt)} · {new Intl.DateTimeFormat(undefined,{month:"short",day:"numeric"}).format(new Date(event.createdAt))}</span></div>
      {thumbnail&&<img className="event-thumbnail" src={`data:image/jpeg;base64,${thumbnail}`} alt="Face-masked frame from the moment of the flag" width={160} height={90}/>}
      {event.aiCheck?.description&&<p className="event-ai-caption">“{event.aiCheck.description}”{event.aiCheck.objectsInHands?.length?` In hands: ${event.aiCheck.objectsInHands.join(", ")}.`:""}</p>}
      {event.aiCheck?.labelScores&&<RankedScoreRows labelScores={event.aiCheck.labelScores}/>}
      <p>{event.detail}</p><div style={{display:"flex",gap:7,alignItems:"center",flexWrap:"wrap",marginTop:8}}><span className={`tag ${event.status}`}>Clip review: {event.status}</span>{event.movementScore!==undefined&&<span className="tag">MOVEMENT CUE {Math.round(event.movementScore*100)}%</span>}{event.region&&<span className="tag">{event.region.toUpperCase().replace("-"," ")} MOVEMENT</span>}{event.emailAlert&&<span className={`tag ${event.emailAlert.status === "sent" ? "approved" : "pending"}`} title={event.emailAlert.error}>EMAIL {event.emailAlert.status.toUpperCase()}</span>}{event.smsStatus&&<span className={`tag ${event.smsStatus === "queued" ? "approved" : "pending"}`}>{event.smsMode === "trial" ? "TRIAL PRESET SMS" : "SMS"} {event.smsStatus}{event.smsStatus === "queued" ? " · delivery unconfirmed" : ""}</span>}{event.clipKey&&<button className="text-link" onClick={()=>onOpenClip(event)}><Video size={12}/> View approved clip</button>}{event.aiCheck&&<AiCheckTag check={event.aiCheck}/>}{event.evidenceId&&(Date.now()-new Date(event.createdAt).getTime()<24*3600_000?<button className="text-link" onClick={()=>onOpenEvidence(event.evidenceId!)}><LockKeyhole size={12}/> Unlock raw evidence</button>:<span className="tag">RAW EVIDENCE EXPIRED</span>)}{event.status==="approved"&&<button className="text-link" onClick={()=>onSms(event)}><MessageSquare size={12}/> Send another SMS manually</button>}</div>
      {event.smsError&&<p role="status">{event.smsError}</p>}
      {event.status==="pending"&&<div className="event-review" style={{marginTop:10}}><button className="btn btn-light btn-small" onClick={()=>onApprove(event)}><Check/> {event.kind === "manual-review" ? "Mark reviewed" : "Approve clip saving"}</button><button className="btn btn-quiet btn-small" onClick={()=>onDismiss(event)}><X/> Dismiss clip</button></div>}
    </div>
  </article>;})}</div>;
}
