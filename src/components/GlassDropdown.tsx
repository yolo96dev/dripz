import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export type GlassOption = { value: string; label: string; detail?: string; icon?: string };
type Props = { id?: string; label: string; value: string; options: readonly GlassOption[]; placeholder?: string; disabled?: boolean; onChange: (value: string) => void; width?: number; className?: string; triggerIcon?: string };

export function menuPosition(rect: Pick<DOMRect,"top"|"bottom"|"right"|"width">, viewport: {left:number;top:number;width:number;height:number}, desiredWidth:number, desiredHeight:number) {
  const edge=10, gap=7;
  const width=Math.max(0,Math.min(Math.max(rect.width,desiredWidth),viewport.width-2*edge));
  const bottom=viewport.top+viewport.height-edge;
  const minTop=viewport.top+edge;
  const below=Math.max(0,bottom-rect.bottom-gap);
  const above=Math.max(0,rect.top-gap-minTop);
  const up=below<desiredHeight && above>below;
  const maxHeight=Math.min(desiredHeight,up?above:below);
  const left=Math.max(viewport.left+edge,Math.min(rect.right-width,viewport.left+viewport.width-edge-width));
  return {left,top:up?rect.top-gap:rect.bottom+gap,width,maxHeight,up};
}

export default function GlassDropdown({id,label,value,options,placeholder="Select",disabled=false,onChange,width=200,className="",triggerIcon}:Props) {
  const uid=useId();
  const trigger=useRef<HTMLButtonElement>(null);
  const menu=useRef<HTMLDivElement>(null);
  const [open,setOpen]=useState(false);
  const [position,setPosition]=useState<ReturnType<typeof menuPosition>|null>(null);
  const selected=options.find(option=>option.value===value);
  const close=(restore=false)=>{setOpen(false);setPosition(null);if(restore)trigger.current?.focus({preventScroll:true});};
  const focusOption=(index:number)=>{const rows=menu.current?.querySelectorAll<HTMLButtonElement>("button");rows?.[index]?.focus({preventScroll:true});rows?.[index]?.scrollIntoView({block:"nearest"});};
  useLayoutEffect(()=>{
    if(!open||disabled)return;
    const update=()=>{
      const r=trigger.current?.getBoundingClientRect();
      if(!r)return;
      const v=window.visualViewport;
      const viewport={left:v?.offsetLeft??0,top:v?.offsetTop??0,width:v?.width??window.innerWidth,height:v?.height??window.innerHeight};
      if(r.bottom<=viewport.top||r.top>=viewport.top+viewport.height){setOpen(false);setPosition(null);return;}
      setPosition(menuPosition(r,viewport,width,Math.min(340,16+options.length*(options.some(x=>x.detail)?61:43))));
    };
    update();
    const outside=(e:PointerEvent)=>{if(e.target instanceof Node&&!trigger.current?.contains(e.target)&&!menu.current?.contains(e.target))close();};
    const escape=(e:KeyboardEvent)=>{if(e.key==="Escape"){e.preventDefault();e.stopImmediatePropagation();close(true);}};
    const scroll=(e:Event)=>{if(e.target instanceof Node&&menu.current?.contains(e.target))return;update();};
    window.addEventListener("resize",update);
    window.addEventListener("scroll",scroll,true);
    window.visualViewport?.addEventListener("resize",update);
    window.visualViewport?.addEventListener("scroll",update);
    document.addEventListener("pointerdown",outside,true);
    window.addEventListener("keydown",escape,true);
    return()=>{window.removeEventListener("resize",update);window.removeEventListener("scroll",scroll,true);window.visualViewport?.removeEventListener("resize",update);window.visualViewport?.removeEventListener("scroll",update);document.removeEventListener("pointerdown",outside,true);window.removeEventListener("keydown",escape,true);};
  },[open,disabled,width,options.length]);
  useEffect(()=>{if(disabled){setOpen(false);setPosition(null);}},[disabled]);
  const shown=open&&!disabled&&position!==null;
  useEffect(()=>{if(shown)focusOption(Math.max(0,options.findIndex(o=>o.value===value)));},[shown]);
  const choose=(next:string)=>{close(true);onChange(next);};
  return <div className={"dripz-glass-select "+className}>
    <style>{CSS}</style>
    <button type="button" ref={trigger} id={id} aria-label={label+": "+(selected?.label??placeholder)} aria-haspopup="listbox" aria-expanded={open&&!disabled} aria-controls={shown?uid:undefined} disabled={disabled}
      className="dripz-glass-option dripz-glass-trigger" onClick={()=>{if(open)close();else setOpen(true);}} onKeyDown={e=>{if(e.key==="ArrowDown"||e.key==="ArrowUp"){e.preventDefault();setOpen(true);}}}>
      {(selected?.icon||triggerIcon)&&<i aria-hidden="true" className={"dripz-glass-icon "+(selected?.icon||triggerIcon)}/>}
      <span>{selected?.label??placeholder}</span><i className={"bi bi-chevron-"+(open?"up":"down")+" dripz-glass-chevron"} aria-hidden="true"/>
    </button>
    {shown&&createPortal(<div ref={menu} id={uid} role="listbox" aria-label={label} className="dripz-glass-menu" style={{left:position.left,top:position.top,width:position.width,maxHeight:position.maxHeight,transform:position.up?"translateY(-100%)":undefined}}
      onClick={e=>e.stopPropagation()} onKeyDown={e=>{
        const rows=Array.from(menu.current?.querySelectorAll<HTMLButtonElement>("button")??[]);
        const i=rows.indexOf(document.activeElement as HTMLButtonElement);
        if(e.key==="ArrowDown"||e.key==="ArrowUp"||e.key==="Home"||e.key==="End"){e.preventDefault();e.stopPropagation();focusOption(e.key==="Home"?0:e.key==="End"?rows.length-1:Math.max(0,Math.min(rows.length-1,i+(e.key==="ArrowDown"?1:-1))));}
        if(e.key==="Tab"){close(true);}
      }}>
      {options.map(option=><button key={option.value} type="button" role="option" aria-selected={option.value===value} className="dripz-glass-option dripz-glass-row" onClick={()=>choose(option.value)}>
        {option.icon&&<i className={"dripz-glass-icon "+option.icon} aria-hidden="true"/>}
        <span><strong>{option.label}</strong>{option.detail&&<small>{option.detail}</small>}</span>
        {value===option.value&&<i aria-hidden="true" className="bi bi-check2 dripz-glass-check"/>}
      </button>)}
    </div>,document.body)}
  </div>;
}
const CSS=`
.dripz-glass-select{width:min(210px,100%);min-width:0}
.dripz-glass-menu{position:fixed;right:auto;box-sizing:border-box;z-index:2147483647;overflow-y:auto;overscroll-behavior:contain;padding:6px;display:grid;gap:3px;border:1px solid #ffffff24;border-radius:14px;background:linear-gradient(145deg,#222638f9,#111827fc);box-shadow:inset 0 1px 0 #ffffff16,0 15px 45px #0009;backdrop-filter:blur(18px);color:#efedf8;font-family:inherit}
.dripz-glass-option{--glass-on:0;--glass-lift:0px;--glass-glint-scale:.72;--glass-chevron-x:0px;position:relative;isolation:isolate;display:flex;align-items:center;gap:10px;box-sizing:border-box;min-width:0;width:100%;cursor:pointer;color:#efedf8;background:transparent;border:1px solid transparent;border-radius:10px;font:inherit;font-size:12px;font-weight:750;text-align:left;padding:10px 11px;line-height:1.35;transform:translateY(var(--glass-lift));transition:transform 260ms cubic-bezier(.2,.75,.25,1);-webkit-tap-highlight-color:transparent}
.dripz-glass-option::before{content:"";position:absolute;inset:0;z-index:-1;pointer-events:none;border-radius:inherit;opacity:var(--glass-on);background:radial-gradient(ellipse at 13% -24%,#ffffff36,transparent 66%),linear-gradient(164deg,#ffffff1f,transparent 34%),linear-gradient(108deg,#ffffff1f,#ffffff0b 62%,#ffffff04);box-shadow:inset 0 0 0 1px #ffffff38,inset 0 1px 0 #ffffff47,inset 0 -9px 20px #00000012,0 5px 18px #ffffff0a;transition:opacity 270ms cubic-bezier(.2,.75,.25,1)}
.dripz-glass-option::after{content:"";position:absolute;top:1px;left:13%;right:13%;height:1px;border-radius:999px;pointer-events:none;opacity:var(--glass-on);transform:scaleX(var(--glass-glint-scale));background:linear-gradient(90deg,transparent,#ffffffcc,transparent);transition:opacity 270ms ease,transform 270ms ease}
.dripz-glass-option>span{flex:1;min-width:0}
.dripz-glass-option strong{display:block;font-size:12px;font-weight:750}
.dripz-glass-option small{display:block;margin-top:3px;color:#b0b4c6;font-size:10px;line-height:1.4;font-weight:500}
.dripz-glass-icon{color:#c6b8ed;font-size:16px}
.dripz-glass-check{color:#dbd7ed;font-size:15px}
.dripz-glass-chevron{font-size:10px;color:#b3b8d0;transform:translateX(var(--glass-chevron-x));transition:transform 260ms ease}
.dripz-glass-trigger{background:linear-gradient(145deg,#262b3e,#151a2b);border-color:#ffffff25;box-shadow:inset 0 1px 0 #ffffff0f,0 4px 12px #0003}
.dripz-glass-row[aria-selected="true"]{background:#ffffff09;border-color:#ffffff12}
.dripz-glass-trigger[aria-expanded="true"]{border-color:#ffffff4a;--glass-on:.65}
.dripz-glass-option:focus-visible{--glass-on:1;--glass-lift:-1px;--glass-glint-scale:1;--glass-chevron-x:2px;outline:2px solid #c9c9de;outline-offset:-2px}
@media(hover:hover) and (pointer:fine){.dripz-glass-option:not(:disabled):hover{--glass-on:1;--glass-lift:-1px;--glass-glint-scale:1;--glass-chevron-x:2px}}
.dripz-glass-option:disabled{cursor:not-allowed;color:#999bad;border-color:#ffffff12;background:#111623;opacity:1}
@media(prefers-reduced-motion:reduce){.dripz-glass-option,.dripz-glass-option::before,.dripz-glass-option::after,.dripz-glass-chevron{transition:none;transform:none}}
@media(max-width:420px){.dripz-glass-select{width:100%}}
`;
