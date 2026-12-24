import type { Voice } from './engine';
export function tone(v: Voice, f: number, end: number, duration: number, level: number, delay=0, type: OscillatorType='sine') {
  const {ctx,out}=v, t=v.time+delay, o=ctx.createOscillator(), g=ctx.createGain();
  o.type=type; o.frequency.setValueAtTime(f,t); o.frequency.exponentialRampToValueAtTime(end,t+duration);
  g.gain.setValueAtTime(.0001,t); g.gain.linearRampToValueAtTime(level,t+.002); g.gain.exponentialRampToValueAtTime(.0001,t+duration);
  o.connect(g); g.connect(out); o.start(t); o.stop(t+duration+.005); o.onended=()=>{o.disconnect();g.disconnect();};
}
export function noise(v: Voice, frequency:number, duration:number, level:number, delay=0, q=0.8) {
  const {ctx,out}=v,t=v.time+delay, b=ctx.createBuffer(1,Math.ceil(ctx.sampleRate*duration),ctx.sampleRate), data=b.getChannelData(0);
  let seed=1234567; for(let i=0;i<data.length;i++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;data[i]=seed/2147483648-1;}
  const s=ctx.createBufferSource(),f=ctx.createBiquadFilter(),g=ctx.createGain();s.buffer=b;f.type='bandpass';f.frequency.value=frequency;f.Q.value=q;
  g.gain.setValueAtTime(.0001,t);g.gain.linearRampToValueAtTime(level,t+.002);g.gain.exponentialRampToValueAtTime(.0001,t+duration);
  s.connect(f);f.connect(g);g.connect(out);s.start(t);s.onended=()=>{s.disconnect();f.disconnect();g.disconnect();};
}
