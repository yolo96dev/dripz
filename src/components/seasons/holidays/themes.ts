import type {Holiday} from "./calendar";
export type Motif="confetti"|"heart"|"petal"|"clover"|"star"|"bat"|"lantern"|"leaf"|"snow"|"ornament";
export type Stream={shape:Motif;amount:number;size:[number,number];speed:[number,number];sway:number;spin:number;colors:readonly string[];alpha:number};
export type Theme={label:string;palette:readonly string[];glow:readonly string[];streams:Stream[];dust:number;bursts:"gold"|"patriotic"|null;moon:boolean};
const S=(shape:Motif,amount:number,size:[number,number],speed:[number,number],sway:number,spin:number,colors:readonly string[],alpha:number):Stream=>({shape,amount,size,speed,sway,spin,colors,alpha});
const champagne=["#ffd893","#f9e8c2","#c4b4f2","#e6eef9"],rose=["#fb8fa6","#e45385","#d43568","#ffc3d7"],emerald=["#52c890","#1da875","#a0e5b4","#d6c184"],patriotic=["#f36b82","#dceaff","#74b6ff","#8b99ff"],spooky=["#e5a05d","#a680ed","#6253b6","#d37643"],harvest=["#d88e45","#bf5635","#f0bd68","#a74b43","#9d8946"],festive=["#dc6378","#68c2a2","#e8c77b","#e6efff"];
export const THEMES:Record<Holiday,Theme>={
  "new-year":{label:"Champagne midnight",palette:champagne,glow:["#a88751","#7870b7"],dust:70,bursts:"gold",moon:false,
    streams:[S("confetti",88,[16,31],[12,45],22,1.15,champagne,.75),S("star",21,[11,26],[3,14],13,.25,champagne,.65)]},
  valentines:{label:"Rose glass",palette:rose,glow:["#9c2551","#6d326a"],dust:45,bursts:null,moon:false,
    streams:[S("heart",44,[24,58],[-19,-7],17,.16,rose,.82),S("petal",40,[14,30],[11,31],22,.75,rose,.68)]},
  "st-patricks":{label:"Emerald and gold",palette:emerald,glow:["#087755","#8c722e"],dust:68,bursts:null,moon:false,
    streams:[S("clover",48,[25,49],[7,24],21,.46,emerald,.85),S("star",23,[9,21],[-9,-3],18,.3,["#f1cf70","#fff0b4"],.72)]},
  independence:{label:"Liberty skies",palette:patriotic,glow:["#163c7c","#932744"],dust:40,bursts:"patriotic",moon:false,
    streams:[S("star",32,[12,26],[5,18],18,.22,patriotic,.72),S("confetti",39,[12,26],[12,32],15,.9,patriotic,.53)]},
  halloween:{label:"Midnight masquerade",palette:spooky,glow:["#4f2784","#ad5b29"],dust:40,bursts:null,moon:true,
    streams:[S("bat",24,[30,64],[-4,5],32,.08,["#352352","#584172","#724e85"],.84),S("lantern",15,[35,61],[-9,-3],14,.12,["#d87832","#e89b43","#b76438"],.65)]},
  thanksgiving:{label:"Copper harvest",palette:harvest,glow:["#8e432b","#937039"],dust:43,bursts:null,moon:false,
    streams:[S("leaf",74,[20,46],[12,38],28,.65,harvest,.84),S("star",14,[9,17],[3,9],10,.14,["#f3be73","#ed9c4f"],.48)]},
  christmas:{label:"Crystal Christmas",palette:festive,glow:["#266c78","#914258"],dust:63,bursts:null,moon:false,
    streams:[S("snow",110,[8,28],[11,34],14,.3,["#d8edff","#f1f8ff","#b4d9f2"],.85),S("ornament",20,[30,52],[4,13],12,.12,festive,.70),S("star",14,[11,25],[5,13],9,.12,["#ffde99","#eef6ff"],.66)]},
};
