import type { Voice } from '../engine';
import { tone, noise } from '../synthesis';
export function success(v: Voice) { tone(v,520,520,.12,.09); tone(v,780,780,.19,.07,.085); }
