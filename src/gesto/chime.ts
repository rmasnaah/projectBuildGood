// Fully synthesized via the Web Audio API -- no external audio file, so
// there's nothing to license, host, or fetch. Browsers require a genuine user
// gesture before audio can play; call unlockAudio() from a real click/tap
// handler once (the kiosk's "tap to start" screen) before relying on playback.
let audioCtx: AudioContext | null = null;

export function unlockAudio() {
  if (!audioCtx) {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    audioCtx = new Ctor();
  }
  if (audioCtx.state === "suspended") void audioCtx.resume();
}

/** A short ascending four-note bell arpeggio -- a "reward" chime for a successful gesture-gift. */
export function playThankYouChime() {
  const ctx = audioCtx;
  if (!ctx) return;
  const notes = [523.25, 659.25, 783.99, 1046.5]; // C5, E5, G5, C6
  const start = ctx.currentTime;
  for (const [i, freq] of notes.entries()) {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    const t = start + i * 0.09;
    gain.gain.setValueAtTime(0, t);
    gain.gain.linearRampToValueAtTime(0.25, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
    osc.connect(gain).connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.4);
  }
}
