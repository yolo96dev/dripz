import {useEffect,useRef,useState} from "react";
import {currentHoliday,normalizeTimezone,parseHolidayMode,type Holiday} from "./calendar";
import {readOptions,startHoliday} from "./core";
import {themeFactory} from "./effects";
import "./holiday.css";
const env=import.meta.env as unknown as Record<string,unknown>;
const mode=parseHolidayMode(env.VITE_DRIPZ_HOLIDAY_MODE);
const zone=normalizeTimezone(env.VITE_DRIPZ_HOLIDAY_TIMEZONE);
const options=readOptions(env);
const today=()=>currentHoliday(mode,new Date(),zone);
function Layer({holiday}:{holiday:Holiday}){
  const canvas=useRef<HTMLCanvasElement>(null);
  useEffect(()=>{
    const el=canvas.current,root=el?.parentElement?.parentElement;
    if(!el||!root)return;
    return startHoliday(el,root,options,themeFactory(holiday));
  },[holiday]);
  return <div className="dripz-holiday-layer" aria-hidden="true" data-holiday={holiday}>
    <canvas ref={canvas} className="dripz-holiday-canvas" aria-hidden="true" style={{opacity:options.opacity}}/>
  </div>;
}
export default function HolidayBackdrop(){
  const [holiday,setHoliday]=useState<Holiday|null>(today);
  const [reduced,setReduced]=useState(()=>typeof window!=="undefined"&&window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  useEffect(()=>{
    const media=window.matchMedia("(prefers-reduced-motion: reduce)");
    const sync=()=>setReduced(media.matches);
    sync();media.addEventListener("change",sync);
    return()=>media.removeEventListener("change",sync);
  },[]);
  useEffect(()=>{
    if(mode!=="auto")return;
    const refresh=()=>setHoliday(today());
    refresh();const timer=window.setInterval(refresh,30_000);
    window.addEventListener("focus",refresh);document.addEventListener("visibilitychange",refresh);
    return()=>{window.clearInterval(timer);window.removeEventListener("focus",refresh);document.removeEventListener("visibilitychange",refresh);};
  },[]);
  if(!holiday||reduced||!options.intensity||!options.opacity)return null;
  return <Layer key={holiday} holiday={holiday}/>;
}
