import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import {resolve} from 'node:path';
import {env,programConfig,idlSpecs,validateIdl} from './mainnet-config.mjs';
try{
  if(!process.argv[2])throw Error('Usage: npm run setup:mainnet -- /path/to/target/idl');
  const source=resolve(process.argv[2]),c=programConfig(env());
  const idls=idlSpecs(c).map(spec=>[spec.target,validateIdl(JSON.parse(readFileSync(resolve(source,spec.source),'utf8')),spec,c)]);
  const dest=resolve('src/solana/idl');mkdirSync(dest,{recursive:true});
  for(const [name,data] of idls)writeFileSync(resolve(dest,name),JSON.stringify(data,null,2)+'\n');
  console.log('Imported the matching Mainnet Core and Games IDLs. No transactions submitted.');
}catch(e){console.error(e.message);process.exitCode=1;}
