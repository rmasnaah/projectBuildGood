import { useEffect, useRef, useState } from "react";
import { FilesetResolver, PoseLandmarker } from "@mediapipe/tasks-vision";
import { AlertTriangle, Play, Square } from "lucide-react";
import { labelApi } from "../api";
import { createMovementDetector, jointPositions, MOVEMENT_THRESHOLD } from "../evaluation/movement";
import { estimateCostUsd, LABEL_SETS, rankScores } from "../evaluation/labels";
import { drawBoxLabel, drawSkeleton, poseBoundingBox } from "./pose-draw";

const ROW_HEIGHT = 34; // px; keep in sync with .demo-rank-row height in demo.css

function formatElapsed(ms: number): string {
  const totalCentis = Math.max(0, Math.round(ms / 10));
  const minutes = Math.floor(totalCentis / 6000);
  const seconds = Math.floor((totalCentis % 6000) / 100);
  const centis = totalCentis % 100;
  return `${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(centis).padStart(2, "0")}`;
}

/** Below this speed, call it "Standing / still"; above MOVEMENT_THRESHOLD, "Fast movement";
 * in between, "Walking / moving". Heuristic labels for a live demo readout, not the detector's
 * own flagging logic (that still only cares about MOVEMENT_THRESHOLD). */
const WALK_THRESHOLD = 0.3;
const AI_INTERVAL_MS = 3_500;

export default function LiveDemo() {
  const [consent, setConsent] = useState(false);
  const [status, setStatus] = useState<"idle" | "starting" | "running" | "error">("idle");
  const [error, setError] = useState("");
  const [activityLabel, setActivityLabel] = useState("No person detected");
  const [aiPanel, setAiPanel] = useState<{ description: string; scores: Record<string, number>; at: number; elapsedMs: number } | null>(null);
  const [aiBusy, setAiBusy] = useState(false);
  const [callCount, setCallCount] = useState(0);
  const [estCostUsd, setEstCostUsd] = useState(0);
  const [changeNote, setChangeNote] = useState("");
  const [elapsedMs, setElapsedMs] = useState(0);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const landmarkerRef = useRef<PoseLandmarker | null>(null);
  const rafRef = useRef<number>(0);
  const sessionStartRef = useRef(0);
  const clockTimerRef = useRef<number | null>(null);
  const prevTopKeyRef = useRef<string | null>(null);
  const lastAiAtRef = useRef(0);
  const aiBusyRef = useRef(false);

  const stop = () => {
    cancelAnimationFrame(rafRef.current);
    landmarkerRef.current?.close();
    landmarkerRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    if (clockTimerRef.current !== null) { window.clearInterval(clockTimerRef.current); clockTimerRef.current = null; }
    setStatus("idle");
    setActivityLabel("No person detected");
    setAiPanel(null);
    setCallCount(0);
    setEstCostUsd(0);
    setChangeNote("");
    setElapsedMs(0);
    prevTopKeyRef.current = null;
    const canvas = canvasRef.current;
    if (canvas) canvas.getContext("2d")?.clearRect(0, 0, canvas.width, canvas.height);
  };

  useEffect(() => () => stop(), []);

  const start = async () => {
    if (!consent) return;
    setStatus("starting"); setError("");
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot access a camera.");
      const stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) throw new Error("Video preview could not be initialized.");
      video.srcObject = stream;
      await video.play();
      const vision = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.35/wasm");
      const modelAssetPath = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
      let landmarker: PoseLandmarker;
      try {
        landmarker = await PoseLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath, delegate: "GPU" }, runningMode: "VIDEO", numPoses: 1 });
      } catch {
        landmarker = await PoseLandmarker.createFromOptions(vision, { baseOptions: { modelAssetPath, delegate: "CPU" }, runningMode: "VIDEO", numPoses: 1 });
      }
      landmarkerRef.current = landmarker;
      const canvas = canvasRef.current;
      if (!canvas) throw new Error("This browser cannot draw the overlay.");
      canvas.width = video.videoWidth; canvas.height = video.videoHeight;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("This browser cannot draw the overlay.");
      setStatus("running");
      sessionStartRef.current = performance.now();
      clockTimerRef.current = window.setInterval(() => setElapsedMs(performance.now() - sessionStartRef.current), 100);
      const detector = createMovementDetector();

      const maybeRunAi = () => {
        const now = performance.now();
        if (aiBusyRef.current || now - lastAiAtRef.current < AI_INTERVAL_MS) return;
        lastAiAtRef.current = now;
        aiBusyRef.current = true; setAiBusy(true);
        const dataUrl = canvas.toDataURL("image/jpeg", 0.7);
        const jpeg = dataUrl.slice(dataUrl.indexOf(",") + 1);
        void labelApi.classify({ checkId: crypto.randomUUID(), frames: [jpeg], labelSet: "activity" })
          .then((outcome) => {
            if (outcome.status !== "ok") return;
            setCallCount((n) => n + 1);
            setEstCostUsd((c) => c + estimateCostUsd(1));
            const newTop = rankScores("activity", outcome.scores)[0];
            setChangeNote(prevTopKeyRef.current === null || prevTopKeyRef.current === newTop.key
              ? "NO CLEAR CHANGE" : `${newTop.title.toUpperCase()} DETECTED`);
            prevTopKeyRef.current = newTop.key;
            setAiPanel({ description: outcome.description, scores: outcome.scores, at: Date.now(), elapsedMs: outcome.elapsedMs });
          })
          .catch(() => undefined)
          .finally(() => { aiBusyRef.current = false; setAiBusy(false); });
      };

      const render = () => {
        const videoEl = videoRef.current;
        if (!videoEl || !landmarkerRef.current) return;
        if (videoEl.readyState >= 2) {
          try {
            const result = landmarkerRef.current.detectForVideo(videoEl, performance.now());
            try {
              ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
              const landmarks = result.landmarks?.[0];
              if (landmarks?.length) {
                drawSkeleton(ctx, landmarks, canvas.width, canvas.height);
                const box = poseBoundingBox(landmarks, canvas.width, canvas.height);
                if (box) drawBoxLabel(ctx, box, "Person 1");
                const active = jointPositions(landmarks);
                const reading = detector.update(active, performance.now());
                if (reading) {
                  setActivityLabel(reading.speed > MOVEMENT_THRESHOLD ? "Fast movement" : reading.speed > WALK_THRESHOLD ? "Walking / moving" : "Standing / still");
                }
              } else {
                detector.update(null, performance.now());
                setActivityLabel("No person detected");
              }
              // Independent of whether the local pose model found anyone this frame: it can
              // miss a real person under difficult lighting (confirmed on real low-light
              // footage) in a way Gemini's own classifier does not. The AI read runs on its
              // own timer regardless, and reports "no_person" itself when that's genuinely true.
              maybeRunAi();
            } finally { result.close(); }
          } catch {
            try { ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height); } catch { /* frame unavailable */ }
            maybeRunAi();
          }
        }
        rafRef.current = requestAnimationFrame(render);
      };
      render();
    } catch (err) {
      stop();
      setStatus("error");
      setError(err instanceof Error ? err.message : "Camera or pose model could not be started.");
    }
  };

  const ranked = aiPanel ? rankScores("activity", aiPanel.scores) : null;
  const top = ranked?.[0];

  return (
    <div className="demo-live">
      {status === "idle" && (
        <div className="demo-live-start">
          <label className="demo-consent">
            <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
            I understand this demo mode shows the real, unmasked camera feed and periodically sends frames to Gemini — a deliberate departure from the app's normal privacy design (used on the Monitor page), for presentation purposes only.
          </label>
          <button type="button" className="demo-btn primary" disabled={!consent} onClick={() => void start()}><Play size={14} /> Start live demo</button>
        </div>
      )}
      {status !== "idle" && (
        <div className="demo-live-active">
          <div className="demo-video-pane">
            <video ref={videoRef} muted playsInline className="demo-video" style={{ display: "none" }} />
            <canvas ref={canvasRef} className="demo-video" />
            <div className="demo-live-badge"><AlertTriangle size={12} /> DEMO MODE · UNMASKED FEED</div>
            <button type="button" className="demo-btn danger demo-live-stop" onClick={stop}><Square size={14} /> Stop</button>
          </div>
          <div className="demo-live-side">
            <div className="demo-activity-tag">{activityLabel}</div>
            {error && <p className="demo-error">{error}</p>}
            <div className="demo-ai-panel">
              <div className="demo-ai-panel-head">AI READ · {LABEL_SETS.activity.title}</div>
              <p className="demo-card-desc">{aiBusy ? "Reviewing footage…" : aiPanel ? aiPanel.description : "Waiting for the first read…"}</p>
              <div className="demo-rank-stats">
                <div><span>TIME</span><strong className="mono">{(elapsedMs / 1000).toFixed(0).padStart(3, "0")} S</strong></div>
                <div><span>FRAMES</span><strong className="mono">{String(callCount).padStart(4, "0")}</strong></div>
                <div><span>EST. COST / USD</span><strong className="mono">${estCostUsd.toFixed(6)}</strong></div>
              </div>
              {ranked && (
                <div className="demo-rank-list" style={{ height: ranked.length * ROW_HEIGHT }}>
                  {ranked.map((entry, index) => (
                    <div key={entry.key} className={`demo-rank-row${entry.key === top!.key ? (top!.alert ? " alert" : " top") : ""}`}
                      style={{ transform: `translateY(${index * ROW_HEIGHT}px)` }}>
                      <span className="demo-rank-pct mono">{(entry.score * 100).toFixed(1)}%</span>
                      <span className="demo-rank-title">{entry.title.toUpperCase()}</span>
                    </div>
                  ))}
                </div>
              )}
              {aiPanel && <div className="demo-rank-footer mono">{aiBusy ? "REVIEWING FOOTAGE…" : `${changeNote} / ${aiPanel.elapsedMs} MS`}<span>{formatElapsed(elapsedMs)}</span></div>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
