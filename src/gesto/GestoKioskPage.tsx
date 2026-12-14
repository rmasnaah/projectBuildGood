import { useCallback, useEffect, useRef, useState } from "react";
import { CheckCircle2, Heart, HeartHandshake, QrCode, ScanLine } from "lucide-react";
import { gestoKioskApi, type GestoKioskDonor, type LaunchGoodCampaign } from "../api";
import { drawHandSkeleton, loadHandLandmarker, normalizeLandmarks, templateDistance } from "./handGesture";
import { playThankYouChime, unlockAudio } from "./chime";
import type { HandLandmarker } from "@mediapipe/tasks-vision";
import "./gesto.css";

type Step = "start" | "scanning" | "found" | "identified" | "matching" | "charging" | "thanks" | "declined" | "unsupported";

const MATCH_DISTANCE = 1.5;
const MATCH_HOLD_MS = 2_000; // how long the gesture must be held steadily before it's confirmed
const MATCH_TIMEOUT_MS = 60_000;
const THANK_YOU_LINES = [
  "Thank you for making the world a better place, {name}.",
  "That's generosity in motion, {name}.",
  "{name}, your gift just inspired someone watching.",
  "Beautiful gesture, {name}, thank you.",
  "{name}, that's what showing up looks like.",
];

type BarcodeDetectorWindow = Window & {
  BarcodeDetector?: new (options: { formats: string[] }) => { detect: (source: CanvasImageSource) => Promise<{ rawValue: string }[]> };
};

const firstName = (name: string) => name.trim().split(/\s+/)[0] || name;

export default function GestoKioskPage() {
  const [step, setStep] = useState<Step>("start");
  const [campaign, setCampaign] = useState<LaunchGoodCampaign | null>(null);
  const [ledger, setLedger] = useState<{ count: number; totalCents: number } | null>(null);
  const [donor, setDonor] = useState<GestoKioskDonor | null>(null);
  const [donorId, setDonorId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [scanNotice, setScanNotice] = useState("");
  const [matchProgress, setMatchProgress] = useState(0);

  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef<number>(0);
  const landmarkerRef = useRef<HandLandmarker | null>(null);
  const landmarkerPromiseRef = useRef<Promise<HandLandmarker> | null>(null);
  const stepRef = useRef<Step>("scanning");
  stepRef.current = step;

  const refreshLedger = useCallback(() => {
    void gestoKioskApi.ledgerSummary().then(setLedger).catch(() => undefined);
  }, []);

  useEffect(() => {
    void gestoKioskApi.campaign().then((r) => setCampaign(r.campaign)).catch(() => undefined);
    refreshLedger();
    // Polls continuously so the tally reflects gifts from any other kiosk
    // device too, not just this one's own completions.
    const interval = window.setInterval(refreshLedger, 10_000);
    return () => window.clearInterval(interval);
  }, [refreshLedger]);

  // One camera stream, and one loaded hand-tracking model, for the whole kiosk
  // session -- reused across every donor's gesture attempt. Loading the model
  // fresh per attempt (as this used to) ate several real seconds out of each
  // person's match window before they even had a chance to start.
  useEffect(() => {
    let cancelled = false;
    landmarkerPromiseRef.current = loadHandLandmarker().then((landmarker) => {
      if (cancelled) { landmarker.close(); throw new Error("unmounted"); }
      landmarkerRef.current = landmarker;
      return landmarker;
    });
    landmarkerPromiseRef.current.catch(() => undefined);
    (async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) { setStep("unsupported"); return; }
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
        if (cancelled) { stream.getTracks().forEach((t) => t.stop()); return; }
        streamRef.current = stream;
        const video = videoRef.current;
        if (video) { video.srcObject = stream; await video.play(); }
      } catch {
        setStep("unsupported");
      }
    })();
    return () => {
      cancelled = true;
      streamRef.current?.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
      landmarkerRef.current?.close();
      landmarkerRef.current = null;
      cancelAnimationFrame(rafRef.current);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const resetToScanning = useCallback(() => {
    setDonor(null);
    setDonorId(null);
    setMessage("");
    setScanNotice("");
    setMatchProgress(0);
    setStep("scanning");
    refreshLedger();
  }, [refreshLedger]);

  // QR scanning loop. The camera feed is read only for decoding -- it is never drawn to screen.
  useEffect(() => {
    if (step !== "scanning") return;
    const canvas = canvasRef.current;
    if (canvas) drawHandSkeleton(canvas, null);
    const barcodeWindow = window as BarcodeDetectorWindow;
    if (!barcodeWindow.BarcodeDetector) { setStep("unsupported"); return; }
    const detector = new barcodeWindow.BarcodeDetector({ formats: ["qr_code"] });
    let stopped = false;
    const tick = async () => {
      if (stopped) return;
      const video = videoRef.current;
      if (video && video.readyState >= 2) {
        try {
          const codes = await detector.detect(video);
          if (codes.length && !stopped) {
            const id = codes[0].rawValue.trim();
            stopped = true;
            setStep("found");
            try {
              const result = await gestoKioskApi.donor(id);
              setDonor(result);
              setDonorId(id);
              setStep("identified");
            } catch {
              // Re-entering "scanning" re-runs this effect fresh (it's a dependency), restarting the loop.
              setScanNotice("QR code not recognized. Try again.");
              setStep("scanning");
            }
            return;
          }
        } catch { /* a failed detect attempt just retries on the next tick */ }
      }
      timerRef.current = window.setTimeout(tick, 350);
    };
    void tick();
    return () => {
      stopped = true;
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [step]);

  // "Hi, {name}!" pause before gesture matching begins.
  useEffect(() => {
    if (step !== "identified") return;
    const timer = window.setTimeout(() => setStep("matching"), 1400);
    return () => window.clearTimeout(timer);
  }, [step]);

  // Gesture matching loop. Reuses the one hand-tracking model loaded on mount
  // (see above) -- the match window starts only once it's actually ready, so
  // model load time never silently shortens the time someone has to gesture.
  useEffect(() => {
    if (step !== "matching" || !donor) return;
    let cancelled = false;
    let holdStart: number | null = null;
    let deadline = Infinity;
    (async () => {
      landmarkerRef.current = await (landmarkerPromiseRef.current ?? (landmarkerPromiseRef.current = loadHandLandmarker()));
      if (cancelled) return;
      deadline = Date.now() + MATCH_TIMEOUT_MS;
      let lastTime = -Infinity;
      const render = () => {
        if (cancelled) return;
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (video && canvas && landmarkerRef.current && video.readyState >= 2) {
          if (canvas.width !== video.videoWidth && video.videoWidth) { canvas.width = video.videoWidth; canvas.height = video.videoHeight; }
          const now = performance.now();
          if (now !== lastTime) {
            lastTime = now;
            const result = landmarkerRef.current.detectForVideo(video, now);
            const landmarks = result.landmarks?.[0] ?? null;
            // Only the hand skeleton is ever rendered here; the raw camera image never is.
            drawHandSkeleton(canvas, landmarks);
            const distance = landmarks ? templateDistance(normalizeLandmarks(landmarks), donor.gestureTemplate) : null;
            const matching = distance !== null && distance < MATCH_DISTANCE;
            if (!matching) {
              holdStart = null;
              setMatchProgress(0);
            } else {
              if (holdStart === null) holdStart = now;
              const held = now - holdStart;
              setMatchProgress(Math.min(100, Math.round((held / MATCH_HOLD_MS) * 100)));
              if (held >= MATCH_HOLD_MS) { cancelled = true; setStep("charging"); return; }
            }
          }
        }
        if (Date.now() > deadline) { cancelled = true; setScanNotice("Gesture not recognized. Hold it steady and try again."); setStep("scanning"); return; }
        rafRef.current = requestAnimationFrame(render);
      };
      rafRef.current = requestAnimationFrame(render);
    })();
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafRef.current);
      // The landmarker itself is shared across attempts and closed only on
      // full unmount (see the mount effect above), not per match attempt.
    };
  }, [step, donor]);

  // Charging.
  useEffect(() => {
    if (step !== "charging" || !donorId) return;
    let cancelled = false;
    void gestoKioskApi.charge(donorId).then((result) => {
      if (cancelled) return;
      if (result.status === "approved") {
        setMessage(THANK_YOU_LINES[Math.floor(Math.random() * THANK_YOU_LINES.length)].replace("{name}", firstName(result.name ?? donor?.name ?? "friend")));
        playThankYouChime();
        setStep("thanks");
      } else {
        setMessage(result.error || "The charge could not be completed.");
        setStep("declined");
      }
    }).catch((error) => {
      if (cancelled) return;
      setMessage(error instanceof Error ? error.message : "The charge could not be completed.");
      setStep("declined");
    });
    return () => { cancelled = true; };
  }, [step, donorId, donor]);

  // Auto-reset after a result is shown.
  useEffect(() => {
    if (step !== "thanks" && step !== "declined") return;
    const timer = window.setTimeout(resetToScanning, 5000);
    return () => window.clearTimeout(timer);
  }, [step, resetToScanning]);

  return (
    <main className="gesto-kiosk">
      <div className="gesto-kiosk-campaign">
        {campaign ? (
          <>
            <strong>{campaign.title}</strong>
            <div className="movement-bar"><span style={{ width: `${Math.min(100, campaign.fundedPercentage)}%` }} /></div>
          </>
        ) : <strong>Gesto</strong>}
        {ledger && ledger.count > 0 && <span className="gesto-kiosk-tally"><HeartHandshake size={14} /> {ledger.count} gift{ledger.count === 1 ? "" : "s"} today</span>}
      </div>

      <div className="gesto-kiosk-camera">
        <video ref={videoRef} className="gesto-camera-video" style={{ display: "none" }} muted playsInline />
        <canvas ref={canvasRef} className="gesto-camera-video" />
        <div
          className={`gesto-kiosk-overlay ${step === "start" ? "is-clickable" : ""}`}
          onClick={() => { if (step === "start") { unlockAudio(); setStep("scanning"); } }}
        >
          {step === "start" && (
            <>
              <QrCode size={40} />
              <h1>Tap anywhere to start the kiosk</h1>
            </>
          )}
          {step === "scanning" && (
            <>
              <div className="gesto-scan-ring"><QrCode size={40} /></div>
              <h1>Scan your QR to identify yourself</h1>
              <p className="gesto-kiosk-scanning-hint">Looking for your code…</p>
              {scanNotice && <p className="gesto-kiosk-notice">{scanNotice}</p>}
            </>
          )}
          {step === "found" && (
            <>
              <CheckCircle2 size={40} color="#5fe0a0" />
              <h1>Got it!</h1>
              <p>Looking you up…</p>
            </>
          )}
          {step === "identified" && donor && <h1>Hi, {firstName(donor.name)}!</h1>}
          {step === "matching" && donor && (
            <>
              <ScanLine size={40} />
              <h1>Hi, {firstName(donor.name)}!</h1>
              <p>Make your gesture and hold it steady.</p>
              <div className="movement-bar" style={{ width: 240 }}><span style={{ width: `${matchProgress}%` }} /></div>
            </>
          )}
          {step === "charging" && donor && <><h1>Hi, {firstName(donor.name)}!</h1><p>One moment…</p></>}
          {step === "thanks" && (
            <div className="gesto-thanks">
              <div className="gesto-thanks-burst">
                <Heart size={56} fill="#5fe0a0" color="#5fe0a0" />
                {Array.from({ length: 8 }).map((_, i) => (
                  <span key={i} className="gesto-sparkle" style={{ "--angle": `${i * 45}deg` } as React.CSSProperties} />
                ))}
              </div>
              <h1 className="gesto-thanks-message">{message}</h1>
              {campaign && <p className="gesto-thanks-sub">Gift → {campaign.title}</p>}
            </div>
          )}
          {step === "declined" && <>{donor && <h1>Hi, {firstName(donor.name)}!</h1>}<p>{message || "We couldn't complete that."}</p></>}
          {step === "unsupported" && <><h1>This browser can't run the kiosk.</h1><p>Open this page in a recent Chrome or Edge on the laptop running the kiosk.</p></>}
        </div>
      </div>
    </main>
  );
}
