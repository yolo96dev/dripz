import type { Voice } from '../engine';
import { tone, noise } from '../synthesis';
export function winner(v: Voice) { tone(v,392,392,.32,.09); tone(v,494,494,.38,.07,.09); tone(v,587,587,.45,.07,.18); tone(v,784,784,.48,.055,.27); }
