import type { Voice } from '../engine';
export function timerEnd({ctx,out,time}: Voice) {
  for(const [delay,from,to,level,duration] of [[0,330,205,.18,.25],[.13,245,150,.10,.25]]) {
    const t=time+delay,o=ctx.createOscillator(),g=ctx.createGain();
    o.type='sine';o.frequency.setValueAtTime(from,t);o.frequency.exponentialRampToValueAtTime(to,t+duration);
    g.gain.setValueAtTime(0,t);g.gain.linearRampToValueAtTime(level,t+.018);g.gain.exponentialRampToValueAtTime(.0001,t+duration);
    o.connect(g);g.connect(out);o.onended=()=>{o.disconnect();g.disconnect();};o.start(t);o.stop(t+duration+.005);
  }
}
