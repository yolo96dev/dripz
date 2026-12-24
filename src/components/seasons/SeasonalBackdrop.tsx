// Compatibility entry point: existing page imports need no modifications.
// Legacy panel/bar mounts deliberately produce no DOM or weather effects.
import HolidayBackdrop from "./holidays/HolidayBackdrop";
export default function SeasonalBackdrop({mode="page"}:{mode?:"page"|"panel"|"bar";profile?:string}){
  return mode==="page"?<HolidayBackdrop />:null;
}
