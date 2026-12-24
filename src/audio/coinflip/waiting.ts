import type { Voice } from '../engine';
import { tone, noise } from '../synthesis';

// Quiet paired metallic taps, distinct from the countdown and flip flutter.
export const COINFLIP_WAITING = { firstHz: 285, secondHz: 225, gap: .13, gain: .085 };
export function waiting(v: Voice) {
  const { firstHz, secondHz, gap, gain } = COINFLIP_WAITING;
  tone(v, firstHz, firstHz * .91, .095, gain);
  noise(v, 980, .028, .035, 0, 2.2);
  tone(v, secondHz, secondHz * .91, .115, gain * .72, gap);
  noise(v, 790, .025, .025, gap, 2.2);
}
