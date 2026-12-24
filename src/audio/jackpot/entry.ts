import type { Voice } from '../engine';

// DRIPZ Soft Drip — selected preview 01. Seconds, Hz, linear amplitude.
export const ENTRY = {
  duration: .29,
  startHz: 110,
  endHz: 310,
  glide: .032,
  decay: .047,
  attack: .005,
  overtoneLevel: .12,
  overtoneRatio: 1.45,
  textureLevel: .055,
  peak: .32,
};
const RATE = 48000;

function drop(t: number, onset: number, f0: number, f1: number, glide: number, decay: number, attack: number): number {
  if (t < onset) return 0;
  const x = t - onset;
  const phase = 2 * Math.PI * (f1*x + (f0-f1)*glide*(-Math.expm1(-x/glide)));
  return Math.sin(phase) * (-Math.expm1(-x/attack)) * Math.exp(-x/decay);
}

// Seeded Gaussian noise through a 170–750 Hz Butterworth bandpass at 48 kHz.
function texture(length: number): Float64Array {
  let seed = 104;
  const random = () => { seed = (Math.imul(seed,1664525)+1013904223) >>> 0; return (seed+.5)/4294967296; };
  const data = new Float64Array(length);
  for (let i=0;i<length;i++) data[i] = Math.sqrt(-2*Math.log(random()))*Math.cos(2*Math.PI*random());
  const sections = [
    [.001367020914507913,.002734041829015826,.001367020914507913,-1.9130930600362293,.9202713469761511],
    [1,-2,1,-1.975379066781129,.9760095852755571],
  ];
  for (const [b0,b1,b2,a1,a2] of sections) {
    let z1=0,z2=0;
    for (let i=0;i<length;i++) { const x=data[i], y=b0*x+z1; z1=b1*x-a1*y+z2; z2=b2*x-a2*y; data[i]=y; }
  }
  let peak=0;
  for (const x of data) peak=Math.max(peak,Math.abs(x));
  if (peak>0) for(let i=0;i<length;i++) data[i]/=peak;
  return data;
}

export function renderEntry(sampleRate: number): Float32Array {
  const p=ENTRY, length=Math.max(2,Math.round(RATE*p.duration));
  const noise=texture(length), pcm=new Float32Array(length);
  let peak=0;
  for(let i=0;i<length;i++) {
    const t=i/RATE;
    let y=drop(t,0,p.startHz,p.endHz,p.glide,p.decay,p.attack);
    y+=p.overtoneLevel*drop(t,.012,p.startHz*p.overtoneRatio,p.endHz*p.overtoneRatio,.025,.027,.009);
    y+=p.textureLevel*noise[i]*Math.sin(Math.PI*Math.min(t/.12,1))**2;
    y*=Math.min(1,(length-1-i)/RATE/.035);
    pcm[i]=y; peak=Math.max(peak,Math.abs(y));
  }
  if(peak>0) for(let i=0;i<length;i++) pcm[i]*=p.peak/peak;
  if(sampleRate===RATE) return pcm;
  const result=new Float32Array(Math.max(2,Math.round(sampleRate*p.duration)));
  for(let i=0;i<result.length;i++) {
    const pos=i*RATE/sampleRate, j=Math.floor(pos), f=pos-j;
    result[i]=(pcm[j]??0)*(1-f)+(pcm[j+1]??0)*f;
  }
  return result;
}

export function entry({ctx,out,time}: Voice): void {
  const pcm=renderEntry(RATE);
  const buffer=ctx.createBuffer(1,pcm.length,RATE);
  buffer.getChannelData(0).set(pcm);
  const source=ctx.createBufferSource();
  source.buffer=buffer; source.connect(out);
  source.onended=()=>source.disconnect();
  source.start(time);
}
