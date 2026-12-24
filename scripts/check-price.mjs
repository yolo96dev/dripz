import { Connection, PublicKey, SYSVAR_CLOCK_PUBKEY } from '@solana/web3.js';
import { createHash } from 'node:crypto';
const url=process.env.ANCHOR_PROVIDER_URL||(()=>{throw Error('Set ANCHOR_PROVIDER_URL to the Mainnet RPC')})();
const c=new Connection(url,'confirmed');
if(await c.getGenesisHash()!=='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d')throw Error('Mainnet only');
// Historically documented shard-0 SOL/USD PriceUpdateV2 candidate; current availability is checked, never assumed.
const key=new PublicKey(process.argv[2]||process.env.VITE_DRIPZ_PYTH_PRICE_ACCOUNT||(()=>{throw Error('Supply the Mainnet Pyth account')})());
const [info,clock]=await c.getMultipleAccountsInfo([key,SYSVAR_CLOCK_PUBKEY],'confirmed');
if(!info||!clock)throw Error('Price account or clock unavailable');
const receiver=new PublicKey('rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ');
if(!info.owner.equals(receiver))throw Error('Unexpected owner: '+info.owner.toBase58());
const d=info.data;
const disc=createHash('sha256').update('account:PriceUpdateV2').digest().subarray(0,8);
if(d.length<133||!d.subarray(0,8).equals(disc)||d[40]!==1)throw Error('Not a fully verified PriceUpdateV2');
const feed=d.subarray(41,73).toString('hex');if(feed!=='ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d')throw Error('Wrong SOL/USD feed');
const price=d.readBigInt64LE(73),conf=d.readBigUInt64LE(81),expo=d.readInt32LE(89),published=d.readBigInt64LE(93),now=clock.data.readBigInt64LE(32),age=now-published;
console.log({address:key.toBase58(),price:price.toString(),exponent:expo,confidence:conf.toString(),ageSeconds:age.toString()});
if(price<=0n||expo>0||expo< -18||conf*100n>price*2n||age<0n||age>60n)throw Error('Price fails Dripz on-chain quote requirements; do not configure this account until it is fresh');
console.log('Price is compatible at this read. Must remain fresh for every wager.');console.log('VITE_DRIPZ_PYTH_PRICE_ACCOUNT='+key.toBase58());
