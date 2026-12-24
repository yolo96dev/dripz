import {art,disk,glow,rgb,TAU} from "./core";
import type {Motif} from "./themes";
function heartPath(c:CanvasRenderingContext2D,x=0,y=0,s=1){
  c.beginPath();c.moveTo(x,y+25*s);
  c.bezierCurveTo(x-47*s,y-2*s,x-27*s,y-39*s,x,y-14*s);
  c.bezierCurveTo(x+27*s,y-39*s,x+47*s,y-2*s,x,y+25*s);c.closePath();
}
function starPath(c:CanvasRenderingContext2D,outer:number,inner:number,points=5){
  c.beginPath();for(let i=0;i<points*2;i++){const a=i*Math.PI/points-Math.PI/2,r=i%2?inner:outer;const x=Math.cos(a)*r,y=Math.sin(a)*r;if(i)c.lineTo(x,y);else c.moveTo(x,y);}c.closePath();
}
const enamel=(c:CanvasRenderingContext2D,color:string,h=24)=>{
  const g=c.createLinearGradient(-h,-h,h,h);g.addColorStop(0,"#fff4e2");g.addColorStop(.18,color);g.addColorStop(.48,color);g.addColorStop(.85,rgb(color,.8));g.addColorStop(1,"#34233b");return g;
};
export function motifSprite(kind:Motif,color:string,variant=0){
  return art(96,96,c=>{
    c.translate(48,48);
    if(kind==="heart"){
      glow(c,0,0,43,color,.21);heartPath(c);c.fillStyle=enamel(c,color);c.fill();c.strokeStyle=rgb("#ffebf5",.64);c.lineWidth=1.25;c.stroke();
      c.save();heartPath(c);c.clip();const sheen=c.createLinearGradient(-14,-25,9,18);sheen.addColorStop(0,"rgba(255,255,255,.56)");sheen.addColorStop(.38,"rgba(255,255,255,.065)");sheen.addColorStop(1,"rgba(255,255,255,0)");c.fillStyle=sheen;c.beginPath();c.ellipse(-8,-12,26,12,-.3,0,TAU);c.fill();c.restore();
      c.strokeStyle="rgba(255,248,250,.54)";c.lineWidth=1.15;c.beginPath();c.moveTo(-20,-7);c.bezierCurveTo(-25,-21,-15,-24,-7,-19);c.stroke();
    }else if(kind==="petal"){
      c.beginPath();c.moveTo(3,28);c.bezierCurveTo(-31,8,-23,-24,5,-23);c.bezierCurveTo(29,-24,35,2,3,28);c.closePath();
      const g=c.createLinearGradient(-24,-14,24,16);g.addColorStop(0,"#ffe2e7");g.addColorStop(.25,color);g.addColorStop(.77,color);g.addColorStop(1,"#6b254b");c.fillStyle=g;c.fill();
      c.strokeStyle="rgba(255,220,236,.42)";c.lineWidth=.8;c.beginPath();c.moveTo(3,26);c.quadraticCurveTo(-7,3,6,-21);c.stroke();
    }else if(kind==="clover"){
      glow(c,0,0,40,color,.15);c.strokeStyle="#acdea2";c.lineWidth=3;c.lineCap="round";c.beginPath();c.moveTo(0,0);c.quadraticCurveTo(-1,20,12,33);c.stroke();
      for(let i=0;i<4;i++){c.save();c.rotate(i*Math.PI/2+Math.PI/4);c.translate(0,-17);c.scale(.56,.56);heartPath(c);c.fillStyle=enamel(c,color);c.fill();c.strokeStyle=rgb("#c9f8ce",.65);c.lineWidth=1.6;c.stroke();c.strokeStyle=rgb("#07472d",.36);c.beginPath();c.moveTo(0,21);c.lineTo(0,-10);c.stroke();c.restore();}
      c.fillStyle="#d9f5b3";disk(c,0,0,2);c.fill();
    }else if(kind==="star"){
      glow(c,0,0,42,color,.24);starPath(c,28,10,variant===1?4:5);c.fillStyle=enamel(c,color);c.fill();c.strokeStyle=rgb("#ffffff",.6);c.lineWidth=.9;c.stroke();
      c.fillStyle=rgb("#ffffff",.36);c.beginPath();c.moveTo(0,-25);c.lineTo(2,-3);c.lineTo(22,-6);c.lineTo(0,0);c.closePath();c.fill();
    }else if(kind==="confetti"){
      // A curled strip of foil, with alternating bright and dark faces.
      const g=c.createLinearGradient(-19,-26,19,27);g.addColorStop(0,color);g.addColorStop(.27,"#fff5dc");g.addColorStop(.48,color);g.addColorStop(.62,"#67547c");g.addColorStop(.79,color);g.addColorStop(1,"#ede5f3");
      c.beginPath();c.moveTo(-13,-31);c.bezierCurveTo(24,-25,-22,-3,11,8);c.bezierCurveTo(19,17,0,22,7,31);c.lineTo(-4,31);c.bezierCurveTo(-11,23,9,15,2,9);c.bezierCurveTo(-32,-3,17,-22,-21,-25);c.closePath();c.fillStyle=g;c.fill();
    }else if(kind==="leaf"){
      // Deliberately irregular maple and beech silhouettes, never trees/ground.
      c.rotate(variant*.13);c.beginPath();c.moveTo(0,-34);
      if(variant%2===0){for(const [x,y] of [[7,-21],[18,-27],[17,-12],[33,-14],[23,2],[30,9],[11,13],[12,20],[2,23],[-2,23],[-12,20],[-11,13],[-30,9],[-23,2],[-33,-14],[-17,-12],[-18,-27],[-7,-21]])c.lineTo(x,y);}
      else{c.bezierCurveTo(24,-20,32,4,2,27);c.bezierCurveTo(-30,7,-24,-17,0,-34);}
      c.closePath();const g=c.createLinearGradient(-24,-25,22,24);g.addColorStop(0,"#f4c986");g.addColorStop(.3,color);g.addColorStop(.67,color);g.addColorStop(1,"#6c3029");c.fillStyle=g;c.fill();c.strokeStyle=rgb("#e9b97a",.42);c.lineWidth=.8;c.stroke();
      c.strokeStyle="rgba(68,37,23,.67)";c.beginPath();c.moveTo(0,-30);c.quadraticCurveTo(-3,4,1,34);for(const side of [-1,1])for(let y=-14;y<18;y+=8){c.moveTo(0,y+4);c.quadraticCurveTo(side*8,y,side*(variant%2?13:18),y-6);}c.stroke();
    }else if(kind==="snow"){
      glow(c,0,0,42,color,.13);c.strokeStyle=color;c.lineWidth=1.9;c.lineCap="round";
      for(let i=0;i<6;i++){c.save();c.rotate(i*Math.PI/3);c.beginPath();c.moveTo(0,0);c.lineTo(0,-34);for(const y of [-12,-21,-28]){const width=y===-28?5:8;c.moveTo(-width,y-5);c.lineTo(0,y);c.lineTo(width,y-5);}c.stroke();c.restore();}
      disk(c,0,0,3);c.fillStyle="#f7fdff";c.fill();
    }else if(kind==="ornament"){
      glow(c,0,0,42,color,.16);const g=c.createRadialGradient(-9,-8,2,0,4,34);g.addColorStop(0,"#fdf2d8");g.addColorStop(.18,color);g.addColorStop(.53,color);g.addColorStop(1,"#32243d");disk(c,0,4,29);c.fillStyle=g;c.fill();c.strokeStyle=rgb("#fff2d1",.48);c.lineWidth=.85;c.stroke();
      c.save();disk(c,0,4,28.5);c.clip();c.strokeStyle="rgba(255,232,188,.37)";c.lineWidth=1.35;
      for(const y of [-4,8,20]){c.beginPath();c.ellipse(0,y,31,8,-.06,0,TAU);c.stroke();}c.restore();
      const metal=c.createLinearGradient(-7,0,7,0);metal.addColorStop(0,"#a57a38");metal.addColorStop(.5,"#fff0b2");metal.addColorStop(1,"#a77f49");c.fillStyle=metal;c.fillRect(-7,-34,14,9);c.strokeStyle="#dfc797";c.lineWidth=1.7;c.beginPath();c.ellipse(0,-37,4,5,0,0,TAU);c.stroke();
    }else if(kind==="lantern"){
      glow(c,0,3,43,"#e78a38",.32);
      c.fillStyle="#725b35";c.beginPath();c.moveTo(-4,-16);c.quadraticCurveTo(8,-36,13,-29);c.lineTo(7,-14);c.closePath();c.fill();
      for(const x of [-15,15,0]){const g=c.createLinearGradient(x-13,-15,x+15,26);g.addColorStop(0,"#f0b05b");g.addColorStop(.45,color);g.addColorStop(1,"#663344");c.fillStyle=g;disk(c,x,5,17,23);c.fill();c.strokeStyle=rgb("#69312a",.45);c.lineWidth=.8;c.stroke();}
      c.fillStyle="#fff0aa";c.beginPath();c.moveTo(-18,0);c.lineTo(-4,-8);c.lineTo(-6,4);c.closePath();c.fill();c.beginPath();c.moveTo(18,0);c.lineTo(4,-8);c.lineTo(6,4);c.closePath();c.fill();
      c.beginPath();c.moveTo(-20,11);c.quadraticCurveTo(0,29,20,11);c.lineTo(8,13);c.lineTo(6,18);c.lineTo(0,14);c.lineTo(-7,18);c.lineTo(-9,13);c.closePath();c.fill();
    }
  });
}
export function drawBat(c:CanvasRenderingContext2D,x:number,y:number,size:number,angle:number,phase:number,color:string,alpha:number){
  c.save();c.translate(x,y);c.rotate(angle);c.scale(size/80,size/80);c.globalAlpha=alpha;
  const flap=.35+.65*Math.abs(Math.sin(phase));
  const g=c.createLinearGradient(0,-22,0,18);g.addColorStop(0,color);g.addColorStop(1,"#20182d");
  for(const side of [-1,1]){
    c.save();c.scale(side,flap);c.beginPath();c.moveTo(0,-3);c.quadraticCurveTo(15,-24,38,-17);c.quadraticCurveTo(27,-4,28,8);c.quadraticCurveTo(20,-2,15,13);c.quadraticCurveTo(6,5,2,14);c.closePath();c.fillStyle=g;c.fill();c.strokeStyle=rgb("#aa87dc",.38);c.lineWidth=.8;c.stroke();c.restore();
  }
  c.fillStyle="#292039";disk(c,0,1,5,10);c.fill();c.beginPath();c.moveTo(-5,-4);c.lineTo(-6,-13);c.lineTo(0,-8);c.lineTo(6,-13);c.lineTo(5,-4);c.closePath();c.fill();c.restore();
}
