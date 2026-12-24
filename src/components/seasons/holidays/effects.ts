import {art,clamp,count,disk,glow,pick,rand,rgb,stamp,TAU,wrap,type Factory} from "./core";
import {drawBat,motifSprite} from "./art";
import {THEMES,type Motif,type Stream} from "./themes";
import type {Holiday} from "./calendar";
type Floating={stream:Stream;x:number;y:number;vx:number;vy:number;size:number;depth:number;angle:number;phase:number;spin:number;color:string;sprite:HTMLCanvasElement|null};
type Spark={x:number;y:number;ox:number;oy:number;vx:number;vy:number;age:number;life:number;color:string;size:number};
type Burst={x:number;y:number;age:number;color:string;r:number};
export function themeFactory(holiday:Holiday):Factory{return (w,h,options)=>{
  const theme=THEMES[holiday],I=options.intensity;
  const staticLight=art(w,h,c=>{
    const radius=Math.max(w,h)*.58;
    glow(c,w*.02,h*.24,radius,theme.glow[0],.37*I);
    glow(c,w*.98,h*.16,radius*.92,theme.glow[1],.32*I);
    glow(c,w*.77,h*.8,radius*.65,theme.glow[0],.09*I);
    if(theme.moon){
      const size=clamp(Math.min(w,h)*.105,36,85),x=w*.82,y=h*.17;
      glow(c,x,y,size*2.5,"#b098e7",.14*I);
      const g=c.createLinearGradient(x-size,y-size,x+size,y+size);g.addColorStop(0,"#d1bfee");g.addColorStop(1,"#8469be");
      c.save();c.globalAlpha=.38*I;c.fillStyle=g;c.beginPath();c.arc(x,y,size,Math.PI*.25,Math.PI*1.75);c.quadraticCurveTo(x-size*.15,y,x+size*.707,y+size*.707);c.closePath();c.fill();c.restore();
    }
  });
  const sprites=new Map<string,HTMLCanvasElement>();
  function getSprite(shape:Motif,color:string,variant:number){const key=shape+color+variant;let sprite=sprites.get(key);if(!sprite){sprite=motifSprite(shape,color,variant);sprites.set(key,sprite);}return sprite;}
  const edgeX=()=>Math.random()<.78?(Math.random()<.5?rand(-10,w*.27):rand(w*.73,w+10)):rand(0,w);
  const make=(stream:Stream,initial:boolean):Floating=>{
    const depth=rand(.15,1),color=pick(stream.colors),vx=stream.shape==="bat"?rand(18,45)*(Math.random()<.5?-1:1):rand(-8,8);
    const vy=rand(...stream.speed);
    return {stream,x:initial?edgeX():stream.shape==="bat"?(vx>0?-60:w+60):edgeX(),y:initial||stream.shape==="bat"?rand(0,h):vy<0?h+45:-45,vx,vy,size:rand(...stream.size)*(.72+depth*.5),depth,angle:rand(-.7,.7),phase:rand(0,TAU),spin:rand(-stream.spin,stream.spin),color,sprite:stream.shape==="bat"?null:getSprite(stream.shape,color,Math.random()<.5?0:1)};
  };
  const floaters=theme.streams.flatMap(stream=>Array.from({length:count(w,h,stream.amount,I)},()=>make(stream,true)));
  const dust=Array.from({length:count(w,h,theme.dust,I)},()=>({x:edgeX(),y:rand(0,h),size:rand(.65,2.3),phase:rand(0,TAU),z:rand(.2,1),color:pick(theme.palette)}));
  const softDust=theme.palette.map(color=>art(32,32,c=>glow(c,16,16,16,color,.8)));
  // Defocused colored light, mostly beyond the central content area.
  const bokeh=Array.from({length:count(w,h,25,I)},()=>({x:edgeX(),y:rand(0,h),size:rand(9,35),phase:rand(0,TAU),color:pick(theme.palette)}));
  const bokehArt=theme.palette.map(color=>art(60,60,c=>{
    glow(c,30,30,30,color,.24);const g=c.createRadialGradient(30,30,2,30,30,18);g.addColorStop(0,rgb(color,.05));g.addColorStop(.76,rgb(color,.09));g.addColorStop(.9,rgb(color,.28));g.addColorStop(1,rgb(color,0));c.fillStyle=g;disk(c,30,30,19);c.fill();
  }));
  const sparks:Spark[]=[],bursts:Burst[]=[];
  let nextBurst=.25,burstCount=0;
  const spawn=(time:number)=>{
    const patriotic=theme.bursts==="patriotic",left=burstCount%2===0;
    const x=rand(left?.08:.69,left?.31:.92)*w,y=rand(.1,.42)*h;
    const radius=clamp(Math.min(w,h)*rand(.18,.27),50,154);
    const color=pick(patriotic?theme.palette:["#f6d38d","#f7edda","#d3b1f2"]);
    const n=Math.min(74,Math.round(48+I*26));
    for(let i=0;i<n&&sparks.length<240;i++){
      const a=i/n*TAU+rand(-.05,.05),v=radius*rand(.72,1.22);
      sparks.push({x,y,ox:x,oy:y,vx:Math.cos(a)*v,vy:Math.sin(a)*v,age:0,life:rand(2.0,3.5),color:patriotic&&i%4===0?"#e6efff":color,size:rand(.65,1.5)});
    }
    bursts.push({x,y,age:0,color,r:radius});burstCount++;nextBurst=time+(burstCount===1?1.1:rand(2.5,4.7)/Math.max(.5,I));
  };
  return {draw(c,dt,time){
    c.drawImage(staticLight,0,0,w,h);
    // Faint animated haze at the margins, never a full-screen flash.
    const drift=.5+.5*Math.sin(time*.15);
    glow(c,w*(.08+.07*drift),h*.27,Math.min(w,h)*.44,theme.glow[0],.08*I);
    for(const p of bokeh){
      const x=p.x+Math.sin(time*.22+p.phase)*8,y=p.y+Math.cos(time*.18+p.phase)*7;
      c.globalAlpha=.44+.22*Math.sin(time*.45+p.phase);c.drawImage(bokehArt[theme.palette.indexOf(p.color)],x-p.size/2,y-p.size/2,p.size,p.size);
    }
    c.globalAlpha=1;
    for(const p of dust){
      p.x=wrap(p.x+(Math.sin(time*.4+p.phase)*7+3)*dt,-8,w+8);p.y=wrap(p.y+Math.sin(time*.55+p.phase)*5*dt,-8,h+8);
      const a=(.17+.30*p.z)*(.68+.32*Math.sin(time*.8+p.phase));
      c.globalAlpha=a;const spr=softDust[theme.palette.indexOf(p.color)],size=p.size*5;
      c.drawImage(spr,p.x-size/2,p.y-size/2,size,size);
      c.fillStyle=rgb(p.color,.6);disk(c,p.x,p.y,p.size*.44);c.fill();
    }
    c.globalAlpha=1;
    for(const p of floaters){
      const s=p.stream,flutter=Math.sin(time*(.6+p.depth)+p.phase),flutter2=Math.cos(time*.81+p.phase);
      p.x+=(p.vx+flutter*s.sway)*dt;p.y+=(p.vy+flutter2*(s.shape==="bat"?9:4))*dt;
      p.angle+=p.spin*dt*.38+flutter*dt*.13;
      if(s.shape==="bat"){
        if(p.x> w+65||p.x< -65)Object.assign(p,make(s,false));
        p.y=wrap(p.y,-65,h+65);
      }else{
        p.x=wrap(p.x,-65,w+65);
        if(p.y>h+65||p.y< -65)Object.assign(p,make(s,false));
      }
      const alpha=clamp(s.alpha*(.58+p.depth*.42)*(.91+flutter2*.09),0,1);
      if(s.shape==="bat")drawBat(c,p.x,p.y,p.size,p.angle*.55,time*5+p.phase,p.color,alpha);
      else if(p.sprite){
        const flip=s.shape==="confetti"||s.shape==="leaf"||s.shape==="petal"?Math.max(.24,Math.abs(Math.cos(time*1.6+p.phase))):.9+flutter*.1;
        stamp(c,p.sprite,p.x,p.y,p.size,p.angle,flip,alpha);
      }
    }
    if(theme.bursts&&I>0){
      if(time>=nextBurst)spawn(time);
      for(let i=bursts.length-1;i>=0;i--){const b=bursts[i];b.age+=dt;if(b.age>=.95){bursts.splice(i,1);continue;}glow(c,b.x,b.y,b.r*.8,b.color,.17*(1-b.age/.95)*I);}
      for(let i=sparks.length-1;i>=0;i--){const s=sparks[i];s.age+=dt;if(s.age>=s.life){sparks.splice(i,1);continue;}
        s.ox=s.x;s.oy=s.y;s.x+=s.vx*dt;s.y+=s.vy*dt;s.vx*=Math.exp(-dt*.9);s.vy=s.vy*Math.exp(-dt*.9)+dt*15;
        const env=Math.sin(Math.min(1,s.age/.18)*Math.PI/2)*(1-s.age/s.life),a=env*.95*I;
        c.lineCap="round";c.lineWidth=s.size*1.2;c.strokeStyle=rgb(s.color,a*.83);c.beginPath();c.moveTo(s.x-s.vx*.08,s.y-s.vy*.08);c.lineTo(s.x,s.y);c.stroke();c.fillStyle=rgb("#fff7e8",a);disk(c,s.x,s.y,s.size*.85);c.fill();
      }
    }
    c.globalAlpha=1;
  }};
};}
