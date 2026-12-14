import { useEffect, useState } from "react";
import { ArrowDownToLine, KeyRound, LockKeyhole, Trash2, X } from "lucide-react";
import { MIN_PASSPHRASE_LENGTH } from "./evidence-crypto";
import type { UnlockedSegment, useRawEvidence } from "./useRawEvidence";

type Evidence = ReturnType<typeof useRawEvidence>;
const clock = (ms: number) => new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" }).format(new Date(ms));

/** Settings card: create or remove the owner's raw-evidence vault. */
export function EvidenceVaultCard({ evidence, cameraActive }: { evidence: Evidence; cameraActive: boolean }) {
  const [pass, setPass] = useState("");
  const [confirmPass, setConfirmPass] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const create = async (e: React.FormEvent) => {
    e.preventDefault(); setError("");
    if (pass !== confirmPass) { setError("The passphrases do not match."); return; }
    setBusy(true);
    try { await evidence.setup(pass); setPass(""); setConfirmPass(""); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not create the vault."); }
    finally { setBusy(false); }
  };
  return <section className="panel settings-card">
    <div className="panel-title" style={{ marginBottom: 8 }}><LockKeyhole /> RAW EVIDENCE (BREAK-GLASS)</div>
    <p>Only when a movement flag fires, the raw camera video from 2 minutes before to 2 minutes after is encrypted and kept on this device for 24 hours, then deleted. With no flag, no raw video is saved. No audio. Never uploaded.</p>
    {evidence.storageError && <div className="notice error">{evidence.storageError}</div>}
    {evidence.vaultReady === null ? <p>Checking this browser…</p> : evidence.vaultReady ? <>
      <div className="setting-row"><div><strong>Vault</strong><span>On. Only your passphrase can unlock saved footage.{cameraActive ? " Applies from the next camera start." : ""}</span></div><span className="tag approved">ENCRYPTED</span></div>
      <div className="setting-row"><div><strong>Turn off and erase</strong><span>Deletes all raw evidence and the keys.</span></div>
        <button className="btn btn-danger btn-small" onClick={() => { if (confirm("Delete all raw evidence and the vault keys? This cannot be undone.")) void evidence.forget(); }}><Trash2 /> Erase vault</button></div>
    </> : <form onSubmit={create}>
      <div className="form-field"><label htmlFor="vault-pass">Unlock passphrase (at least {MIN_PASSPHRASE_LENGTH} characters)</label><input id="vault-pass" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} minLength={MIN_PASSPHRASE_LENGTH} required /></div>
      <div className="form-field"><label htmlFor="vault-pass2">Repeat passphrase</label><input id="vault-pass2" type="password" autoComplete="new-password" value={confirmPass} onChange={(e) => setConfirmPass(e.target.value)} required /></div>
      <label style={{ display: "flex", gap: 8, fontSize: 12, marginBottom: 10 }}><input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} /> I understand a lost passphrase cannot be recovered, and the footage will be unreadable.</label>
      {error && <div className="notice error" role="alert">{error}</div>}
      <button className="btn btn-primary btn-small" disabled={busy || !understood}><KeyRound /> {busy ? "Creating keys…" : "Turn on raw evidence"}</button>
    </form>}
  </section>;
}

/** Owner unlocks one incident's raw footage. Decrypted video lives only in memory until downloaded. */
export function EvidenceUnlockModal({ evidence, incidentId, onClose }: { evidence: Evidence; incidentId: string; onClose: () => void }) {
  const [pass, setPass] = useState("");
  const [segments, setSegments] = useState<UnlockedSegment[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => () => segments?.forEach((s) => URL.revokeObjectURL(s.url)), [segments]);
  const unlock = async (e: React.FormEvent) => {
    e.preventDefault(); setError(""); setBusy(true);
    try { setSegments(await evidence.unlock(incidentId, pass)); setPass(""); }
    catch (err) { setError(err instanceof Error ? err.message : "Could not unlock."); }
    finally { setBusy(false); }
  };
  const erase = async () => {
    if (!confirm("Delete this incident's raw evidence now?")) return;
    await evidence.deleteIncident(incidentId);
    onClose();
  };
  return <div className="modal-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <section className="modal" role="dialog" aria-modal="true" aria-labelledby="evidence-title">
      <div className="modal-head"><div><div className="eyebrow">BREAK-GLASS</div><h2 id="evidence-title">Raw evidence</h2><p>Unmasked video, decrypted in this browser only. It shows possible activity, not a confirmed crime.</p></div>
        <button className="icon-btn" aria-label="Close" onClick={onClose}><X /></button></div>
      {!segments ? <form onSubmit={unlock}>
        <div className="form-field"><label htmlFor="unlock-pass">Vault passphrase</label><input id="unlock-pass" type="password" autoFocus autoComplete="current-password" value={pass} onChange={(e) => setPass(e.target.value)} required /></div>
        {error && <div className="notice error" role="alert">{error}</div>}
        <div className="modal-actions"><button type="button" className="btn btn-quiet" onClick={onClose}>Cancel</button><button className="btn btn-primary" disabled={busy || !pass}>{busy ? "Unlocking…" : "Unlock"}</button></div>
      </form> : segments.length === 0 ? <div className="notice info">No raw footage remains for this event. It may have expired (24 hours), been deleted, or not been saved.</div> : <>
        <div style={{ display: "grid", gap: 10, maxHeight: "60vh", overflowY: "auto" }}>{segments.map((s, i) => <div key={s.url}>
          <div className="mono" style={{ fontSize: 10, marginBottom: 4 }}>{clock(s.startedAt)} – {clock(s.endedAt)}</div>
          <video controls src={s.url} style={{ width: "100%", borderRadius: 4, background: "#040d0b" }} />
          <a className="text-link" href={s.url} download={`ai-guard-raw-${incidentId}-${i + 1}.webm`}><ArrowDownToLine size={12} /> Download (unencrypted copy)</a>
        </div>)}</div>
      </>}
      {segments && <div className="modal-actions"><button className="btn btn-danger" onClick={() => void erase()}><Trash2 /> Delete now</button><button className="btn btn-quiet" onClick={onClose}>Close</button></div>}
    </section></div>;
}
