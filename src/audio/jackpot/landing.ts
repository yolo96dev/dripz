import type { Voice } from '../engine';
import { tone, noise } from '../synthesis';
export function landing(v: Voice) { noise(v,1100,.055,.15); tone(v,240,95,.16,.22); tone(v,680,420,.08,.06); }
