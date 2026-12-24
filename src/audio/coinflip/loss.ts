import type { Voice } from '../engine';
import { tone } from '../synthesis';
export function loss(v: Voice) { tone(v,260,195,.19,.10); tone(v,150,130,.14,.045,.065); }
