// Read-only smoke test: never sends a transaction, requests tokens or needs a key.
const rpc='https://rpc.dripz.win/',origin='https://dripz.win',genesis='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d';
const checked=async(url,opts={})=>{
 const r=await fetch(url,{...opts,redirect:'error',signal:AbortSignal.timeout(20000),headers:{Origin:origin,...opts.headers}});
 if(!r.ok)throw Error('HTTP '+r.status);
 if(r.headers.get('access-control-allow-origin')!==origin)throw Error('Missing exact browser CORS origin');
 return r;
};
try{
 const health=await (await checked(rpc+'health')).json();
 if(!health.ok||health.cluster!=='mainnet-beta'||health.upstreamVerifiedAtStartup!==true||health.availableProviders<1)throw Error('Gateway or upstream unavailable');
 console.log('Gateway health: Mainnet; signed relay '+(health.readOnly?'disabled':'enabled'));
 await checked(rpc,{method:'OPTIONS',headers:{'Access-Control-Request-Method':'POST','Access-Control-Request-Headers':'content-type,solana-client'}});
 const result=await (await checked(rpc,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({jsonrpc:'2.0',id:1,method:'getGenesisHash',params:[]})})).json();
 if(result.id!==1||result.result!==genesis)throw Error('Wrong genesis or missing RPC data');
 console.log('PASS: HTTPS, CORS and Mainnet genesis');
 const socket=new WebSocket('wss://rpc.dripz.win/');
 try{
  await new Promise((resolve,reject)=>{
   const timer=setTimeout(()=>reject(Error('WebSocket subscription timed out')),30000);
   const done=(err)=>{clearTimeout(timer);err?reject(err):resolve();};
   socket.onopen=()=>socket.send(JSON.stringify({jsonrpc:'2.0',id:1,method:'slotSubscribe',params:[]}));
   socket.onmessage=e=>{
    let j;try{j=JSON.parse(e.data);}catch{return done(Error('Invalid WS response'));}
    if(j.id===1){if(!Number.isSafeInteger(j.result))return done(Error('Slot subscription rejected'));socket.send(JSON.stringify({jsonrpc:'2.0',id:2,method:'slotUnsubscribe',params:[j.result]}));}
    if(j.id===2)done(j.result===true?null:Error('Unsubscribe rejected'));
   };
   socket.onerror=()=>done(Error('WebSocket connection failed'));socket.onclose=()=>done(Error('WebSocket closed'));
  });
  console.log('PASS: WSS subscription and unsubscribe via Gateway V3');
 }finally{socket.close();}
 if(health.readOnly)console.log('Read-only: leave frontend transactions disabled until the signed relay is enabled.');
 else console.log('Relay gate is enabled. No real transaction was sent by this check.');
}catch(e){console.error('Gateway verification failed: '+e.message);process.exitCode=1;}
