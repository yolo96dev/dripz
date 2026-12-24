import type { Voice } from '../engine';
export function waiting({ctx,out,time:t}: Voice) {
  const o=ctx.createOscillator(),g=ctx.createGain();
  o.type='sine';o.frequency.setValueAtTime(155,t);o.frequency.exponentialRampToValueAtTime(205,t+.24);
  g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(.095,t+.045);g.gain.exponentialRampToValueAtTime(.0001,t+.24);
  o.connect(g);g.connect(out);o.onended=()=>{o.disconnect();g.disconnect();};o.start(t);o.stop(t+.245);
}
