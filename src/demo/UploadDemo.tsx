import { useEffect, useRef, useState } from "react";
import { Play, Square, UploadCloud } from "lucide-react";
import { runLabelPass } from "../evaluation/labelAnalyze";
import { rankScores, type ClipLabelRun, type LabelSetId, type SampleDensity } from "../evaluation/labels";
import type { DecodeStatus } from "../evaluation/videoDecode";

// Fixed: Activity/wellness and the Standard sampling rate were removed from
// this demo's controls, leaving only intrusion signals at the dense rate.
const labelSet: LabelSetId = "intrusion";
const density: SampleDensity = "dense";

function phaseLabel(phase: DecodeStatus["phase"], fraction: number) {
  const pct = Math.round(fraction * 100);
  if (phase === "checking") return "Checking this video can be read…";
  if (phase === "converting") return `Converting to a supported format (in-browser) · ${pct}%`;
  return `Analyzing · ${pct}%`;
}

export default function UploadDemo() {
  const [file, setFile] = useState<File | null>(null);
  const [videoUrl, setVideoUrl] = useState("");
  const [consent, setConsent] = useState(false);
  const [run, setRun] = useState<ClipLabelRun | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState(0);
  const [phase, setPhase] = useState<DecodeStatus["phase"]>("analyzing");
  const [error, setError] = useState("");
  const [activeWindow, setActiveWindow] = useState<number | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => { if (videoUrl) URL.revokeObjectURL(videoUrl); controllerRef.current?.abort(); }, [videoUrl]);

  const start = async () => {
    if (!file || !consent || running) return;
    const abort = new AbortController();
    controllerRef.current = abort;
    setRunning(true); setProgress(0); setPhase("analyzing"); setError(""); setRun(null);
    try {
      const result = await runLabelPass(file, labelSet, density, false, abort.signal,
        (value) => setProgress(value), (status) => setPhase(status.phase));
      if (!abort.signal.aborted) setRun(result);
    } catch (err) {
      if (!abort.signal.aborted) setError(err instanceof Error ? err.message : "Analysis failed.");
    } finally {
      controllerRef.current = null;
      setRunning(false);
    }
  };

  const selectFile = (selected: File | undefined) => {
    if (!selected) return;
    if (videoUrl) URL.revokeObjectURL(videoUrl);
    setFile(selected);
    setVideoUrl(URL.createObjectURL(selected));
    setRun(null); setError(""); setActiveWindow(null);
  };

  const seekTo = (time: number, index: number) => {
    if (videoRef.current) { videoRef.current.currentTime = time + 0.05; void videoRef.current.play().catch(() => undefined); }
    setActiveWindow(index);
  };

  const onTimeUpdate = () => {
    if (!run || !videoRef.current) return;
    const t = videoRef.current.currentTime;
    const index = run.windows.findIndex((w) => t >= w.start && t < w.end);
    if (index !== -1) setActiveWindow(index);
  };

  return (
    <div className="demo-upload">
      <div className="demo-upload-top">
        <div className="demo-video-pane">
          {videoUrl ? (
            <video ref={videoRef} src={videoUrl} controls onTimeUpdate={onTimeUpdate} className="demo-video" />
          ) : (
            <button type="button" className="demo-dropzone" onClick={() => fileInputRef.current?.click()}>
              <UploadCloud size={28} />
              <span>Click to choose a video clip</span>
            </button>
          )}
          {/* No accept filter: combining a MIME wildcard with explicit extensions has been
            * observed to grey out legitimate video files (e.g. macOS .mov screen recordings)
            * in some browsers' native file pickers. Real validation happens after selection
            * via ensureDecodable, which already produces a clear error if a file truly can't
            * be read. */}
          <input ref={fileInputRef} type="file" className="demo-file-input"
            onChange={(event) => selectFile(event.currentTarget.files?.[0])} />
        </div>
        <div className="demo-controls">
          {file && <p className="demo-filename">{file.name}</p>}
          <label className="demo-consent">
            <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} disabled={running} />
            I consent to sending frames from this clip to Gemini for this demo.
          </label>
          <div className="demo-control-row">
            {running ? (
              <button type="button" className="demo-btn danger" onClick={() => controllerRef.current?.abort()}><Square size={14} /> Stop</button>
            ) : (
              <button type="button" className="demo-btn primary" disabled={!file || !consent} onClick={() => void start()}><Play size={14} /> {run ? "Run again" : "Label this clip"}</button>
            )}
          </div>
          {running && <div className="demo-progress-row">
            <span>{phaseLabel(phase, progress)}</span>
            <div className="demo-progress"><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>
          </div>}
          {error && <p className="demo-error">{error}</p>}
        </div>
      </div>

      {run && (
        <div className="demo-timeline">
          {run.windows.map((w, index) => {
            const active = index === activeWindow;
            if (w.status === "skipped") {
              return <button key={index} type="button" onClick={() => seekTo(w.start, index)} className={`demo-card skipped${active ? " active" : ""}`}>
                <div className="demo-card-head"><span>{w.start.toFixed(1)}–{w.end.toFixed(1)}s</span><span>skipped · no motion</span></div>
              </button>;
            }
            if (w.status !== "ok") {
              return <button key={index} type="button" onClick={() => seekTo(w.start, index)} className={`demo-card failed${active ? " active" : ""}`}>
                <div className="demo-card-head"><span>{w.start.toFixed(1)}–{w.end.toFixed(1)}s</span><span>{w.status}</span></div>
              </button>;
            }
            const ranked = rankScores(run.labelSet, w.scores);
            const top = ranked[0];
            return (
              <button key={index} type="button" onClick={() => seekTo(w.start, index)} className={`demo-card${active ? " active" : ""}`}>
                <div className="demo-card-head">
                  <span className="mono">{w.start.toFixed(1)}–{w.end.toFixed(1)}s</span>
                  <span className="mono">{w.frames} frames · ${w.estCostUsd.toFixed(5)}</span>
                </div>
                <div className="demo-bars">
                  {ranked.slice(0, 4).map((entry) => (
                    <div key={entry.key} className={`demo-bar${entry.key === top.key ? (top.alert ? " alert" : " top") : ""}`}>
                      <span className="demo-bar-track"><span style={{ width: `${Math.max(entry.score * 100, entry.score > 0 ? 2 : 0)}%` }} /></span>
                      <span className="demo-bar-pct mono">{(entry.score * 100).toFixed(0)}%</span>
                      <span className="demo-bar-title">{entry.title}</span>
                    </div>
                  ))}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
