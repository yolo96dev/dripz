import {env,value,fullConfig,publicReadConfig,installedIdls,validatePublicEnv} from './mainnet-config.mjs';
try{
  const e=env();validatePublicEnv(e);
  if(value(e,'VITE_SOLANA_NETWORK')&&!['mainnet','mainnet-beta'].includes(value(e,'VITE_SOLANA_NETWORK')))throw Error('Mainnet build cannot target another network.');
  // Preview builds without credentials/IDs are intentionally inert. Once writes
  // are enabled, a complete matching public deployment configuration is mandatory.
  if(value(e,'VITE_DRIPZ_PUBLIC_SITE')==='1'){
    const c=publicReadConfig(e);installedIdls(c);
    console.log('Public DRIPZ read-only site: deployment configuration and ABI passed.');
  }else if(value(e,'VITE_DRIPZ_MAINNET_TRANSACTIONS')==='1'){
    const c=fullConfig(e);installedIdls(c);
    console.log('Mainnet build configuration and ABI checked. Run npm run check:launch against the live deployment separately.');
  }else console.log('Read-only Mainnet build; no wallet transactions can be submitted.');
}catch(e){console.error(e.message);process.exitCode=1;}
