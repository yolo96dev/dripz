import type { Voice } from '../engine';
import { tone, noise } from '../synthesis';
// Short edge flutter; one per visible half-turn.
export function flip(v: Voice) { noise(v,1450,.045,.10,0,1.3); tone(v,620,430,.055,.055); }
