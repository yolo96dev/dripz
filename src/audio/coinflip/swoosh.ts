import type { Voice } from '../engine';
// Soft rising air sweep, no pitched arcade whistle.
export function swoosh({ctx,out,time:t}: Voice) {
  const duration=.30, b=ctx.createBuffer(1,Math.ceil(ctx.sampleRate*duration),ctx.sampleRate), data=b.getChannelData(0);
  for(let i=0;i<data.length;i++) data[i]=Math.random()*2-1;
  const src=ctx.createBufferSource(), f=ctx.createBiquadFilter(), g=ctx.createGain();
  src.buffer=b; f.type='bandpass'; f.Q.value=.7;
  f.frequency.setValueAtTime(350,t); f.frequency.exponentialRampToValueAtTime(1900,t+.18); f.frequency.exponentialRampToValueAtTime(650,t+duration);
  g.gain.setValueAtTime(.0001,t); g.gain.linearRampToValueAtTime(.22,t+.10); g.gain.exponentialRampToValueAtTime(.0001,t+duration);
  src.connect(f);f.connect(g);g.connect(out);src.start(t);src.onended=()=>{src.disconnect();f.disconnect();g.disconnect();};
}
