import type { FormEvent } from "react";
import type { useSmsSetup } from "../api";

type SmsRoute = { from: string; phone: string };

type TwilioSetupCardProps = {
  settings: SmsRoute;
  onChange: (value: SmsRoute) => void;
  onSave: (event: FormEvent) => Promise<void>;
  consent: boolean;
  onConsent: (value: boolean) => void;
  setup: ReturnType<typeof useSmsSetup>;
};

const internationalPhonePattern = /^\+[1-9][0-9]{7,14}$/;

export default function TwilioSetupCard({
  settings,
  onChange,
  onSave,
  consent,
  onConsent,
  setup,
}: TwilioSetupCardProps) {
  const readiness = setup.readiness;
  const validSender =
    internationalPhonePattern.test(settings.from.trim()) &&
    Boolean(readiness?.senders.some((sender) => sender.phoneNumber === settings.from.trim()));
  const validRecipient = internationalPhonePattern.test(settings.phone.trim());
  const canSave = validSender && validRecipient && consent && !setup.loading;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (canSave) void onSave(event);
  };

  return (
    <section className="panel settings-card" aria-labelledby="twilio-setup-title">
      <h2 id="twilio-setup-title">Twilio SMS setup</h2>
      <p>Choose an owned SMS-capable sender and the recipient for automatic alerts.</p>

      {setup.loading && (
        <div className="notice info" role="status">
          {readiness ? "Refreshing Twilio readiness or saving the SMS settings…" : "Checking the server’s Twilio connection and available senders…"}
        </div>
      )}

      {!setup.loading && !readiness && !setup.error && (
        <div className="notice info" role="status">
          Twilio readiness has not been checked yet. Check the connection to see available senders.
        </div>
      )}

      {readiness && !readiness.configured && (
        <div className="notice info" role="status">
          {readiness.configurationError || "Twilio credentials are not configured on the server."} Credentials are never entered or stored in this form.
        </div>
      )}

      {readiness && readiness.configured && readiness.senders.length === 0 && (
        <div className="notice info" role="status">
          Twilio is connected, but no eligible SMS senders were returned. Make an SMS-capable number available to this Twilio account, then check again.
        </div>
      )}

      {readiness?.configured && readiness.senders.length > 0 && (
        <div className="notice success" role="status">
          Twilio connection is ready. {readiness.senders.length} SMS-capable sender{readiness.senders.length === 1 ? "" : "s"} available.
        </div>
      )}

      {setup.error && (
        <div className="notice error" role="alert">
          <strong>Twilio connection check or save failed.</strong> {setup.error}
        </div>
      )}

      <form onSubmit={submit} noValidate>
        <div className="form-field">
          <label htmlFor="twilio-sender">Twilio SMS sender number</label>
          <input
            id="twilio-sender"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            list="twilio-sender-suggestions"
            value={settings.from}
            onChange={(event) => onChange({ ...settings, from: event.target.value.trim() })}
            disabled={setup.loading}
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
          <span id="twilio-sender-help">Use a sender listed for this account. International format, starting with + and country code.</span>
        </div>

        <div className="form-field">
          <label htmlFor="twilio-recipient">Alert recipient number</label>
          <input
            id="twilio-recipient"
            type="tel"
            inputMode="tel"
            autoComplete="tel"
            value={settings.phone}
            onChange={(event) => onChange({ ...settings, phone: event.target.value.trim() })}
            disabled={setup.loading}
            placeholder="Example: +442071838750"
            pattern="[+][1-9][0-9]{7,14}"
            aria-describedby="twilio-recipient-help"
            required
          />
          <span id="twilio-recipient-help">Enter the number that should receive automatic alerts, with + and country code.</span>
        </div>

        <label className="checkline">
          <input
            type="checkbox"
            checked={consent}
            disabled={setup.loading}
            onChange={(event) => onConsent(event.target.checked)}
          />
          <span>I confirm the recipient has consented to receive these automatic SMS alerts, and I control or am authorized to use this recipient number.</span>
        </label>

        <div className="notice info">
          Saving checks that the selected sender belongs to this Twilio account and stores the sender and recipient settings; it does not send any message. After saving, arm automatic SMS above once. Qualifying alerts then do not ask for per-alert approval.
        </div>
        <div className="notice info">
          Trial accounts may require a verified recipient (“To”) in Twilio. US sender registration requirements or account balance can also block delivery. A queued request means Twilio accepted the request, not that a message was delivered.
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
