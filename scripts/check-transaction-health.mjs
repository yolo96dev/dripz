// Read-only: no wallet/keypair loading, signing or sending.
import { Connection, PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js';
import { createHash } from 'node:crypto';
const connection=new Connection(process.env.ANCHOR_PROVIDER_URL||(()=>{throw Error('Set ANCHOR_PROVIDER_URL to the Mainnet RPC')})(),'confirmed');
if(await connection.getGenesisHash()!=='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d')throw Error('Expected Mainnet RPC');
const addr=process.argv[2]||process.env.VITE_DRIPZ_PYTH_PRICE_ACCOUNT;
if(!addr)throw Error('Pass the actual VITE_DRIPZ_PYTH_PRICE_ACCOUNT address as first argument.');
const key=new PublicKey(addr);
const t=Date.now();const {context,value:[p,clock]}=await connection.getMultipleAccountsInfoAndContext([key,SYSVAR_CLOCK_PUBKEY],{commitment:'confirmed'});
if(!clock||clock.data.length<40)throw Error('Clock unavailable');
const now=clock.data.readBigInt64LE(32);
const result={priceAccount:addr,rpcMs:Date.now()-t,slot:context.slot,chainTime:new Date(Number(now)*1000).toISOString(),owner:p?.owner.toBase58()??null,expectedOwner:'rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ',status:'UNKNOWN'};
if(!p)result.status='MISSING_PRICE_ACCOUNT';
else if(result.owner!==result.expectedOwner)result.status='WRONG_RECEIVER_OWNER';
else if(p.data.length<133||!p.data.subarray(0,8).equals(createHash('sha256').update('account:PriceUpdateV2').digest().subarray(0,8)))result.status='INVALID_LAYOUT';
else if(p.data[40]!==1)result.status='NOT_FULLY_VERIFIED';
else{
 const d=p.data,feed=d.subarray(41,73).toString('hex'),price=d.readBigInt64LE(73),confidence=d.readBigUInt64LE(81),exponent=d.readInt32LE(89),publish=d.readBigInt64LE(93),age=now-publish;
 Object.assign(result,{feed,price:price.toString(),confidence:confidence.toString(),exponent,publishTime:new Date(Number(publish)*1000).toISOString(),ageSeconds:Number(age),confidencePercent:price>0n?Number(confidence)*100/Number(price):null,maxAgeSeconds:60,fullyVerified:true});
 result.status=feed!=='ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d'?'WRONG_FEED':price<=0n||exponent>0||exponent< -18||confidence*100n>price*2n?'INVALID_QUOTE':age<0n?'FUTURE_PRICE':age>60n?'STALE_PRICE':age>50n?'NEAR_EXPIRY':'HEALTHY';
}
console.log(JSON.stringify(result,null,2));
if(process.argv[3]){
 const signature=process.argv[3];
 const tx=await connection.getTransaction(signature,{commitment:'confirmed',maxSupportedTransactionVersion:0});
 console.log(JSON.stringify({signature,found:!!tx,error:tx?.meta?.err,logs:tx?.meta?.logMessages},null,2));
}
