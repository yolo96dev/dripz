import type { Voice } from '../engine';
import { tone, noise } from '../synthesis';
export function landing(v: Voice) { noise(v,1800,.055,.24,0,1.1); tone(v,180,95,.11,.20); tone(v,870,790,.16,.065,.006); tone(v,1320,1190,.09,.035,.012); }
