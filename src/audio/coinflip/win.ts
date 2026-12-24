import type { Voice } from '../engine';
import { tone } from '../synthesis';
// Restrained result confirmation, not a fanfare.
export function win(v: Voice) { tone(v,330,330,.18,.12); tone(v,440,440,.22,.10,.085); }
