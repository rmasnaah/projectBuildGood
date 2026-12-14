const SCRIPT_SRC = "https://secure.helcim.app/helcim-pay/services/start.js";

type HelcimPayWindow = Window & {
  appendHelcimPayIframe?: (token: string) => void;
  removeHelcimPayIframe?: () => void;
};

let scriptPromise: Promise<void> | null = null;
function loadScript(): Promise<void> {
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${SCRIPT_SRC}"]`)) { resolve(); return; }
    const script = document.createElement("script");
    script.src = SCRIPT_SRC;
    script.onload = () => resolve();
    script.onerror = () => reject(new Error("Could not load Helcim's payment script."));
    document.head.appendChild(script);
  });
  return scriptPromise;
}

export type HelcimCardCapture = { dataJson: string; hash: string };

/** Opens Helcim's own hosted iframe for card entry. Card data goes straight
 * to Helcim; this page only ever sees the signed result (validated again,
 * server-side, in server/helcim.ts). */
export async function captureCard(checkoutToken: string): Promise<HelcimCardCapture> {
  await loadScript();
  const helcimWindow = window as HelcimPayWindow;
  if (!helcimWindow.appendHelcimPayIframe) throw new Error("Helcim's payment script did not initialize.");
  return new Promise((resolve, reject) => {
    const eventName = `helcim-pay-js-${checkoutToken}`;
    const cleanup = () => {
      window.removeEventListener("message", onMessage);
      helcimWindow.removeHelcimPayIframe?.();
    };
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { eventName?: string; eventStatus?: string; eventMessage?: string } | undefined;
      if (!data || data.eventName !== eventName) return;
      if (data.eventStatus === "ABORTED") {
        cleanup();
        reject(new Error(typeof data.eventMessage === "string" ? data.eventMessage : "Card entry was cancelled."));
        return;
      }
      if (data.eventStatus === "SUCCESS") {
        cleanup();
        try {
          // Helcim nests one level deeper than their own docs show: eventMessage
          // parses to { data: { hash, data: {...transaction fields...} } }, not
          // { hash, data } directly. Confirmed by inspecting a real response.
          const parsed = JSON.parse(String(data.eventMessage)) as { data: { data: unknown; hash: string } };
          resolve({ dataJson: JSON.stringify(parsed.data.data), hash: parsed.data.hash });
        } catch {
          reject(new Error("Helcim returned an unreadable response."));
        }
      }
    };
    window.addEventListener("message", onMessage);
    helcimWindow.appendHelcimPayIframe!(checkoutToken);
  });
}
