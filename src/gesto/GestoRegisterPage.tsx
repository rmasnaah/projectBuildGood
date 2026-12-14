import { useCallback, useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { AlertTriangle, CheckCircle2, HeartHandshake, ShieldCheck } from "lucide-react";
import { gestoRegisterApi } from "../api";
import { captureCard } from "./helcimPay";
import { averageTemplates, drawHandSkeleton, isWellFramed, loadHandLandmarker, normalizeLandmarks } from "./handGesture";
import type { HandLandmarker } from "@mediapipe/tasks-vision";
import "./gesto.css";

type Step = "form" | "card" | "gesture" | "saving" | "done";
type ContactForm = { name: string; email: string; phone: string; street1: string; postalCode: string };
type CardResult = { checkoutToken: string; dataJson: string; hash: string };
type GestureStatus = "waiting" | "holding" | "capturing" | "captured";
type SavedDonor = { donorId: string; qrDataUrl: string; name: string };

const HOLD_MS = 1200; // how long a well-framed hand must be held before capture starts
const CAPTURE_MS = 1500; // how long samples are collected once capture starts
const STORAGE_KEY = "gesto.donor.v1";

function readSavedDonor(): SavedDonor | null {
  try {
    const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    return parsed && typeof parsed.donorId === "string" && typeof parsed.qrDataUrl === "string" ? parsed : null;
  } catch { return null; }
}

export default function GestoRegisterPage() {
  const saved = useRef(readSavedDonor()).current;
  const [step, setStep] = useState<Step>(saved ? "done" : "form");
  const [error, setError] = useState("");
  const [form, setForm] = useState<ContactForm>({ name: "", email: "", phone: "", street1: "", postalCode: "" });
  const [giftAmount, setGiftAmount] = useState("1");
  const [qrDataUrl, setQrDataUrl] = useState(saved?.qrDataUrl ?? "");
  const [savedName, setSavedName] = useState(saved?.name ?? "");
  const [emailSent, setEmailSent] = useState(false);
  const [showEmailedNotice, setShowEmailedNotice] = useState(false);
  const [gestureStatus, setGestureStatus] = useState<GestureStatus>("waiting");
  const [captureProgress, setCaptureProgress] = useState(0);

  const cardResultRef = useRef<CardResult | null>(null);
  const gestureTemplateRef = useRef<number[] | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const landmarkerRef = useRef<HandLandmarker | null>(null);
  const rafRef = useRef<number>(0);

  const stopCamera = useCallback(() => {
    cancelAnimationFrame(rafRef.current);
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    landmarkerRef.current?.close();
    landmarkerRef.current = null;
  }, []);
  useEffect(() => stopCamera, [stopCamera]);

  const startGestureCapture = useCallback(async () => {
    setGestureStatus("waiting");
    setCaptureProgress(0);
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot access a camera.");
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user" }, audio: false });
      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) throw new Error("Camera preview could not be initialized.");
      video.srcObject = stream;
      await video.play();
      const landmarker = await loadHandLandmarker();
      landmarkerRef.current = landmarker;
      const samples: number[][] = [];
      let lastTime = -Infinity;
      let holdStart: number | null = null;
      let captureStart: number | null = null;
      const render = () => {
        const v = videoRef.current;
        const canvas = canvasRef.current;
        if (!v || !canvas || !landmarkerRef.current) return;
        if (canvas.width !== v.videoWidth && v.videoWidth) { canvas.width = v.videoWidth; canvas.height = v.videoHeight; }
        if (v.readyState >= 2) {
          const now = performance.now();
          if (now !== lastTime) {
            lastTime = now;
            const result = landmarkerRef.current.detectForVideo(v, now);
            const landmarks = result.landmarks?.[0] ?? null;
            // The raw camera image is never drawn; only the hand skeleton is rendered, on a blank canvas.
            drawHandSkeleton(canvas, landmarks);
            const framed = landmarks && isWellFramed(landmarks);
            if (!framed) {
              holdStart = null; captureStart = null; samples.length = 0;
              setGestureStatus("waiting"); setCaptureProgress(0);
            } else if (captureStart !== null) {
              samples.push(normalizeLandmarks(landmarks!));
              setCaptureProgress(Math.min(100, Math.round(((now - captureStart) / CAPTURE_MS) * 100)));
            } else if (holdStart === null) {
              holdStart = now;
              setGestureStatus("holding");
            } else if (now - holdStart >= HOLD_MS) {
              captureStart = now;
              setGestureStatus("capturing");
            }
          }
        }
        if (captureStart === null || performance.now() - captureStart < CAPTURE_MS || samples.length === 0) {
          rafRef.current = requestAnimationFrame(render);
        } else {
          gestureTemplateRef.current = averageTemplates(samples);
          setGestureStatus("captured");
          stopCamera();
        }
      };
      rafRef.current = requestAnimationFrame(render);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Camera or hand-tracking model could not start.");
      setStep("form");
    }
  }, [stopCamera]);

  const submitForm = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    const parsedGiftAmount = Number(giftAmount);
    if (!form.name.trim() || !form.email.trim() || !form.phone.trim() || !form.street1.trim() || !form.postalCode.trim() ||
      !Number.isFinite(parsedGiftAmount) || parsedGiftAmount < 1 || parsedGiftAmount > 500) return;
    setStep("card");
    try {
      const { checkoutToken } = await gestoRegisterApi.start();
      const card = await captureCard(checkoutToken);
      cardResultRef.current = { checkoutToken, ...card };
      setStep("gesture");
      void startGestureCapture();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save the card.");
      setStep("form");
    }
  };

  const retryGesture = () => { void startGestureCapture(); };

  const finish = async () => {
    if (!cardResultRef.current || !gestureTemplateRef.current) return;
    setStep("saving");
    setError("");
    try {
      const result = await gestoRegisterApi.complete({
        ...cardResultRef.current,
        ...form,
        gestureTemplate: gestureTemplateRef.current,
        giftAmount: Number(giftAmount),
      });
      const dataUrl = await QRCode.toDataURL(result.donorId, { margin: 1, width: 240 });
      setQrDataUrl(dataUrl);
      setSavedName(form.name);
      setEmailSent(result.emailSent);
      if (result.emailSent) setShowEmailedNotice(true);
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ donorId: result.donorId, qrDataUrl: dataUrl, name: form.name }));
      } catch { /* browser storage unavailable; the on-device save is just skipped */ }
      setStep("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not finish registration.");
      setStep("gesture");
    }
  };

  const registerSomeoneElse = () => {
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* ignore */ }
    setForm({ name: "", email: "", phone: "", street1: "", postalCode: "" });
    setGiftAmount("1");
    setQrDataUrl("");
    setSavedName("");
    setEmailSent(false);
    setShowEmailedNotice(false);
    setStep("form");
  };

  return (
    <main className="gesto-register">
      <div className="gesto-register-card">
        <div className="brand" style={{ marginBottom: 22 }}>
          <div className="brand-mark"><HeartHandshake size={19} /></div>
          <div><div className="brand-name">Gesto</div><div className="brand-sub">GESTURE GIVING SIGN-UP</div></div>
        </div>

        {error && <div className="notice error" role="alert">{error}</div>}

        {step === "form" && (
          <form onSubmit={(e) => void submitForm(e)}>
            <div className="eyebrow">STEP 1 OF 3</div>
            <h1>Your details</h1>
            <p className="lede">Used to reach you and required by our payment processor for card charges. No mailing address is stored beyond the street line and postal code below.</p>
            <div className="form-field"><label htmlFor="g-name">Full name</label><input id="g-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></div>
            <div className="form-field"><label htmlFor="g-email">Email</label><input id="g-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required /></div>
            <div className="form-field"><label htmlFor="g-phone">Phone</label><input id="g-phone" type="tel" value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} required /></div>
            <div className="form-field"><label htmlFor="g-street">Street address</label><input id="g-street" value={form.street1} onChange={(e) => setForm({ ...form, street1: e.target.value })} required /></div>
            <div className="form-field"><label htmlFor="g-postal">Postal code</label><input id="g-postal" value={form.postalCode} onChange={(e) => setForm({ ...form, postalCode: e.target.value })} required /></div>
            <div className="form-field">
              <label htmlFor="g-amount">Amount per gesture</label>
              <input id="g-amount" type="number" min="1" max="500" step="1" inputMode="decimal"
                value={giftAmount} onChange={(e) => setGiftAmount(e.target.value)} required />
              <p className="field-hint">Charged to your card each time you make your gesture at the kiosk. Defaults to $1, raise it if you'd like to give more.</p>
            </div>
            <button className="btn btn-primary" type="submit">Continue to card</button>
          </form>
        )}

        {step === "card" && (
          <div className="gesto-step-wait">
            <div className="eyebrow">STEP 2 OF 3</div>
            <h1>Add your card</h1>
            <p className="lede">A secure Helcim window will open. Your card details go directly to Helcim and are never seen by this app.</p>
            <div className="notice info"><ShieldCheck size={14} /> Waiting for the secure card window…</div>
          </div>
        )}

        {step === "gesture" && (
          <div className="gesto-step-wait">
            <div className="eyebrow">STEP 3 OF 3</div>
            <h1>Set your gesture</h1>
            <p className="lede">Hold a hand sign steady in frame. This is what you'll repeat at the kiosk to confirm your gift.</p>
            <div className="notice info" style={{ marginBottom: 10 }}><ShieldCheck size={14} /> Private by design: only hand points are shown below, never the camera image.</div>
            <div className="gesto-camera-window">
              <video ref={videoRef} className="gesto-camera-video" style={{ display: "none" }} muted playsInline />
              <canvas ref={canvasRef} className="gesto-camera-video" />
            </div>
            <div className="movement-bar"><span style={{ width: `${captureProgress}%` }} /></div>
            {gestureStatus === "captured" ? (
              <>
                <div className="notice success"><CheckCircle2 size={14} /> Gesture captured.</div>
                <div className="toolbar">
                  <button className="btn btn-primary" onClick={() => void finish()}>Save & finish</button>
                  <button className="btn btn-quiet" onClick={retryGesture}>Try again</button>
                </div>
              </>
            ) : (
              <div className="notice info">
                {gestureStatus === "capturing" ? "Capturing… hold still."
                  : gestureStatus === "holding" ? "Good, now hold still…"
                  : "Show your whole hand, well inside the frame."}
              </div>
            )}
          </div>
        )}

        {step === "saving" && <div className="gesto-step-wait"><div className="eyebrow">SAVING</div><h1>Finishing up…</h1></div>}

        {step === "done" && (
          <div className="gesto-step-wait">
            <div className="eyebrow">YOU'RE SET</div>
            <h1>{savedName ? `Ready to give, ${savedName}.` : "Ready to give."}</h1>
            <p className="lede">
              Scan this QR code at the event kiosk, then make your gesture to confirm your gift.
              {" "}{emailSent ? "We also emailed it to you, and it's" : "It's"} saved on this device. Reopen this page anytime to see it again.
            </p>
            {!emailSent && saved === null && <div className="notice info">Email delivery didn't go through this time, but your QR is safely saved on this device.</div>}
            {qrDataUrl && <img src={qrDataUrl} alt="Your Gesto QR code" width={240} height={240} style={{ borderRadius: 4, background: "#fff", padding: 10 }} />}
            <div className="notice info" style={{ marginTop: 14 }}><AlertTriangle size={14} /> This QR code identifies your account. Keep it private, the way you would a payment card.</div>
            <button className="text-link" style={{ marginTop: 14 }} onClick={registerSomeoneElse}>Not you? Register a different gesture</button>
          </div>
        )}
      </div>
      {showEmailedNotice && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setShowEmailedNotice(false); }}>
          <section className="modal" role="dialog" aria-modal="true" aria-labelledby="emailed-title">
            <div className="modal-head">
              <div>
                <div className="eyebrow">EMAIL SENT</div>
                <h2 id="emailed-title">Check your email</h2>
                <p>We've sent your QR code to your email. Save it so you can use it for future gestures, even if this device isn't with you.</p>
              </div>
            </div>
            <div className="modal-actions"><button className="btn btn-primary" onClick={() => setShowEmailedNotice(false)}>OK</button></div>
          </section>
        </div>
      )}
    </main>
  );
}
