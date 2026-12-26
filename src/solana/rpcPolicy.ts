// Only the dedicated browser-facing Helius RPC key may be in a VITE RPC URL.
// The backend/keeper RPC credentials must not be included in a frontend build.
export const GATEWAY_RPC='https://rpc.dripz.win/';
export function isGatewayMainnetRpc(raw:unknown):boolean{try{return new URL(String(raw??'').trim()).href===GATEWAY_RPC;}catch{return false;}}
export function gatewayWebSocket(raw:unknown):string|undefined{return isGatewayMainnetRpc(raw)?'wss://rpc.dripz.win/':undefined;}
const HELIUS_HOSTS=new Set(['mainnet.helius-rpc.com','rpc.helius.xyz']);
export function mainnetRpcEndpoint(raw:unknown):string{
 const u=new URL(String(raw??'').trim());
 if(u.protocol!=='https:'||u.username||u.password||u.hash||['localhost','127.0.0.1','[::1]'].includes(u.hostname))throw Error('Invalid HTTPS RPC endpoint');
 if(u.hostname==='rpc.dripz.win'&&u.href!==GATEWAY_RPC)throw Error('Expected dedicated DRIPZ gateway origin');
 if(HELIUS_HOSTS.has(u.hostname)){
  const params=[...u.searchParams.entries()];
  if(u.port||u.pathname!=='/'||params.length!==1||params[0][0]!=='api-key'||! /^[A-Za-z0-9_-]{8,128}$/.test(params[0][1]))throw Error('Expected a Mainnet Helius RPC URL with its browser API key');
 }else if(u.search){
  throw Error('Unexpected credentials in public RPC URL');
 }
 return u.href;
}
export function isHeliusMainnetRpc(raw:unknown):boolean{
 try{return HELIUS_HOSTS.has(new URL(mainnetRpcEndpoint(raw)).hostname);}catch{return false;}
}
