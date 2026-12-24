import type { Voice } from "../engine";

// Original soft two-note reply chime. No sampled Apple audio.
export const RECEIVE = { firstHz: 660, secondHz: 880, gap: .065, duration: .18, gain: .13, attack: .009, decay: .048, shimmer: .13 };
const rate = 48000;
const cache = new WeakMap<AudioContext, AudioBuffer>();
function makeBuffer(ctx: AudioContext): AudioBuffer {
  const p = RECEIVE;
  const buffer = ctx.createBuffer(1, Math.ceil(rate * (p.gap + p.duration)), rate);
  const y = buffer.getChannelData(0);
  let max = 0;
  for (let i = 0; i < y.length; i++) {
    let v = 0;
    for (const [offset, hz, level] of [[0, p.firstHz, .75], [p.gap, p.secondHz, 1]]) {
      const t = i / rate - offset;
      if (t < 0 || t >= p.duration) continue;
      const attack = Math.min(1, t / p.attack);
      const tail = Math.min(1, (p.duration - t) / .025);
      const envelope = Math.sin(attack * Math.PI / 2) * Math.exp(-t / p.decay) * tail;
      const phase = 2 * Math.PI * hz * t;
      v += level * envelope * (Math.sin(phase) + p.shimmer * Math.exp(-t / .022) * Math.sin(phase * 2));
    }
    y[i] = v; max = Math.max(max, Math.abs(v));
  }
  for (let i = 0; i < y.length; i++) y[i] *= p.gain / Math.max(max, 1e-9);
  return buffer;
}
export function receive({ ctx, out, time }: Voice): void {
  let buffer = cache.get(ctx);
  if (!buffer) { buffer = makeBuffer(ctx); cache.set(ctx, buffer); }
  const source = ctx.createBufferSource();
  source.buffer = buffer; source.connect(out);
  source.onended = () => source.disconnect();
  source.start(time);
}
