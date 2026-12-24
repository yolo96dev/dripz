import type { Voice } from '../engine';
import { tone, noise } from '../synthesis';
export function starting(v: Voice) { noise(v,750,.24,.12); tone(v,150,380,.22,.13); tone(v,580,810,.13,.055,.12); }
