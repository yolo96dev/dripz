// Local read-only mode is never enabled by a production build.
export function allowLocalPreview(dev:boolean, hostname:string, env:Record<string,unknown>):boolean {
  return dev && ['localhost','127.0.0.1','[::1]'].includes(hostname) &&
    env.VITE_DRIPZ_LOCAL_PREVIEW==='1' &&
    env.VITE_DRIPZ_MAINNET_TRANSACTIONS==='0' &&
    env.VITE_DRIPZ_DAILY_CASE_ENABLED==='0' &&
    env.VITE_DRIPZ_REFERRALS_ENABLED==='false' &&
    ['VITE_DRIPZ_TOKEN_MINT','VITE_SUPABASE_URL','VITE_SUPABASE_ANON_KEY',
      'VITE_DRIPZ_PROFILE_API','VITE_DRIPZ_REFERRAL_INDEX_API','VITE_DRIPZ_ARCHIVE_URLS']
      .every(key=>String(env[key]??'').trim()==='');
}
export function closedPreviewConfig(core:any,games:any,registration:any):boolean {
  return core.version===2 && core.pausedMask===31 &&
    games.version===5 && games.paused===true && games.pausedMask===7 &&
    registration.enabled===true;
}
