import type { Voice } from '../engine';

// DRIPZ tactile tap: a single rounded impact, no switch release or beep.
export const CLICK = {
  duration: .065,
  bodyHz: 290,
  endHz: 190,
  bodyDecay: .009,
  textureDecay: .0028,
  texture: .12,
  peak: .222,
};

const cache = new WeakMap<AudioContext, AudioBuffer>();

function makeClick(ctx: AudioContext): AudioBuffer {
  const p = CLICK;
  const rate = ctx.sampleRate;
  const buffer = ctx.createBuffer(1, Math.ceil(rate * p.duration), rate);
  const samples = buffer.getChannelData(0);
  let seed = 59, low = 0, phase = 0, max = 0;
  const filter = 1 - Math.exp(-2 * Math.PI * 1150 / rate);
  for (let i = 0; i < samples.length; i++) {
    const t = i / rate;
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    low += filter * (seed / 2147483648 - 1 - low);
    const hz = p.endHz + (p.bodyHz - p.endHz) * Math.exp(-t / .007);
    phase += 2 * Math.PI * hz / rate;
    const attack = 1 - Math.exp(-t / .0012);
    const body = Math.sin(phase) * Math.exp(-t / p.bodyDecay);
    const texture = low * p.texture * Math.exp(-t / p.textureDecay);
    const fade = Math.min(1, (p.duration - t) / .005);
    const v = attack * (body + texture) * fade;
    samples[i] = v;
    max = Math.max(max, Math.abs(v));
  }
  for (let i = 0; i < samples.length; i++) {
    samples[i] *= p.peak / Math.max(max, 1e-9);
  }
  return buffer;
}

export function click({ ctx, out, time }: Voice): void {
  let buffer = cache.get(ctx);
  if (!buffer) {
    buffer = makeClick(ctx);
    cache.set(ctx, buffer);
  }
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.connect(out);
  source.onended = () => source.disconnect();
  source.start(time);
}
