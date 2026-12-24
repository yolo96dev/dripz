import type { Voice } from '../engine';

// Warm, audible counter pulse. Keep the tone below bright arcade frequencies.
export const COUNTER = { frequency: 340, endFrequency: 235, duration: .072, level: .24, harmonicLevel: .045 };
export function counter(v: Voice) {
  const { ctx, out, time: t } = v;
  const p = COUNTER;
  for (const [ratio, level] of [[1, p.level], [2, p.harmonicLevel]]) {
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(p.frequency * ratio, t);
    o.frequency.exponentialRampToValueAtTime(p.endFrequency * ratio, t + p.duration);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(level, t + .006);
    g.gain.linearRampToValueAtTime(level * .65, t + .025);
    g.gain.exponentialRampToValueAtTime(.0001, t + p.duration);
    o.connect(g); g.connect(out);
    o.onended = () => { o.disconnect(); g.disconnect(); };
    o.start(t); o.stop(t + p.duration + .003);
  }
}
