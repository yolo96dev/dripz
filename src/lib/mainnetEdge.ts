// Mainnet auxiliary services must share the verified chat/Auth project.
export function mainnetEdgeUrl(value: unknown, fn: "dripz-profile-mainnet"|"dripz-referral-index-mainnet"): string {
  try {
    const project=new URL(String(import.meta.env.VITE_SUPABASE_URL||""));
    const endpoint=new URL(String(value||"").trim());
    if(project.protocol!=="https:"||! /^[a-z0-9]+\.supabase\.co$/.test(project.hostname)||project.username||project.password||project.port||project.pathname!=="/"||project.search||project.hash)return "";
    if(endpoint.origin!==project.origin||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||endpoint.pathname.replace(/\/+$/,"")!=="/functions/v1/"+fn)return "";
    return endpoint.origin+"/functions/v1/"+fn;
  } catch {return "";}
}
