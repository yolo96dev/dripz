import type { Voice } from "../engine";

// Original airy message swoosh, inspired by conversational messaging UI.
export const SEND = { duration: .19, startHz: 480, endHz: 1750, gain: .16, toneMix: .12 };
const rate = 48000;
const cache = new WeakMap<AudioContext, AudioBuffer>();
function makeBuffer(ctx: AudioContext): AudioBuffer {
  const p = SEND;
  const buffer = ctx.createBuffer(1, Math.round(rate * p.duration), rate);
  const y = buffer.getChannelData(0);
  let seed = 781, low = 0, band = 0, phase = 0, max = 0;
  for (let i = 0; i < y.length; i++) {
    const u = i / (y.length - 1);
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const noise = seed / 2147483648 - 1;
    const hz = p.startHz * Math.pow(p.endHz / p.startHz, u);
    // State-variable bandpass: a moving pocket of air, not a sharp click.
    const f = 2 * Math.sin(Math.PI * hz / rate);
    low += f * band;
    band += f * (noise - low - 0.85 * band);
    phase += 2 * Math.PI * hz / rate;
    const envelope = Math.pow(Math.sin(Math.PI * u), 1.7) * (1 - .35 * u);
    y[i] = envelope * (band + p.toneMix * Math.sin(phase));
    max = Math.max(max, Math.abs(y[i]));
  }
  for (let i = 0; i < y.length; i++) y[i] *= p.gain / Math.max(max, 1e-9);
  return buffer;
}
export function send({ ctx, out, time }: Voice): void {
  let buffer = cache.get(ctx);
  if (!buffer) { buffer = makeBuffer(ctx); cache.set(ctx, buffer); }
  const source = ctx.createBufferSource();
  source.buffer = buffer; source.connect(out);
  source.onended = () => source.disconnect();
  source.start(time);
}
