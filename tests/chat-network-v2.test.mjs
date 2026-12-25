import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const get=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
test('Mainnet network probe is explicit in authentication and chat, legacy RPC is not used',()=>{
 const startup=get('src/solana/MainnetStartup.tsx'),client=get('src/lib/chat.ts'),auth=get('src/lib/DripzAuthProvider.tsx'),sidebar=get('src/components/ChatSideBar.tsx');
 assert.match(client,/dripz_chat_network_v2: \{Args: \{p_network: ChatNetwork\}; Returns: string \| null\}/);
 assert.match(client,/CHAT_NETWORK: ChatNetwork = 'mainnet-beta'/);
 assert.match(auth,/rpc\('dripz_chat_network_v2', \{p_network: network\}\)/);
 assert.match(sidebar,/rpc\("dripz_chat_network_v2", \{p_network: network\}\)/);
 assert.match(startup,/rpc\('dripz_chat_network_v2', \{p_network: CHAT_NETWORK\}\)/);
 assert.doesNotMatch(startup+auth+sidebar,/rpc\(['"]dripz_chat_network['"]\)/);
 assert.match(auth,/result\.data !== network \|\| genesis !== CHAT_GENESIS\[network\]/);
 assert.match(sidebar,/genesis !== CHAT_GENESIS\[network\]/);
 assert.match(sidebar,/result\.data !== network/);
 assert.match(sidebar,/\.eq\("network", network\)/);
 assert.match(client,/if \(readOnlyMode \|\|/);
});
