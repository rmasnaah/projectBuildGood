import { useState } from "react";
import { CheckCircle2, ExternalLink, Pencil, RefreshCw, Search } from "lucide-react";
import { useGestoSetup, type LaunchGoodCampaign } from "../api";
import "./gesto.css";

function formatCurrency(amount: number, currency: string): string {
  try { return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 0 }).format(amount); }
  catch { return `${Math.round(amount)} ${currency}`; }
}

function CampaignCard({ campaign, selected, pending, disabled, onChoose }: {
  campaign: LaunchGoodCampaign; selected: boolean; pending: boolean; disabled: boolean; onChoose: () => void;
}) {
  return (
    <label className={`gesto-campaign-card ${selected ? "selected" : ""} ${campaign.imageUrl ? "has-hero" : ""}`}>
      <input type="radio" name="gesto-campaign" className="sr-only" checked={selected} disabled={disabled} onChange={onChoose} />
      {campaign.imageUrl && (
        <div className="gesto-campaign-hero" style={{ backgroundImage: `url(${campaign.imageUrl})` }}>
          <div className="gesto-campaign-hero-scrim">
            <strong>{campaign.title}</strong>
            <div className="gesto-campaign-badges">
              {selected && <span className="tag approved"><CheckCircle2 size={12} /> Active for this event</span>}
              {pending && <span className="tag">Saving…</span>}
            </div>
          </div>
        </div>
      )}
      <div className="gesto-campaign-body">
        {!campaign.imageUrl && (
          <div className="gesto-campaign-title-row">
            <strong>{campaign.title}</strong>
            {selected && <span className="tag approved"><CheckCircle2 size={12} /> Active for this event</span>}
            {pending && <span className="tag">Saving…</span>}
          </div>
        )}
        <div className="movement-bar"><span style={{ width: `${Math.min(100, campaign.fundedPercentage)}%` }} /></div>
        <div className="gesto-campaign-stats">
          <span>{formatCurrency(campaign.raisedAmount, campaign.currency)} raised of {formatCurrency(campaign.goalAmount, campaign.currency)}</span>
          <span>{campaign.donationCount} donation{campaign.donationCount === 1 ? "" : "s"}</span>
          {campaign.daysLeft > 0 && <span>{campaign.daysLeft} day{campaign.daysLeft === 1 ? "" : "s"} left</span>}
        </div>
        {campaign.url && <a className="text-link" href={campaign.url} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>View on LaunchGood <ExternalLink size={12} /></a>}
      </div>
    </label>
  );
}

export default function GestoPage() {
  const gesto = useGestoSetup(true);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);

  const clearSearch = () => { setQuery(""); void gesto.search(""); };

  const chooseCampaign = async (campaignId: string) => {
    if (campaignId === gesto.selectedId) return;
    setSavingId(campaignId);
    try {
      await gesto.select(campaignId);
      setPickerOpen(false);
      clearSearch();
    } catch { /* gesto.error already holds the message */ }
    finally { setSavingId(null); }
  };

  const submitSearch = (e: React.FormEvent) => {
    e.preventDefault();
    void gesto.search(query);
  };

  const knownIds = new Set([...gesto.campaigns, ...(gesto.searchResults ?? [])].map((c) => c.id));
  const selectedElsewhere = gesto.selectedCampaign && !knownIds.has(gesto.selectedCampaign.id) ? gesto.selectedCampaign : null;
  const showPicker = pickerOpen || (!gesto.loading && !gesto.selectedCampaign);

  return (
    <section className="page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">GESTURE GIVING</div>
          <h1>Gesto</h1>
          <p className="lede">Pick the LaunchGood campaign this event's gesture kiosk is for. Its title and progress show on the kiosk screen.</p>
        </div>
        <div className="toolbar" style={{ gap: 8 }}>
          <a className="btn btn-light" href="/gesto/register" target="_blank" rel="noreferrer">Create QR Code</a>
          <a className="btn btn-light" href="/gesto/kiosk" target="_blank" rel="noreferrer">Open kiosk</a>
          <a className="btn btn-light" href="/gesto/donors">QR Code</a>
          <button className="btn btn-quiet" onClick={() => void gesto.refresh()} disabled={gesto.loading}>
            <RefreshCw /> {gesto.loading ? "Checking…" : "Refresh"}
          </button>
        </div>
      </div>

      {gesto.configured === false && (
        <div className="notice info" role="status">
          LaunchGood is not configured on the server. Add <code>LAUNCHGOOD_CLIENT_ID</code> and <code>LAUNCHGOOD_CLIENT_SECRET</code> as environment variables, then refresh.
        </div>
      )}
      {gesto.error && <div className="notice error" role="alert">{gesto.error}</div>}

      {gesto.configured && !showPicker && gesto.selectedCampaign && (
        <div className="panel">
          <div className="eyebrow">ACTIVE FOR THIS EVENT</div>
          <div className="gesto-campaign-list">
            <CampaignCard campaign={gesto.selectedCampaign} selected disabled pending={false} onChoose={() => undefined} />
          </div>
          <button className="btn btn-quiet" style={{ marginTop: 14 }} onClick={() => setPickerOpen(true)}>
            <Pencil /> Change campaign
          </button>
        </div>
      )}

      {gesto.configured && showPicker && (
        <>
          <form className="toolbar" onSubmit={submitSearch} style={{ marginBottom: 14 }}>
            <div className="form-field" style={{ flex: 1, marginBottom: 0 }}>
              <label htmlFor="gesto-search" className="sr-only">Search LaunchGood campaigns</label>
              <input id="gesto-search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search any public LaunchGood campaign by keyword" />
            </div>
            <button className="btn btn-light" type="submit" disabled={gesto.searching || !query.trim()}>
              <Search /> {gesto.searching ? "Searching…" : "Search"}
            </button>
            {gesto.searchResults && <button type="button" className="btn btn-quiet" onClick={clearSearch}>Clear</button>}
            {gesto.selectedCampaign && <button type="button" className="btn btn-quiet" onClick={() => { setPickerOpen(false); clearSearch(); }}>Cancel</button>}
          </form>

          {selectedElsewhere && (
            <div className="panel" style={{ marginBottom: 14 }}>
              <div className="eyebrow">CURRENTLY ACTIVE</div>
              <div className="gesto-campaign-list">
                <CampaignCard campaign={selectedElsewhere} selected disabled pending={false} onChoose={() => undefined} />
              </div>
            </div>
          )}

          {gesto.searchResults && (
            <div className="panel" style={{ marginBottom: 14 }}>
              <div className="eyebrow">SEARCH RESULTS</div>
              {gesto.searchResults.length === 0 ? (
                <p className="lede" style={{ margin: 0 }}>No public LaunchGood campaigns matched that search.</p>
              ) : (
                <div className="gesto-campaign-list" role="radiogroup" aria-label="Search results">
                  {gesto.searchResults.map((campaign) => (
                    <CampaignCard
                      key={campaign.id} campaign={campaign} selected={campaign.id === gesto.selectedId}
                      pending={savingId === campaign.id} disabled={gesto.loading || savingId !== null}
                      onChoose={() => void chooseCampaign(campaign.id)}
                    />
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}
