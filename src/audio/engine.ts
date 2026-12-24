import { getSoundSettings, updateSoundSettings, type SoundSettings } from './settings';
export type Voice = { ctx: AudioContext; out: AudioNode; time: number };
export type Effect = (voice: Voice) => void;
let ctx: AudioContext | undefined, master: GainNode | undefined;
export async function unlockAudio() {
  try {
    if (!ctx || ctx.state === 'closed') {
      const Ctor = window.AudioContext || (window as unknown as {webkitAudioContext?: typeof AudioContext}).webkitAudioContext;
      if (!Ctor) return;
      ctx = new Ctor(); master = ctx.createGain();
      const limiter = ctx.createDynamicsCompressor(); limiter.threshold.value = -12; limiter.ratio.value = 8;
      master.connect(limiter); limiter.connect(ctx.destination);
      master.gain.value = getSoundSettings().enabled ? getSoundSettings().volume : 0;
    }
    if (ctx.state !== 'running') await ctx.resume();
  } catch { /* audio must never interrupt gameplay */ }
}
export function installAudioUnlock() {
  const unlock = () => { void unlockAudio(); };
  window.addEventListener('pointerdown', unlock, {capture:true});
  window.addEventListener('keydown', unlock, {capture:true});
  return () => { window.removeEventListener('pointerdown', unlock, true); window.removeEventListener('keydown', unlock, true); };
}
export function setAudioSettings(next: Partial<SoundSettings>) {
  const s = updateSoundSettings(next);
  if (ctx && master) master.gain.setTargetAtTime(s.enabled ? s.volume : 0, ctx.currentTime, .015);
  return s;
}
export function playEffect(effect: Effect) {
  if (!ctx || !master || ctx.state !== 'running' || !getSoundSettings().enabled || document.hidden) return;
  try { effect({ctx, out:master, time:ctx.currentTime + .005}); } catch { /* cosmetic only */ }
}
