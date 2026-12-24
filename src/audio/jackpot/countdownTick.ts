import type { Voice } from '../engine';

// A muted mechanical clock tap, distinct from the reel's peg ticks.
// Adjust the two resonances and gain here; duration is in seconds.
export const COUNTDOWN_TICK = { bodyHz: 330, clickHz: 780, duration: .065, gain: .20 };

export function countdownTick({ ctx, out, time }: Voice): void {
  const p = COUNTDOWN_TICK;
  for (const [hz, level, duration] of [
    [p.bodyHz, p.gain, p.duration],
    [p.clickHz, p.gain * .42, .023],
  ]) {
    const osc = ctx.createOscillator();
    const amp = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(hz, time);
    osc.frequency.exponentialRampToValueAtTime(hz * .88, time + duration);
    amp.gain.setValueAtTime(.0001, time);
    amp.gain.exponentialRampToValueAtTime(level, time + .002);
    amp.gain.exponentialRampToValueAtTime(.0001, time + duration);
    osc.connect(amp);
    amp.connect(out);
    osc.onended = () => { osc.disconnect(); amp.disconnect(); };
    osc.start(time);
    osc.stop(time + duration + .005);
  }
}
