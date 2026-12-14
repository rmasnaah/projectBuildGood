import type { FormEvent } from "react";
import type { SmsSettings } from "./sms";
import { sameSmsSettings, TRIAL_MESSAGE_PREVIEW, TRIAL_TEMPLATE } from "./sms";
import type { useSmsSetup } from "../api";

type TwilioSetupCardProps = {
  settings: SmsSettings;
  onChange: (value: SmsSettings) => void;
  onSave: (event: FormEvent) => Promise<void>;
  consent: boolean;
  onConsent: (value: boolean) => void;
  setup: ReturnType<typeof useSmsSetup>;
};

const internationalPhonePattern = /^\+[1-9][0-9]{7,14}$/;
const trialRecipientPattern = /^\+1\d{10}$/;

export default function TwilioSetupCard({
  settings,
  onChange,
  onSave,
  consent,
  onConsent,
  setup,
}: TwilioSetupCardProps) {
  const readiness = setup.readiness;
  const trialMode = settings.mode === "trial";
  const validSender =
    internationalPhonePattern.test(settings.from.trim()) &&
    Boolean(readiness?.senders.some((sender) => sender.phoneNumber === settings.from.trim()));
  const validRecipient = trialMode
    ? trialRecipientPattern.test(settings.phone.trim())
    : internationalPhonePattern.test(settings.phone.trim());
  const trialBlocked = trialMode && readiness?.accountType === "Full";
  const canSave = Boolean(readiness?.configured) && !trialBlocked &&
    validRecipient && (trialMode || validSender) && consent && !setup.loading;
  const savedRouteDiffers = Boolean(
    readiness?.setup && !sameSmsSettings(readiness.setup, settings),
  );

  const updateSettings = (value: SmsSettings) => {
    onConsent(false);
    onChange(value);
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (canSave) void onSave(event);
  };

  return (
    <section className="panel settings-card" aria-labelledby="twilio-setup-title">
      <h2 id="twilio-setup-title">Twilio SMS setup</h2>
      <p>Choose how Twilio will route automatic movement-alert messages. Saving never sends a message or arms alerts.</p>

      {setup.loading && (
        <div className="notice info" role="status">
          {readiness ? "Refreshing Twilio readiness or saving the SMS settings…" : "Checking the server’s Twilio connection and available senders…"}
        </div>
      )}
      {!setup.loading && !readiness && !setup.error && (
        <div className="notice info" role="status">
          Twilio readiness has not been checked yet. Check the connection before saving.
        </div>
      )}
      {readiness && !readiness.configured && (
        <div className="notice info" role="status">
          {readiness.configurationError || "Twilio credentials are not configured on the server."} Credentials are never entered or stored in this form.
        </div>
      )}
      {readiness?.configured && (
        <div className={`notice ${readiness.senders.length > 0 ? "success" : "info"}`} role="status">
          Twilio connection is ready. {readiness.senders.length
            ? `${readiness.senders.length} SMS-capable sender${readiness.senders.length === 1 ? "" : "s"} available.`
            : trialMode
              ? "Trial routing does not require an owned sender number; Twilio supplies its trial sender."
              : "No eligible SMS sender was returned. Standard mode requires an SMS-capable sender."}
        </div>
      )}
      {setup.error && (
        <div className="notice error" role="alert">
          <strong>Twilio connection check or save failed.</strong> {setup.error}
        </div>
      )}

      <form onSubmit={submit} noValidate>
        <fieldset disabled={setup.loading} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
          <legend className="form-field" style={{ fontSize: 10, fontWeight: 800, color: "var(--muted)" }}>SMS route</legend>
          <div className="toolbar" role="radiogroup" aria-label="SMS route mode">
            <label className="checkline" style={{ marginTop: 0 }}>
              <input
                type="radio"
                name="twilio-mode"
                value="trial"
                checked={trialMode}
                onChange={() => updateSettings({ ...settings, mode: "trial" })}
              />
              <span><strong>Twilio free trial</strong><br />Fixed provider preset; no owned sender required</span>
            </label>
            <label className="checkline" style={{ marginTop: 0 }}>
              <input
                type="radio"
                name="twilio-mode"
                value="standard"
                checked={!trialMode}
                onChange={() => updateSettings({ ...settings, mode: "standard" })}
              />
              <span><strong>Standard account</strong><br />Use an SMS-capable sender on this account</span>
            </label>
          </div>

          {trialMode ? (
            <div className="notice info" role="note">
              <strong>Trial-only fixed preset: <code>{TRIAL_TEMPLATE}</code></strong>
              <p>Twilio automatically supplies the trial sender. You do not need to own or select a From number.</p>
              <p>{TRIAL_MESSAGE_PREVIEW}</p>
              <p>First Guard cannot add its custom security warning or event details to this preset. Trial sends consume the account’s trial allowance. Twilio’s trial is limited to at most 5 verified US recipients and a 30-day trial period; this is not production security monitoring.</p>
              <p>
                Twilio enforces recipient eligibility when sending; First Guard does not verify the recipient.
                {" "}<a href="https://www.twilio.com/docs/usage/trials/try-out-sms" target="_blank" rel="noreferrer">Twilio trial SMS guide</a>
                {" · "}<a href="https://console.twilio.com/" target="_blank" rel="noreferrer">Open Twilio Console</a>
              </p>
            </div>
          ) : (
            <div className="form-field">
              <label htmlFor="twilio-sender">Twilio SMS sender number</label>
              <input
                id="twilio-sender"
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                list="twilio-sender-suggestions"
                value={settings.from}
                onChange={(event) => updateSettings({ ...settings, from: event.target.value.trim() })}
                placeholder="Example: +14155550123"
                pattern="[+][1-9][0-9]{7,14}"
                aria-describedby="twilio-sender-help"
                required
              />
              <datalist id="twilio-sender-suggestions">
                {readiness?.senders.map((sender) => (
                  <option key={sender.phoneNumber} value={sender.phoneNumber}>
                    {sender.friendlyName || sender.phoneNumber}
                  </option>
                ))}
              </datalist>
              <span id="twilio-sender-help">Choose a sender listed for this account. International format, starting with + and country code.</span>
            </div>
          )}

          <div className="form-field">
            <label htmlFor="twilio-recipient">{trialMode ? "Verified US recipient number" : "Alert recipient number"}</label>
            <input
              id="twilio-recipient"
              type="tel"
              inputMode="tel"
              autoComplete="tel"
              value={settings.phone}
              onChange={(event) => updateSettings({ ...settings, phone: event.target.value.trim() })}
              placeholder={trialMode ? "Example: +14155550123" : "Example: +442071838750"}
              pattern={trialMode ? "[+]1[0-9]{10}" : "[+][1-9][0-9]{7,14}"}
              aria-describedby="twilio-recipient-help"
              required
            />
            <span id="twilio-recipient-help">
              {trialMode
                ? "Enter +1 followed by 10 digits. The number must be verified in Twilio; Twilio enforces this when sending."
                : "Enter the number that should receive automatic alerts, with + and country code."}
            </span>
          </div>

          <label className="checkline">
            <input
              type="checkbox"
              checked={consent}
              onChange={(event) => onConsent(event.target.checked)}
            />
            <span>
              {trialMode
                ? `I verified this US recipient in Twilio, previewed the ${TRIAL_TEMPLATE} preset, and consent to receiving these trial test messages.`
                : "I confirm the recipient has consented to receive these automatic SMS alerts, and I control or am authorized to use this recipient number."}
            </span>
          </label>
        </fieldset>

        {trialBlocked && (
          <div className="notice error" role="alert">
            Twilio reports a Full account. Trial mode is unavailable for this account; choose Standard account to continue.
          </div>
        )}
        {savedRouteDiffers && (
          <div className="notice info" role="note">
            The saved route differs from this draft. Save these changes, then disarm and arm again to use the updated route.
          </div>
        )}
        <div className="notice info">
          Saving stores route settings only; it does not send a message or arm alerts. Twilio may reject an unverified or otherwise ineligible trial recipient when a send is attempted.
        </div>
        <div className="toolbar">
          <button className="btn btn-primary" type="submit" disabled={!canSave}>
            {setup.loading ? "Saving…" : "Save SMS settings"}
          </button>
          <button
            className="btn btn-quiet"
            type="button"
            onClick={() => void setup.refresh()}
            disabled={setup.loading}
          >
            {setup.loading ? "Checking…" : "Check Twilio connection"}
          </button>
        </div>
      </form>
    </section>
  );
}
