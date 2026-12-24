import type { Voice } from '../engine';
import { tone, noise } from '../synthesis';
export function error(v: Voice) { tone(v,350,270,.15,.09); tone(v,230,180,.18,.06,.09); }
