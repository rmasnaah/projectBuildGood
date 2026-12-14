// Fully synthesized via the Web Audio API, same reasoning as src/gesto/chime.ts:
// no external audio file, nothing to license or host. Browsers require a real
// user gesture before audio can play; unlockAudio() is called from the
// owner's own sign-in submit, well before any alarm could plausibly trigger.
let audioCtx: AudioContext | null = null;
let sirenInterval: number | null = null;
let sirenOsc: OscillatorNode | null = null;
let sirenGain: GainNode | null = null;

export function unlockAudio() {
  if (!audioCtx) {
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return;
    audioCtx = new Ctor();
  }
  if (audioCtx.state === "suspended") void audioCtx.resume();
}

/** A classic alternating two-tone siren, looped until stopSiren() is called.
 * Square wave (not sine) and a limiter so the gain can be pushed hard without
 * the speaker just clipping/distorting instead of getting louder. */
export function startSiren() {
  const ctx = audioCtx;
  if (!ctx || sirenOsc) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -10;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.002;
  limiter.release.value = 0.1;
  osc.type = "square";
  gain.gain.value = 0.9;
  osc.connect(gain).connect(limiter).connect(ctx.destination);
  osc.start();
  sirenOsc = osc;
  sirenGain = gain;
  let high = true;
  const sweep = () => {
    if (!sirenOsc) return;
    sirenOsc.frequency.linearRampToValueAtTime(high ? 1100 : 700, ctx.currentTime + 0.35);
    high = !high;
  };
  sweep();
  sirenInterval = window.setInterval(sweep, 350);
}

export function stopSiren() {
  if (sirenInterval !== null) { window.clearInterval(sirenInterval); sirenInterval = null; }
  sirenGain?.gain.setTargetAtTime(0, audioCtx?.currentTime ?? 0, 0.05);
  const osc = sirenOsc;
  sirenOsc = null;
  sirenGain = null;
  if (osc) window.setTimeout(() => { try { osc.stop(); } catch { /* already stopped */ } }, 150);
}
