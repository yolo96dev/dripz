import test from 'node:test';
import assert from 'node:assert/strict';
import {mainnetRpcEndpoint,isHeliusMainnetRpc,isGatewayMainnetRpc,gatewayWebSocket} from '../src/solana/rpcPolicy.ts';
import {startupFailureMessage} from '../src/solana/startupDiagnostics.ts';
test('direct Mainnet Helius browser RPC accepts only expected API-key syntax',()=>{
 const endpoint='https://mainnet.helius-rpc.com/?api-key=example-browser-key';
 assert.equal(mainnetRpcEndpoint(endpoint),endpoint);
 assert.equal(isHeliusMainnetRpc(endpoint),true);
 assert.equal(isHeliusMainnetRpc('https://rpc.dripz.win'),false);
 for(const invalid of [
 'http://mainnet.helius-rpc.com/?api-key=example-browser-key',
 'https://mainnet.helius-rpc.com',
 'https://mainnet.helius-rpc.com/?api-key=',
 'https://mainnet.helius-rpc.com/?api-key=example-browser-key&api-key=another-browser-key',
 'https://mainnet.helius-rpc.com/?api-key=example-browser-key&extra=1',
 'https://devnet.helius-rpc.com/?api-key=example-browser-key',
 'https://mainnet.helius-rpc.com.evil.example/?api-key=example-browser-key',
 'https://localhost:8888',
 'https://user:password@mainnet.helius-rpc.com/?api-key=example-browser-key'
 ])assert.throws(()=>mainnetRpcEndpoint(invalid));
});
test('startup failures distinguish HTTP and chain failures without echoing URL or key',()=>{
 const secret='secret-from-rpc-url';
 for(const [status,msg] of [[401,/access denied/],[403,/access denied/],[429,/limit reached/],[503,/temporarily unavailable/]]){
  const output=startupFailureMessage(new Error('RPC HTTP '+status+' https://mainnet.helius-rpc.com/?api-key='+secret));
  assert.match(output,msg);assert.ok(!output.includes(secret));
 }
 assert.match(startupFailureMessage(new TypeError('Failed to fetch')),/connection failed/);
 assert.match(startupFailureMessage(new Error('Refusing non-mainnet RPC.')),/wrong network/);
 assert.ok(!startupFailureMessage(new Error(secret)).includes(secret));
});

test('gateway RPC has an explicit matching WSS endpoint, no credentials or custom path',()=>{
 assert.equal(mainnetRpcEndpoint('https://rpc.dripz.win'),'https://rpc.dripz.win/');
 assert.equal(isGatewayMainnetRpc('https://rpc.dripz.win'),true);
 assert.equal(gatewayWebSocket('https://rpc.dripz.win'),'wss://rpc.dripz.win/');
 assert.equal(gatewayWebSocket('https://mainnet.helius-rpc.com/?api-key=example-browser-key'),undefined);
 for(const u of ['https://rpc.dripz.win/?secret=foo','https://rpc.dripz.win:8443','https://rpc.dripz.win/stats','http://rpc.dripz.win'])assert.throws(()=>mainnetRpcEndpoint(u));
});
