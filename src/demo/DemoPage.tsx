import { useState } from "react";
import UploadDemo from "./UploadDemo";
import LiveDemo from "./LiveDemo";
import "./demo.css";

export default function DemoPage() {
  const [tab, setTab] = useState<"upload" | "live">("upload");
  return (
    <section className="demo-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">PRESENTATION MODE / NOT THE PRODUCTION PIPELINE</div>
          <h1>Demo</h1>
        </div>
      </div>
      <div className="demo-tabs">
        <button type="button" className={`demo-tab${tab === "upload" ? " active" : ""}`} onClick={() => setTab("upload")}>Upload clip</button>
        <button type="button" className={`demo-tab${tab === "live" ? " active" : ""}`} onClick={() => setTab("live")}>Live camera</button>
      </div>
      {tab === "upload" ? <UploadDemo /> : <LiveDemo />}
    </section>
  );
}
