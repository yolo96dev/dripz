import type { Voice } from '../engine';
import { tone, noise } from '../synthesis';
export function spinning(v: Voice) { noise(v,3000,.014,.09); tone(v,1150,850,.027,.045); }
