import { useEffect, useMemo, useState } from "react";
import QRCode from "qrcode";
import { Mail, QrCode, RefreshCw, Search, X } from "lucide-react";
import { gestoDonorsApi, type GestoDonorSummary } from "../api";
import "./gesto.css";

export default function GestoDonorsPage() {
  const [donors, setDonors] = useState<GestoDonorSummary[] | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [qrDonor, setQrDonor] = useState<GestoDonorSummary | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState("");
  const [resendState, setResendState] = useState<Record<string, "sending" | "sent" | "failed">>({});

  const refresh = async () => {
    setLoading(true);
    setError("");
    try {
      const result = await gestoDonorsApi.list();
      setDonors(result.donors);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load donors.");
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => { void refresh(); }, []);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q || !donors) return donors ?? [];
    return donors.filter((d) => d.name.toLowerCase().includes(q) || d.email.toLowerCase().includes(q) || d.phone.toLowerCase().includes(q));
  }, [donors, query]);

  const openQr = async (donor: GestoDonorSummary) => {
    setQrDonor(donor);
    setQrDataUrl(await QRCode.toDataURL(donor.id, { margin: 1, width: 240 }));
  };

  const resend = async (donor: GestoDonorSummary) => {
    setResendState((s) => ({ ...s, [donor.id]: "sending" }));
    try {
      const result = await gestoDonorsApi.resendEmail(donor.id);
      setResendState((s) => ({ ...s, [donor.id]: result.emailSent ? "sent" : "failed" }));
    } catch {
      setResendState((s) => ({ ...s, [donor.id]: "failed" }));
    }
  };

  return (
    <section className="page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">GESTURE GIVING</div>
          <h1>Donors</h1>
          <p className="lede">Everyone who's registered a gesture for this event. Look someone up to view their QR again or resend it.</p>
        </div>
        <button className="btn btn-quiet" onClick={() => void refresh()} disabled={loading}>
          <RefreshCw /> {loading ? "Checking…" : "Refresh"}
        </button>
      </div>

      {error && <div className="notice error" role="alert">{error}</div>}

      <div className="form-field" style={{ maxWidth: 360 }}>
        <label htmlFor="donor-search" className="sr-only">Search donors</label>
        <input id="donor-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search by name, email, or phone" />
      </div>

      <div className="panel">
        {donors === null && loading ? (
          <p className="lede" style={{ margin: 0 }}>Loading donors…</p>
        ) : filtered.length === 0 ? (
          <div className="empty-state">
            <div className="empty-icon"><Search /></div>
            <strong>{donors?.length ? "No matches" : "No donors yet"}</strong>
            <p>{donors?.length ? "Try a different search." : "Once someone completes sign-up, they'll show up here."}</p>
          </div>
        ) : (
          <div className="gesto-donor-list">
            {filtered.map((donor) => (
              <div key={donor.id} className="gesto-donor-row">
                <div className="gesto-donor-info">
                  <strong>{donor.name}</strong>
                  <span>{donor.email} · {donor.phone}{donor.cardF6L4 ? ` · card •••• ${donor.cardF6L4.slice(-4)}` : ""} · ${donor.giftAmount.toFixed(2)}/gesture</span>
                  <span className="gesto-donor-date">Registered {new Date(donor.createdAt).toLocaleString()}</span>
                </div>
                <div className="toolbar" style={{ gap: 8 }}>
                  <button className="btn btn-light btn-small" onClick={() => void openQr(donor)}><QrCode size={14} /> View QR</button>
                  <button className="btn btn-quiet btn-small" onClick={() => void resend(donor)} disabled={resendState[donor.id] === "sending"}>
                    <Mail size={14} /> {resendState[donor.id] === "sending" ? "Sending…" : resendState[donor.id] === "sent" ? "Sent" : resendState[donor.id] === "failed" ? "Failed, retry" : "Resend email"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {qrDonor && (
        <div className="modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) setQrDonor(null); }}>
          <section className="modal" role="dialog" aria-modal="true" aria-labelledby="donor-qr-title">
            <div className="modal-head">
              <div><h2 id="donor-qr-title">{qrDonor.name}'s QR code</h2><p>{qrDonor.email}</p></div>
              <button className="icon-btn" aria-label="Close" onClick={() => setQrDonor(null)}><X /></button>
            </div>
            {qrDataUrl && <img src={qrDataUrl} alt={`${qrDonor.name}'s Gesto QR code`} width={240} height={240} style={{ borderRadius: 4, background: "#fff", padding: 10 }} />}
          </section>
        </div>
      )}
    </section>
  );
}
