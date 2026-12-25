// Uploads use the verified DRIPZ Supabase Web3 session. R2 credentials never
// reach the browser. The Edge function independently checks wallet ownership.
import { chatClient, CHAT_NETWORK } from './chat';

export type ImageKind = 'avatar' | 'banner';
const INPUT_LIMIT=5*1024*1024;
const FORMATS=new Set(['image/jpeg','image/png','image/webp','image/gif']);
const PUBLIC_ORIGIN='https://images.dripz.win';

export class ImageUploadError extends Error {}
async function toWebP(file:File,kind:ImageKind):Promise<Blob>{
 if(!FORMATS.has(file.type)||file.size<1||file.size>INPUT_LIMIT)
  throw new ImageUploadError('Choose a JPG, PNG, WebP or GIF image up to 5 MB.');
 let bitmap:ImageBitmap;
 try{bitmap=await createImageBitmap(file);}catch{throw new ImageUploadError('This image could not be opened. Choose another file.');}
 try{
  if(!bitmap.width||!bitmap.height||bitmap.width*bitmap.height>40_000_000)throw new ImageUploadError('Image dimensions are too large.');
  const width=kind==='avatar'?256:1600,height=kind==='avatar'?256:600;
  const canvas=document.createElement('canvas');canvas.width=width;canvas.height=height;
  const ctx=canvas.getContext('2d');if(!ctx)throw new ImageUploadError('Image processing is unavailable in this browser.');
  // Center crop, never stretch. Canvas removes source EXIF and other metadata.
  const scale=Math.max(width/bitmap.width,height/bitmap.height);
  const sw=width/scale,sh=height/scale;
  ctx.imageSmoothingEnabled=true;ctx.imageSmoothingQuality='high';
  ctx.drawImage(bitmap,(bitmap.width-sw)/2,(bitmap.height-sh)/2,sw,sh,0,0,width,height);
  const maximum=kind==='avatar'?128*1024:400*1024;
  for(const quality of [.88,.78,.65,.50,.35]){
   const blob=await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/webp',quality));
   if(blob?.type==='image/webp'&&blob.size>0&&blob.size<=maximum)return blob;
  }
  throw new ImageUploadError('Image could not be compressed. Choose a simpler image.');
 }finally{bitmap.close();}
}

export async function uploadProfileImage(file:File,kind:ImageKind,wallet:string,current:()=>boolean=()=>true):Promise<string>{
 if(!chatClient||CHAT_NETWORK!=='mainnet-beta'||!wallet||!current())throw new ImageUploadError('Sign in with your wallet to upload an image.');
 const db=chatClient;
 const origin=new URL(String(import.meta.env.VITE_SUPABASE_URL)).origin;
 if(!origin.startsWith('https://'))throw new ImageUploadError('Image uploads require a secure connection.');
 const endpoint=new URL('/functions/v1/dripz-images-mainnet',origin);
 const blob=await toWebP(file,kind);
 const raw=new Uint8Array(await blob.arrayBuffer());
 let binary='';for(let i=0;i<raw.length;i+=8192)binary+=String.fromCharCode(...raw.subarray(i,i+8192));
 const body=JSON.stringify({webp:btoa(binary)});
 if(!current())throw new ImageUploadError('Wallet changed. Sign in again.');
 const {data,error}=await db.auth.getSession();
 if(error||!data.session||!current())throw new ImageUploadError('Sign in with your wallet to upload an image.');
 // Never send session bearer tokens to the R2 domain or follow redirects.
 let res:Response;
 try{res=await fetch(endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{
  'Authorization':'Bearer '+data.session.access_token,
  'apikey':String(import.meta.env.VITE_SUPABASE_ANON_KEY),
  'Content-Type':'application/json','X-Dripz-Wallet':wallet,'X-Dripz-Image-Kind':kind,
  'X-Dripz-Network':CHAT_NETWORK
 },body});}catch{throw new ImageUploadError('Image service is unavailable. Try again.');}
 if(!current())throw new ImageUploadError('Wallet changed. Sign in again.');
 if(res.status===401||res.status===403)throw new ImageUploadError('Sign in again to upload your image.');
 if(res.status===429)throw new ImageUploadError('Image upload limit reached. Try again later.');
 const dataOut=await res.json().catch(()=>null);
 if(!res.ok){
  // Only display known service errors; never display raw proxy, DB or R2 details.
  const safe=new Set(['Compressed upload transport is not supported','Expected WebP or JSON image upload','Malformed image upload','Image too large','Invalid image encoding','Upload must be a supported static WebP image','Unexpected image dimensions','Image limiter unavailable','Image reservation unavailable','Image storage unavailable','Image confirmation unavailable','Image service unavailable','Image uploads disabled']);
  const msg=typeof dataOut?.error==='string'&&safe.has(dataOut.error)?dataOut.error:'Image upload failed';
  throw new ImageUploadError(msg+' ('+res.status+'). Please try again.');
 }
 const url=typeof dataOut?.url==='string'?dataOut.url:'';
 const prefix=PUBLIC_ORIGIN+'/'+CHAT_NETWORK+'/'+kind+'/'+wallet+'/';
 if(!url.startsWith(prefix)||!(/^[a-f0-9]{64}\.webp$/).test(url.slice(prefix.length))||new TextEncoder().encode(url).length>200)throw new ImageUploadError('Image service returned an invalid URL.');
 return url;
}
