import { useEffect, useState } from "react";
import type { CameraStatus } from "../types";
import type { useLiveAlerts } from "./useLiveAlerts";
import type { SmsSettings } from "./sms";
import { TRIAL_MESSAGE_PREVIEW } from "./sms";
import "./auto-alerts.css";

type AutoAlertState = ReturnType<typeof useLiveAlerts>;

type AutoAlertPanelProps = {
  alerts: AutoAlertState;
  settings: SmsSettings;
  cameraStatus: CameraStatus;
  onSettings?: () => void;
};

function maskedPhone(phone: string | undefined) {
  if (!phone) return "Not available";
  const digits = phone.replace(/\D/g, "");
  if (!digits) return "Not available";
  return `•••• ${digits.slice(-4)}`;
}

function samePhone(a: string | undefined, b: string | undefined) {
  const left = a?.replace(/\D/g, "");
  const right = b?.replace(/\D/g, "");
  return Boolean(left && right && left === right);
}

function formatTime(timestamp: number | null | undefined) {
  if (timestamp == null || !Number.isFinite(timestamp)) return "Not recorded";
  return new Intl.DateTimeFormat(undefined, {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
  }).format(timestamp);
}

function formatCountdown(seconds: number) {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  const remainder = safe % 60;
  return minutes ? `${minutes}:${String(remainder).padStart(2, "0")}` : `0:${String(remainder).padStart(2, "0")}`;
}

function statusLabel(
  armed: boolean,
  cameraStatus: CameraStatus,
  sending: boolean,
  receiptStatus: string | undefined,
  cooldownRemaining: number,
  hasSetup: boolean,
  error: string,
) {
  if (sending) return "Sending request";
  if (error) return "Status unknown";
  if (!armed) return hasSetup ? "Disarmed" : "Not configured";
  if (cameraStatus !== "monitoring") return "Armed · paused";
  if (receiptStatus === "failed") return "SMS request failed";
  if (receiptStatus === "unknown") return "Outcome unknown";
  if (cooldownRemaining > 0) return receiptStatus === "queued" ? "Queued · repeat limit active" : "Repeat limit active";
  return "Armed";
}

function stateTone(label: string) {
  if (label.includes("unknown") || label.includes("failed")) return "is-alert";
  if (label.includes("paused") || label.includes("limit")) return "is-caution";
  if (label.includes("Queued") || label.includes("Sending")) return "is-progress";
  if (label.startsWith("Armed")) return "is-ready";
  return "is-neutral";
}

export default function AutoAlertPanel({
  alerts,
  settings,
  cameraStatus,
  onSettings,
}: AutoAlertPanelProps) {
  const [consent, setConsent] = useState(false);
  useEffect(() => {
    setConsent(false);
  }, [settings.mode, settings.from, settings.phone]);
  const {
    status,
    error,
    busy,
    sending,
    lastBurstAt,
    receipt,
    cooldownRemaining,
    message,
    configure,
    refresh,
  } = alerts;

  const latestReceipt = receipt ?? status.latest ?? null;
  const armed = status.armed;
  const activeMode = armed ? status.mode ?? settings.mode : settings.mode;
  const trialMode = activeMode === "trial";
  const validTrialRecipient = /^\+1\d{10}$/.test(settings.phone.trim());
  const setupComplete = trialMode
    ? validTrialRecipient
    : Boolean(settings.from.trim() && settings.phone.trim());
  const configuredRecipientMatches = samePhone(settings.phone, status.recipient);
  const needsModeUpdate = armed && Boolean(status.mode) && status.mode !== settings.mode;
  const configuredSenderMatches = samePhone(settings.from, status.sender);
  const needsRecipientUpdate = armed && Boolean(settings.phone) && Boolean(status.recipient) && !configuredRecipientMatches;
  const needsSenderUpdate = armed && settings.mode === "standard" && status.mode !== "trial" &&
    Boolean(settings.from) && Boolean(status.sender) && !configuredSenderMatches;
  const label = statusLabel(
    armed,
    cameraStatus,
    sending,
    latestReceipt?.status,
    cooldownRemaining,
    setupComplete,
    error,
  );
  const burstRecorded = Boolean(latestReceipt && (latestReceipt.status === "queued" || latestReceipt.status === "failed" || latestReceipt.status === "unknown" || latestReceipt.status === "suppressed"));
  const canArm = setupComplete && consent && !busy && !sending && !armed;
  const cameraIsActive = cameraStatus === "monitoring";

  const arm = () => {
    if (!canArm) return;
    void configure({ ...settings, consent: true, trialAcknowledged: settings.mode === "trial" });
  };

  return (
    <section className="auto-alert panel" aria-labelledby="auto-alert-title">
      <header className="auto-alert__header">
        <div>
          <p className="auto-alert__eyebrow">AUTOMATIC SMS · LIVE MONITOR</p>
          <h2 id="auto-alert-title">Movement alert</h2>
          <p className="auto-alert__intro">See what must happen before a text request is made.</p>
        </div>
        <span className={`auto-alert__state ${stateTone(label)}`} role="status">
          <span className="auto-alert__state-mark" aria-hidden="true" />
          {label}
        </span>
      </header>

      <div className="auto-alert__body">
        <div className="auto-alert__logic">
          <div className="auto-alert__timeline" aria-label="Recent burst and SMS activity">
            <div className="auto-alert__timeline-head">
              <span className="auto-alert__section-label">LATEST ACTIVITY</span>
              {lastBurstAt !== null && <span className="mono">{formatTime(lastBurstAt)}</span>}
            </div>
            {burstRecorded ? (
              <ol className="auto-alert__receipt-timeline">
                <li>
                  <span className="auto-alert__timeline-dot" />
                  <div><strong>Movement burst</strong><span>Distinct burst recorded</span></div>
                  <time>{formatTime(latestReceipt?.burstTimes?.[0])}</time>
                </li>
                <li className="auto-alert__timeline-result">
                  <span className="auto-alert__timeline-dot is-result" />
                  <div>
                    <strong>{latestReceipt?.status === "queued" ? "SMS request queued" : latestReceipt?.status === "suppressed" ? "SMS not requested" : latestReceipt?.status === "failed" ? "SMS request failed" : "SMS outcome unknown"}</strong>
                    <span>{latestReceipt?.status === "queued" ? "Provider accepted the request; delivery is not confirmed." : latestReceipt?.status === "suppressed" ? "Five-minute repeat limit prevented another request." : latestReceipt?.error || "Check status for the latest available result."}</span>
                    {latestReceipt?.mode && <span>{latestReceipt.mode === "trial" ? "Trial preset request" : "Standard route request"}</span>}
                  </div>
                  <time>{formatTime(latestReceipt?.recordedAt)}</time>
                </li>
              </ol>
            ) : (
              <p className="auto-alert__subtle">No movement burst recorded in this session. One distinct burst, at any point, is enough to request an SMS.</p>
            )}
          </div>
        </div>

        <aside className="auto-alert__setup">
          <div className="auto-alert__recipient">
            <span className="auto-alert__section-label">SMS ROUTING · TWILIO</span>
            {activeMode === "trial" && <span className="tag pending" aria-label="Twilio trial route">TRIAL · FIXED PRESET</span>}
            <strong>
              Sender {activeMode === "trial"
                ? "Twilio trial sender (provider assigned)"
                : armed ? maskedPhone(status.sender) : maskedPhone(settings.from)}
            </strong>
            <strong>Recipient {armed ? maskedPhone(status.recipient) : maskedPhone(settings.phone)}</strong>
            <span>{armed ? "Currently armed on the server" : consent ? "Route covered by your arming consent" : "Configured in Settings"}</span>
          </div>

          {(needsRecipientUpdate || needsSenderUpdate || needsModeUpdate) && (
            <div className="auto-alert__notice is-warning" role="note">
              <strong>Twilio settings differ from the armed route.</strong>
              <span>
                {needsModeUpdate && <>The armed route is {status.mode === "trial" ? "Trial" : "Standard"} mode. </>}
                {needsSenderUpdate && <>The armed sender is {maskedPhone(status.sender)}. </>}
                {needsRecipientUpdate && <>The armed recipient is {maskedPhone(status.recipient)}. </>}
                Disarm, save the updated settings, then arm again to use the changed route. The active route cannot be changed while armed.
              </span>
            </div>
          )}

          {armed ? (
            <div className="auto-alert__armed-controls">
              {sending && (
                <div className="auto-alert__notice is-progress" role="status">
                  <strong>SMS request pending</strong>
                  <span>Re-arming is unavailable until this request settles. A submitted request may still deliver even if you disarm.</span>
                </div>
              )}
              {!sending && (
                <p className="auto-alert__plain-note">Automatic SMS is armed. No per-alert approval is requested. A request already submitted may still deliver after disarming.</p>
              )}
              <button
                className="btn btn-danger auto-alert__action"
                type="button"
                onClick={() => void configure(null)}
                disabled={busy || sending}
              >
                {busy ? "Updating…" : "Disarm automatic SMS"}
              </button>
            </div>
          ) : (
            <div className="auto-alert__arm-controls">
              <div className="auto-alert__message">
                <span className="auto-alert__section-label">MESSAGE PREVIEW</span>
                  <p>{trialMode ? TRIAL_MESSAGE_PREVIEW : message}</p>
              </div>
              {!setupComplete && (
                <div className="auto-alert__notice is-warning" role="note">
                  <strong>SMS setup is incomplete.</strong>
                    <span>{trialMode
                      ? "Enter a verified US recipient in +1 followed by 10 digits in Settings."
                      : "Save a Twilio SMS sender and recipient in Settings before arming."}</span>
                </div>
              )}
                {trialMode && (
                  <div className="auto-alert__notice is-warning" role="note">
                    <strong>Trial route limitations</strong>
                    <span>Twilio supplies the sender and fixed preset wording. This preset has no First Guard event details, uses trial allowance, and is limited to 5 verified US recipients during the provider’s 30-day trial. Not production security monitoring.</span>
                  </div>
                )}
              <label className="auto-alert__consent">
                <input
                  type="checkbox"
                  checked={consent}
                  onChange={(event) => setConsent(event.target.checked)}
                  disabled={busy || sending || !setupComplete}
                />
                  <span>{trialMode
                    ? `I previewed Twilio’s fixed sms_internal_alerts preset, verified this US recipient in Twilio, and consent to automatic trial messages to ${maskedPhone(settings.phone)}. I understand Twilio enforces recipient eligibility and trial limits when sending.`
                    : `I consent to automatic SMS alerts to ${maskedPhone(settings.phone)} from Twilio sender ${maskedPhone(settings.from)}, and possible service/carrier charges.`} Arming applies to this signed-in browser session.</span>
              </label>
              <button className="btn btn-primary auto-alert__action" type="button" onClick={arm} disabled={!canArm}>
                {busy ? "Arming…" : sending ? "Request pending…" : "Arm automatic SMS"}
              </button>
              <p className="auto-alert__plain-note">One-time explicit arming. Once armed, a single qualifying burst can request SMS automatically without per-alert approval.</p>
            </div>
          )}

          {!setupComplete && onSettings && (
            <button className="auto-alert__settings-link" type="button" onClick={onSettings}>
              Open Settings <span aria-hidden="true">→</span>
            </button>
          )}
        </aside>
      </div>

      <div className="auto-alert__footer">
        <div className="auto-alert__conditions">
          <p><strong>One distinct movement burst, at any point.</strong> At least 1 second of below-threshold movement must separate two bursts; continuous movement is not counted twice.</p>
          <p>Repeat SMS is limited to one attempt every five minutes. Upper-body and hip movement are generic cues, not verified kick or knob intent. Offline evaluation never sends.</p>
          <p>Clip saving still requires owner approval. Automation runs only while this browser stays open on Monitor and the camera is active; stopping or navigating away pauses it.</p>
        </div>
        <div className="auto-alert__receipt-meta">
          <div className="auto-alert__cooldown">
            <span className="auto-alert__section-label">REPEAT SMS LIMIT</span>
            <strong>{cooldownRemaining > 0 ? formatCountdown(cooldownRemaining) : "Available"}</strong>
            {cooldownRemaining > 0 && <span>until another SMS attempt</span>}
          </div>
          {latestReceipt?.messageId && (
            <div className="auto-alert__message-id">
              <span className="auto-alert__section-label">
                {latestReceipt.mode === "trial" ? "TRIAL SMS REQUEST ID" : latestReceipt.mode === "standard" ? "STANDARD SMS REQUEST ID" : "QUEUED MESSAGE ID"}
              </span>
              <code>{latestReceipt.messageId}</code>
              <span>Request recorded {formatTime(latestReceipt.recordedAt)} · provider queue acceptance is not delivery confirmation.</span>
            </div>
          )}
          <div className="auto-alert__last-burst">
            <span className="auto-alert__section-label">LAST BURST</span>
            <strong>{lastBurstAt === null ? "Not recorded" : formatTime(lastBurstAt)}</strong>
          </div>
          {cameraIsActive && armed ? (
            <span className="auto-alert__camera-note">Camera monitoring is active.</span>
          ) : armed ? (
            <span className="auto-alert__camera-note is-paused">Camera is not monitoring; automatic evaluation is paused.</span>
          ) : null}
        </div>
      </div>

      {error && (
        <div className="auto-alert__error" role="alert">
          <div><strong>Could not confirm SMS status.</strong><span>{error}</span></div>
          <button className="btn btn-quiet btn-small" type="button" onClick={() => void refresh()} disabled={busy || sending}>
            Refresh SMS status
          </button>
          <p>Refreshing checks status only. It does not send an SMS.</p>
        </div>
      )}
    </section>
  );
}
