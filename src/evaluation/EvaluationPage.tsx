import { useEffect, useRef, useState } from "react";
import {
  Download, FileVideo2, Play, Plus, ShieldCheck, Square, Trash2, Video, X,
} from "lucide-react";
import { useEvaluation } from "./useEvaluation";
import {
  actionDelay, EVALUATION_RULE, outcome, summarize, validateWindow,
  type EvaluationSplit, type ExpectedBehavior, type TestClip,
} from "./results";
import "./evaluation.css";

const EXPECTED_OPTIONS: { value: ExpectedBehavior; label: string }[] = [
  { value: "unlabeled", label: "Unlabeled" },
  { value: "normal", label: "Normal" },
  { value: "gesture", label: "Gesture" },
  { value: "unknown", label: "Unknown" },
];

function formatDuration(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  const minutes = Math.floor(seconds / 60);
  const remainder = Math.floor(seconds % 60);
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function formatBytes(bytes: number) {
  return bytes < 1024 * 1024
    ? `${Math.max(1, Math.round(bytes / 1024))} KB`
    : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatOutcome(value: ReturnType<typeof outcome>) {
  const labels: Record<ReturnType<typeof outcome>, string> = {
    unlabeled: "Unlabeled",
    "not-run": "Not run",
    unknown: "Unknown",
    "flagged-gesture": "Gesture flagged",
    "missed-gesture": "Gesture missed",
    "false-flag": "False candidate",
    "no-flag": "No candidate",
  };
  return labels[value];
}

function MetricCell({ label, value, wide = false }: { label: string; value: string; wide?: boolean }) {
  return <div className={`evaluation-metric-cell${wide ? " wide" : ""}`}><b>{value}</b><span>{label}</span></div>;
}

function SplitMetrics({ split, clips }: { split: EvaluationSplit; clips: TestClip[] }) {
  const summary = summarize(clips, split);
  return (
    <section className="panel evaluation-metric-panel" aria-label={`${split} metrics`}>
      <div className="evaluation-metric-heading">
        <h2>{split === "held-out" ? "Held-out set" : "Tuning set"}</h2>
        <span>{summary.analyzed} of {summary.total} analyzed</span>
      </div>
      <div className="evaluation-metric-grid">
        <MetricCell label="Gesture flagged" value={String(summary.flaggedGestures)} />
        <MetricCell label="Gesture missed" value={String(summary.missedGestures)} />
        <MetricCell label="Normal with candidate" value={String(summary.falseFlagClips)} />
        <MetricCell label="Normal with no candidate" value={String(summary.noFlagClips)} />
        <MetricCell label="Unknown / low coverage" value={String(summary.unknown)} />
        <MetricCell label="Unlabeled" value={String(summary.unlabeled)} />
        <MetricCell
          label="False candidates per normal hour"
          value={summary.falseCandidatesPerHour === null ? "—" : summary.falseCandidatesPerHour.toFixed(2)}
          wide
        />
        <MetricCell label="Analyzed normal duration" value={formatDuration(summary.normalSeconds)} wide />
      </div>
    </section>
  );
}

export default function EvaluationPage() {
  const {
    clips, activeId, progress, error, storageError, attach, update, remove, run,
    exportResults, cancel, isAttached, getFile,
  } = useEvaluation();
  const [consented, setConsented] = useState(false);
  const [preview, setPreview] = useState<{ id: string; url: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => () => {
    if (preview?.url) URL.revokeObjectURL(preview.url);
  }, [preview]);

  const selectFiles = (files: FileList | null) => {
    if (!files?.length) return;
    attach(Array.from(files));
    if (fileInput.current) fileInput.current.value = "";
  };

  const togglePreview = (clip: TestClip) => {
    if (preview?.id === clip.id) {
      setPreview(null);
      return;
    }
    const file = getFile(clip.id);
    if (!file) return;
    setPreview({ id: clip.id, url: URL.createObjectURL(file) });
  };

  const deleteClip = (clip: TestClip) => {
    if (!window.confirm(`Remove “${clip.name}” and its evaluation metadata from this browser?`)) return;
    if (preview?.id === clip.id) setPreview(null);
    remove(clip.id);
  };

  const sortedClips = [...clips];

  return (
    <section className="evaluation-page">
      <div className="page-heading evaluation-heading">
        <div className="evaluation-heading-copy">
          <div className="eyebrow">LOCAL TEST BENCH / EVIDENCE, NOT ALARMS</div>
          <h1>Evaluate the rule</h1>
          <p className="lede">Use staged recordings to see what this movement heuristic flags—and what it does not. Results stay in this browser.</p>
          <label className="evaluation-consent">
            <input type="checkbox" checked={consented} onChange={(event) => setConsented(event.target.checked)} />
            <span><strong>I approve local analysis of these safe, staged recordings with consenting participants.</strong> Do not select footage of an active incident or use this test as an emergency response.</span>
          </label>
        </div>
        <div className="evaluation-top-actions">
          <button className="btn btn-quiet" type="button" onClick={exportResults} disabled={clips.length === 0} aria-label="Export evaluation results as JSON">
            <Download /> Export JSON
          </button>
          <button className="btn btn-primary" type="button" disabled={!consented} onClick={() => fileInput.current?.click()}>
            <Plus /> Add videos
          </button>
          <input
            ref={fileInput}
            className="evaluation-upload"
            type="file"
            accept="video/*,.mp4,.webm,.mov,.m4v"
            multiple
            disabled={!consented}
            aria-label="Select one or more local videos"
            onChange={(event) => selectFiles(event.currentTarget.files)}
          />
        </div>
      </div>

      <section className="evaluation-rule" aria-labelledby="evaluation-rule-title">
        <div>
          <div className="eyebrow">WHAT THIS TEST MEASURES</div>
          <h2 id="evaluation-rule-title">A movement threshold, not an action classifier.</h2>
          <p>The current v2 rule tracks shoulders, elbows, wrists, and hips. If their average speed exceeds 1.05 normalized image-coordinate units per second, it may create a candidate, with a 90-second cooldown. Speed uses elapsed video time; duplicate frames are skipped, and tracking loss or gaps over 250 ms reset the comparison. Kicks are not specifically recognized, and a candidate does not tell you what happened or why.</p>
        </div>
        <div className="evaluation-rule-stats" aria-label="Evaluation rule parameters">
          <div className="evaluation-rule-stat"><b>8 points</b><span>Shoulders · elbows · wrists · hips</span></div>
          <div className="evaluation-rule-stat"><b>&gt; 1.05 /s</b><span>Average image-coordinate speed</span></div>
          <div className="evaluation-rule-stat"><b>90 sec</b><span>Cooldown; resets for each clip</span></div>
          <div className="evaluation-rule-stat"><b>15 fps</b><span>Fixed offline sample cadence</span></div>
        </div>
      </section>

      <div className="evaluation-safety" role="note">
        <ShieldCheck size={16} aria-hidden="true" />
        <div><strong>Private evaluation, with important limits.</strong> No video upload, SMS, or live event is created here. The first model load downloads model and WASM files, but sends no video frames. Offline 15 fps sampling and live video share the speed rule, but brief motion, pose noise, decoding, and dropped frames can still differ. This does <strong>not</strong> establish live alarm accuracy. Coverage is the fraction of sampled frames where all eight points have visibility ≥ 0.5; below 80% is marked unknown. Coverage is diagnostic only and does not gate live flags. Older rule results are retained but excluded from current metrics; rerun them to compare. Use staged recordings only; each video must be no longer than 3 minutes and at most 150 MB.</div>
      </div>

      {storageError && <div className="notice error" role="alert"><strong>Local storage issue.</strong> {storageError}</div>}
      {error && <div className="notice error" role="alert"><strong>Evaluation notice.</strong> {error}</div>}

      <div className="evaluation-metrics">
        <SplitMetrics split="tuning" clips={clips} />
        <SplitMetrics split="held-out" clips={clips} />
      </div>

      <div className="evaluation-list-head">
        <div><h2>Recording set</h2><p>Only labels and results are saved. Reattach files after reloading or leaving this page. Assign held-out takes before inspecting results.</p></div>
        <span className="evaluation-list-count">{clips.length} {clips.length === 1 ? "clip" : "clips"}</span>
      </div>

      {clips.length === 0 ? (
        <div className="panel evaluation-empty">
          <div className="evaluation-empty-mark"><FileVideo2 size={20} /></div>
          <div><h3>No recordings added</h3><p>Agree to safe staged testing above, then select one or more local files. Nothing is analyzed until you run a clip.</p></div>
          <button className="btn btn-primary" type="button" disabled={!consented} onClick={() => fileInput.current?.click()}><Plus /> Choose recordings</button>
        </div>
      ) : (
        <div className="evaluation-clips">
          {sortedClips.map((clip) => {
            const result = clip.result;
            const status = outcome(clip);
            const attached = isAttached(clip.id);
            const running = activeId === clip.id;
            const anotherRunning = activeId !== null && !running;
            const windowError = validateWindow(clip);
            const delay = actionDelay(clip);
            return (
              <article key={clip.id} className={`evaluation-clip${running ? " is-running" : ""}`}>
                <div className="evaluation-clip-head">
                  <div className="evaluation-file-ident">
                    <div className="evaluation-file-icon"><Video size={17} /></div>
                    <div className="evaluation-file-copy">
                      <h3 title={clip.name}>{clip.name}</h3>
                      <p>{formatBytes(clip.size)} · {attached ? "Attached in this session" : "Video detached · reattach to run"}</p>
                    </div>
                  </div>
                  <div className="evaluation-clip-actions">
                    <span className={`evaluation-outcome ${status}`}>{formatOutcome(status)}</span>
                    {attached && <button className="btn btn-quiet btn-small" type="button" onClick={() => togglePreview(clip)} disabled={anotherRunning} aria-expanded={preview?.id === clip.id}>
                      {preview?.id === clip.id ? <X /> : <Play />} {preview?.id === clip.id ? "Close preview" : "Open local preview"}
                    </button>}
                    <button className="evaluation-icon-button remove" type="button" onClick={() => deleteClip(clip)} disabled={activeId !== null} aria-label={`Remove ${clip.name}`}>
                      <Trash2 />
                    </button>
                  </div>
                </div>

                {preview?.id === clip.id && (
                  <div className="evaluation-preview">
                    <video src={preview.url} controls playsInline preload="metadata" aria-label={`Local preview of ${clip.name}`} />
                    <div><span>Local file preview · shown only after you opened it</span><button className="text-link" type="button" onClick={() => setPreview(null)}>Close preview</button></div>
                  </div>
                )}

                <div className="evaluation-clip-body">
                  <div className="evaluation-clip-form">
                    <div className="evaluation-fields">
                      <div className="evaluation-field">
                        <label htmlFor={`expected-${clip.id}`}>Expected behavior</label>
                        <select id={`expected-${clip.id}`} value={clip.expected} disabled={activeId !== null} onChange={(event) => update(clip.id, { expected: event.target.value as ExpectedBehavior })}>
                          {EXPECTED_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                        </select>
                      </div>
                      <div className="evaluation-field">
                        <label htmlFor={`split-${clip.id}`}>Evaluation split</label>
                        <select id={`split-${clip.id}`} value={clip.split} disabled={activeId !== null} onChange={(event) => update(clip.id, { split: event.target.value as EvaluationSplit })}>
                          <option value="tuning">Tuning</option><option value="held-out">Held-out</option>
                        </select>
                      </div>
                      {clip.expected === "gesture" && (
                        <div className="evaluation-gesture-times">
                          <div className="evaluation-field">
                            <label htmlFor={`onset-${clip.id}`}>Action start · seconds</label>
                            <input id={`onset-${clip.id}`} type="number" min="0" step="0.1" value={clip.onset} disabled={activeId !== null} onChange={(event) => update(clip.id, { onset: Number(event.target.value) })} />
                          </div>
                          <div className="evaluation-field">
                            <label htmlFor={`end-${clip.id}`}>Action end · seconds</label>
                            <input id={`end-${clip.id}`} type="number" min="0" step="0.1" value={clip.end} disabled={activeId !== null} onChange={(event) => update(clip.id, { end: Number(event.target.value) })} />
                          </div>
                          <p className="field-hint">Mark the staged gesture interval. {clip.duration ? `Clip duration: ${formatDuration(clip.duration)}.` : "Open the preview to find the action times."} {windowError || ""}</p>
                        </div>
                      )}
                      <div className="evaluation-field full">
                        <label htmlFor={`notes-${clip.id}`}>Notes</label>
                        <textarea id={`notes-${clip.id}`} placeholder="Optional: camera angle, lighting, movement, or context" value={clip.notes} disabled={activeId !== null} onChange={(event) => update(clip.id, { notes: event.target.value })} />
                      </div>
                    </div>
                  </div>

                  <div className="evaluation-diagnostics">
                    <h4>Run diagnostics</h4>
                    {result ? (
                      <>
                        <p className="evaluation-candidate-note">Rule: {result.rule}{result.rule !== EVALUATION_RULE ? " · Outdated: rerun this clip. Excluded from current-rule metrics." : ""}</p>
                        <div className="evaluation-diagnostic-grid">
                          <div className="evaluation-diagnostic-item"><span>Tracking coverage</span><b>{(result.coverage * 100).toFixed(1)}%{result.coverage < 0.8 ? " · low" : ""}</b></div>
                          <div className="evaluation-diagnostic-item"><span>Analyzed duration</span><b>{formatDuration(result.duration)}</b></div>
                          <div className="evaluation-diagnostic-item"><span>Threshold crossings</span><b>{result.thresholdCrossings}</b></div>
                          <div className="evaluation-diagnostic-item"><span>Action delay</span><b>{delay === null ? "—" : `${delay.toFixed(2)} sec`}</b></div>
                        </div>
                        <div className="evaluation-candidates">
                          <strong>Candidate times · {result.candidateTimes.length}</strong>
                          {result.candidateTimes.length ? (
                            <>
                              <div className="evaluation-time-list">
                                {result.candidateTimes.map((time, index) => {
                                  const inside = clip.expected !== "gesture" || (time >= clip.onset && time <= clip.end);
                                  return <span key={`${time}-${index}`} className={`evaluation-time-pill${inside ? "" : " outside"}`} title={inside ? "Inside action interval" : "Outside action interval"}>{time.toFixed(2)}s{clip.expected === "gesture" ? inside ? " · in" : " · out" : ""}</span>;
                                })}
                              </div>
                              {clip.expected === "gesture" && <p className="evaluation-candidate-note">“Out” means outside the marked action interval; it remains a candidate and is included in the diagnostic list.</p>}
                            </>
                          ) : <p className="evaluation-candidate-note">No candidate times recorded for this run.</p>}
                        </div>
                      </>
                    ) : (
                      <div className="evaluation-not-run"><strong>{attached ? "Not run" : "Video detached"}</strong>{attached ? "Run this clip to record coverage, duration, crossings, and candidate times." : "Metadata is saved locally, but video files are not. Reattach the same name, size, and modified-date file."}</div>
                    )}
                  </div>
                </div>

                {running && <div className="evaluation-progress" role="progressbar" aria-label={`Analyzing ${clip.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}><span style={{ width: `${Math.max(0, Math.min(100, progress * 100))}%` }} /></div>}
                <div className="evaluation-run-row">
                  <span className="evaluation-run-hint">{running ? `Analyzing locally · ${Math.round(progress * 100)}%` : result ? `Last run ${new Date(result.analyzedAt).toLocaleString()}` : attached ? "No result yet. This video will be sampled locally." : "Select Add videos and choose the same file to reattach."}</span>
                  <div className="evaluation-run-buttons">
                    {running ? (
                      <button className="btn btn-danger" type="button" onClick={cancel}><Square /> Cancel run</button>
                    ) : (
                      <>
                        {!attached && <button className="btn btn-quiet" type="button" disabled={!consented || anotherRunning} onClick={() => fileInput.current?.click()}><Plus /> Reattach video</button>}
                        <button className="btn btn-primary" type="button" disabled={!consented || !attached || anotherRunning || !!windowError} onClick={() => void run(clip)}><Play /> {result ? "Run again" : "Run evaluation"}</button>
                      </>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <footer className="evaluation-privacy-foot">
        <div><strong>Evidence is not certainty.</strong> Candidates are only movement-threshold crossings, not confirmed incidents or proof of an alarm’s accuracy.</div>
        <span>Metadata stored locally · Video files are never persisted · JSON export excludes video</span>
      </footer>
    </section>
  );
}
