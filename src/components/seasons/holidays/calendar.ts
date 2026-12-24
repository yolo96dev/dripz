// Date-only calculations use UTC civil-day arithmetic, not elapsed local hours.
// The site chooses the calendar date in a configured IANA timezone.
export const HOLIDAYS = ["new-year","valentines","st-patricks","independence","halloween","thanksgiving","christmas"] as const;
export type Holiday = typeof HOLIDAYS[number];
export type HolidayMode = Holiday | "auto" | "none";
export type CivilDate = {year:number;month:number;day:number};
export type HolidayWindow = {holiday:Holiday;date:CivilDate;start:CivilDate;end:CivilDate};
export const HOLIDAY_NAMES:Record<Holiday,string> = {
  "new-year":"New Year's Day", valentines:"Valentine's Day", "st-patricks":"St. Patrick's Day",
  independence:"Independence Day", halloween:"Halloween", thanksgiving:"Thanksgiving Day", christmas:"Christmas Day",
};
const DAY=86400000;
export const DEFAULT_TIMEZONE="America/New_York";
const ordinal=(d:CivilDate)=>Math.floor(Date.UTC(d.year,d.month-1,d.day)/DAY);
function fromOrdinal(n:number):CivilDate{const d=new Date(n*DAY);return {year:d.getUTCFullYear(),month:d.getUTCMonth()+1,day:d.getUTCDate()};}
export function civilAdd(d:CivilDate,days:number):CivilDate{return fromOrdinal(ordinal(d)+days);}
export function holidayDate(holiday:Holiday,year:number):CivilDate{
  if(holiday==="thanksgiving"){
    const first=new Date(Date.UTC(year,10,1)).getUTCDay();
    return {year,month:11,day:1+(4-first+7)%7+21};
  }
  const dates:Record<Exclude<Holiday,"thanksgiving">,readonly [number,number]>={"new-year":[1,1],valentines:[2,14],"st-patricks":[3,17],independence:[7,4],halloween:[10,31],christmas:[12,25]};
  const [month,day]=dates[holiday];return {year,month,day};
}
export function holidayWindows(year:number):HolidayWindow[]{
  return HOLIDAYS.map(holiday=>{const date=holidayDate(holiday,year);return {holiday,date,start:civilAdd(date,holiday==="new-year"?0:-14),end:civilAdd(date,2)};});
}
export function holidayForDate(date:CivilDate):Holiday|null{
  const day=ordinal(date);
  for(const year of [date.year-1,date.year,date.year+1])for(const w of holidayWindows(year)){
    if(day>=ordinal(w.start)&&day<=ordinal(w.end))return w.holiday;
  }
  return null;
}
export function normalizeTimezone(value:unknown):string{
  const zone=typeof value==="string"&&value.trim()?value.trim():DEFAULT_TIMEZONE;
  try{new Intl.DateTimeFormat("en-US",{timeZone:zone});return zone;}catch{return DEFAULT_TIMEZONE;}
}
const formatters=new Map<string,Intl.DateTimeFormat>();
export function civilToday(now=new Date(),timeZone=DEFAULT_TIMEZONE):CivilDate{
  const zone=normalizeTimezone(timeZone);
  let f=formatters.get(zone);
  if(!f){f=new Intl.DateTimeFormat("en-US",{timeZone:zone,year:"numeric",month:"numeric",day:"numeric",calendar:"gregory",numberingSystem:"latn"});formatters.set(zone,f);}
  const parts=f.formatToParts(now);
  const part=(type:string)=>Number(parts.find(p=>p.type===type)?.value);
  return {year:part("year"),month:part("month"),day:part("day")};
}
export function parseHolidayMode(value:unknown):HolidayMode{
  const v=String(value??"auto").trim().toLowerCase();
  if(!v||v==="auto")return "auto";
  return (HOLIDAYS as readonly string[]).includes(v)?v as Holiday:"none";
}
export function currentHoliday(mode:HolidayMode,now=new Date(),timeZone=DEFAULT_TIMEZONE):Holiday|null{
  return mode==="none"?null:mode==="auto"?holidayForDate(civilToday(now,timeZone)):mode;
}
