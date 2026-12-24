export type SoundSettings = { enabled: boolean; volume: number };
const key = 'dripz.audio.v1';
let settings: SoundSettings = { enabled: true, volume: 0.45 };
try { const v = JSON.parse(localStorage.getItem(key) || 'null'); if (v && typeof v.enabled === 'boolean' && Number.isFinite(v.volume)) settings = { enabled: v.enabled, volume: Math.max(0, Math.min(1, v.volume)) }; } catch {}
export const getSoundSettings = () => ({ ...settings });
export function updateSoundSettings(next: Partial<SoundSettings>) {
  if (typeof next.enabled === 'boolean') settings.enabled = next.enabled;
  if (typeof next.volume === 'number' && Number.isFinite(next.volume)) settings.volume = Math.max(0, Math.min(1, next.volume));
  try { localStorage.setItem(key, JSON.stringify(settings)); } catch {}
  return getSoundSettings();
}
