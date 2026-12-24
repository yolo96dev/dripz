export type Options={intensity:number;speed:number;opacity:number;fps:number};
export type Scene={draw:(ctx:CanvasRenderingContext2D,dt:number,time:number)=>void};
export type Factory=(width:number,height:number,options:Options)=>Scene;
export const TAU=Math.PI*2;
export const clamp=(v:number,min:number,max:number)=>Math.max(min,Math.min(max,v));
export const rand=(min:number,max:number)=>min+Math.random()*(max-min);
export const pick=<T>(a:readonly T[]):T=>a[Math.min(a.length-1,Math.floor(Math.random()*a.length))];
export const wrap=(x:number,min:number,max:number)=>x<min?max:x>max?min:x;
export function numeric(value:unknown,fallback:number,min:number,max:number):number{
  if(value==null||String(value).trim()==="")return fallback;const n=Number(value);return Number.isFinite(n)?clamp(n,min,max):fallback;
}
export function readOptions(env:Record<string,unknown>):Options{
  return {intensity:numeric(env.VITE_DRIPZ_HOLIDAY_INTENSITY,.72,0,1),speed:numeric(env.VITE_DRIPZ_HOLIDAY_SPEED,1,.25,2),
    opacity:numeric(env.VITE_DRIPZ_HOLIDAY_OPACITY,.92,0,1),fps:Math.round(numeric(env.VITE_DRIPZ_HOLIDAY_FPS,30,15,60))};
}
export function count(w:number,h:number,n:number,intensity:number):number{return Math.round(n*clamp(Math.sqrt(w*h/(1440*900)),.4,1.15)*intensity);}
export function art(w:number,h:number,paint:(c:CanvasRenderingContext2D)=>void):HTMLCanvasElement{
  const canvas=document.createElement("canvas");const scale=Math.min(2,Math.sqrt(1100000/Math.max(1,w*h)),4096/w,4096/h);
  canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
  const c=canvas.getContext("2d");if(c){c.setTransform(canvas.width/w,0,0,canvas.height/h,0,0);paint(c);}return canvas;
}
export function disk(c:CanvasRenderingContext2D,x:number,y:number,rx:number,ry=rx){
  c.beginPath();c.ellipse(x,y,Math.max(.05,rx),Math.max(.05,ry),0,0,TAU);
}
export function rgb(hex:string,alpha:number):string{
  return "rgba("+parseInt(hex.slice(1,3),16)+","+parseInt(hex.slice(3,5),16)+","+parseInt(hex.slice(5,7),16)+","+clamp(alpha,0,1)+")";
}
export function glow(c:CanvasRenderingContext2D,x:number,y:number,r:number,color:string,alpha:number){
  const g=c.createRadialGradient(x,y,0,x,y,r);g.addColorStop(0,rgb(color,alpha));g.addColorStop(.22,rgb(color,alpha*.55));g.addColorStop(1,rgb(color,0));
  c.fillStyle=g;c.fillRect(x-r,y-r,r*2,r*2);
}
export function stamp(c:CanvasRenderingContext2D,sprite:HTMLCanvasElement,x:number,y:number,size:number,angle=0,flip=1,alpha=1){
  c.save();c.translate(x,y);c.rotate(angle);c.scale(flip,1);c.globalAlpha=alpha;c.drawImage(sprite,-size/2,-size/2,size,size);c.restore();
}
// A single viewport-sized canvas, always behind the existing content.
// No element scanning, card collisions, timers attached to game state, or overlays.
export function startHoliday(canvas:HTMLCanvasElement,root:HTMLElement,options:Options,factory:Factory){
  const context=canvas.getContext("2d",{alpha:true});if(!context)return ()=>{};
  const c=context;
  let stopped=false,visible=true,frame=0,dirty=true,last=0,time=0,w=0,h=0,scene:Scene|null=null;
  function measure(){
    const cw=Math.max(1,root.clientWidth),ch=Math.max(1,Math.min(root.clientHeight,window.innerHeight));
    dirty=false;
    if(cw===w&&ch===h&&scene)return;
    w=cw;h=ch;const scale=Math.min(window.devicePixelRatio||1,1.6,Math.sqrt(1400000/(w*h)),4096/w,4096/h);
    canvas.style.height=h+"px";canvas.width=Math.max(1,Math.round(w*scale));canvas.height=Math.max(1,Math.round(h*scale));
    c.setTransform(canvas.width/w,0,0,canvas.height/h,0,0);
    scene=factory(w,h,options);
  }
  function position(){
    const rect=root.getBoundingClientRect();
    // Keep the drawing confined to the page while following its visible viewport.
    if(canvas.parentElement)canvas.parentElement.style.transform="translateY("+Math.round(root.scrollTop)+"px)";
    const y=clamp(Math.max(0,-rect.top),0,Math.max(0,root.clientHeight-h));
    canvas.style.transform="translateY("+Math.round(y)+"px)";
  }
  function cancel(){if(frame)cancelAnimationFrame(frame);frame=0;last=0;}
  function schedule(){if(!frame&&!stopped&&visible&&!document.hidden)frame=requestAnimationFrame(tick);}
  function tick(now:number){
    frame=0;if(stopped||!visible||document.hidden)return;
    if(last&&now-last<1000/options.fps-1){schedule();return;}
    const dt=Math.min(.075,last?(now-last)/1000:1/options.fps)*options.speed;
    last=now;time+=dt;
    try{if(dirty||!scene)measure();position();c.clearRect(0,0,w,h);scene?.draw(c,dt,time);}
    catch(error){console.warn("[DRIPZ holidays] background animation disabled",error);c.clearRect(0,0,w,h);stopped=true;return;}
    schedule();
  }
  const change=()=>{dirty=true;schedule();};
  const visibility=()=>{if(document.hidden)cancel();else change();};
  const resize=typeof ResizeObserver!=="undefined"?new ResizeObserver(change):null;
  const intersection=typeof IntersectionObserver!=="undefined"?new IntersectionObserver(entries=>{
    visible=entries[0]?.isIntersecting??true;if(visible)change();else cancel();
  }):null;
  resize?.observe(root);intersection?.observe(root);
  window.addEventListener("resize",change);document.addEventListener("visibilitychange",visibility);
  schedule();
  return ()=>{stopped=true;cancel();resize?.disconnect();intersection?.disconnect();window.removeEventListener("resize",change);document.removeEventListener("visibilitychange",visibility);c.clearRect(0,0,w,h);};
}
