// Profile editor helpers. No changes to the on-chain or database schemas.
export type EditorExtras = {banner:string;bio:string;showReferral:boolean};
export type StoredMetadata = {username:string;extras:EditorExtras};
export function profileNameValid(value:unknown):value is string {
  return typeof value==='string'&&/^[a-zA-Z0-9_-]{2,24}$/.test(value);
}
export function secureServiceUrl(value:string,dev=false):URL {
  const url=new URL(value);
  if((url.protocol!=='https:'&&!(dev&&url.protocol==='http:'&&['localhost','127.0.0.1'].includes(url.hostname)))||url.username||url.password||url.hash)throw Error('Invalid service URL');
  return url;
}
export function parseProfileMetadata(raw:unknown,wallet:string,validateBio:(v:string)=>boolean):StoredMetadata|null {
  if(raw===null)return null;
  if(!raw||typeof raw!=='object')throw Error('Invalid profile data');
  const p=raw as Record<string,unknown>;
  if(p.wallet!==wallet||!profileNameValid(p.username)||typeof p.banner!=='string'||p.banner.length>200||typeof p.bio!=='string'||!validateBio(p.bio)||typeof p.showReferral!=='boolean')throw Error('Invalid profile data');
  return {username:p.username,extras:{banner:p.banner,bio:p.bio,showReferral:p.showReferral}};
}
export function sameProfile(a:{username:string;url:string},b:{username:string;url:string}):boolean {
  return a.username===b.username&&a.url===b.url;
}
export function matchesMetadata(record:StoredMetadata|null,username:string,extras:EditorExtras):boolean {
  return !!record&&record.username===username&&record.extras.banner===extras.banner&&record.extras.bio===extras.bio&&record.extras.showReferral===extras.showReferral;
}
export function validStoredImage(value:string,normalize:(v:string)=>string,allowEmpty=false):boolean {
  if(!value)return allowEmpty;
  return value===value.trim()&&!!normalize(value)&&new TextEncoder().encode(value).length<=200;
}
export function canUseReferralSnapshot(at:number,now:number,maximumAge=30_000):boolean {
  return at>0&&now>=at&&now-at<=maximumAge;
}
export function validReferralTotals(v:{volume:bigint;earned:bigint;available:bigint}):boolean {
  return typeof v.volume==='bigint'&&typeof v.earned==='bigint'&&typeof v.available==='bigint'&&v.volume>=0n&&v.earned>=0n&&v.available>=0n&&v.available<=v.earned;
}
export function parseReferralIndex(raw:unknown,wallet:string):{count:number;indexedAt:string} {
  if(!raw||typeof raw!=='object')throw Error('Invalid referral index');
  const v=raw as Record<string,unknown>;
  if(('wallet' in v&&v.wallet!==wallet)||typeof v.count!=='number'||!Number.isSafeInteger(v.count)||v.count<0||typeof v.indexedAt!=='string'||!Number.isFinite(Date.parse(v.indexedAt)))throw Error('Invalid referral index');
  return {count:v.count,indexedAt:v.indexedAt};
}
