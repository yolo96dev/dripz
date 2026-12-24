import { Program, type Idl } from '@coral-xyz/anchor';
import { Buffer } from 'buffer';
import { committedHybridBeacon, isHybridVersion } from '../lib/jackpotResults';
import { Connection, PublicKey, SystemProgram, Transaction, type AccountInfo } from '@solana/web3.js';

import { RPC, GENESIS, CORE, GAMES, MINT, referralsEnabled, assertConfigured } from './deployment';
export { RPC, GENESIS, CORE, GAMES, MINT, referralsEnabled };
export const TOKEN = new PublicKey('TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA');
export const ATA = new PublicKey('ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL');
export const EMPTY = SystemProgram.programId;
const idls = import.meta.glob('./idl/*.json', { eager: true, import: 'default' });
export const asBig = (value: { toString(): string } | string | number | bigint) => BigInt(value.toString());
export const pda = (program: PublicKey, ...seeds: (string | Buffer)[]) => PublicKey.findProgramAddressSync(seeds.map(s => typeof s === 'string' ? Buffer.from(s) : s), program)[0];
export const le64 = (value: { toString(): string }) => { const out = Buffer.alloc(8); out.writeBigUInt64LE(asBig(value)); return out; };
export function amount(raw: { toString(): string } | bigint | number, decimals: number) {
  const n = asBig(raw); const neg = n < 0n; const abs = neg ? -n : n; const scale = 10n ** BigInt(decimals);
  return `${neg ? '-' : ''}${abs / scale}${decimals ? '.' + (abs % scale).toString().padStart(decimals, '0').replace(/0+$/, '').padEnd(1,'0') : ''}`;
}
export async function assertMainnet(connection: Connection) {
  assertConfigured();
  if (await connection.getGenesisHash() !== GENESIS) throw new Error('Refusing non-mainnet RPC.');
}
function getProgram(connection: Connection, name: string, expected: PublicKey) {
  assertConfigured();
  const idl = idls[`./idl/${name}.json`] as Idl | undefined;
  if (!idl) throw new Error(`Import the deployed Mainnet ${name}.json into src/solana/idl and restart Vite.`);
  if (idl.address !== expected.toBase58()) throw new Error(`${name} IDL address does not match the deployed program.`);
  return new Program(idl, { connection });
}
export const getPrograms = (connection: Connection) => ({ core: getProgram(connection,'dripz_core',CORE), games: getProgram(connection,referralsEnabled ? 'dripz_games_referrals' : 'dripz_games',GAMES) });
export function decode(program: Program, name: string, account: AccountInfo<Buffer> | null, optional = false): any {
  if (!account) { if (optional) return null; throw new Error(`Missing ${name} account`); }
  if (!account.owner.equals(program.programId)) throw new Error(`Wrong owner for ${name}`);
  return program.coder.accounts.decode(name, account.data);
}
export function jackpotPhase(round: any, now: number) {
  if (!round) return 'No active lobby';
  if (![5,6,7,8].includes(round.version)) return 'Unsupported round version';
  if (round.state === 1) return isHybridVersion(round.version)?'Proof verified · awaiting settlement':'Awaiting oracle';
  if (round.state === 2) return 'Settled';
  if (round.state === 3) return 'Cancelled';
  if (round.state !== 0) return 'Unknown state';
  const time=BigInt(Math.floor(now/1000)),deadline=asBig(round.deadline);
  if (round.entries.length < 2) {
    if(isHybridVersion(round.version)&&time>=deadline)return 'Lobby expired · awaiting cancellation';
    return round.entries.length ? 'Waiting for second player' : 'Waiting for first player';
  }
  const frozen=round.version===8&&asBig(round.requestSlot)>0n;
  if(!frozen&&time<deadline)return 'Betting open';
  if(round.version===8&&!frozen)return time>=deadline+asBig(round.oracleTimeout)?'Uncommitted round expired · awaiting cancellation':'Betting ended · awaiting on-chain freeze';
  if(isHybridVersion(round.version)){
    const schedule=committedHybridBeacon(deadline,round.version,asBig(round.requestedAt),asBig(round.requestSlot));
    if(schedule&&time<schedule.time)return 'Waiting for drand beacon';
    return time>=(frozen?asBig(round.requestedAt):deadline)+asBig(round.oracleTimeout)?'Oracle delayed · awaiting original proof':'Awaiting hybrid proof';
  }
  return 'Betting locked';
}
// A wallet can create or update only its own profile.
export async function buildProfile(connection: Connection, wallet: PublicKey, username: string, url: string) {
  await assertMainnet(connection);
  username = username.trim();
  if (!/^[a-zA-Z0-9_-]{2,24}$/.test(username)) throw new Error('Username: 2–24 ASCII letters, digits, underscores or hyphens.');
  if (!/^(https:\/\/|ipfs:\/\/)/.test(url) || Buffer.byteLength(url,'utf8') > 200) throw new Error('Profile URL must start with https:// or ipfs:// and be at most 200 bytes.');
  const {core} = getPrograms(connection);
  const config = pda(CORE,'config'), player = pda(CORE,'player',wallet.toBuffer());
  const [programInfo, configInfo, playerInfo] = await connection.getMultipleAccountsInfo([CORE,config,player],'confirmed');
  const configuration = decode(core,'config',configInfo);
  if (!programInfo?.executable || configuration.version !== 2) throw new Error('Core deployment mismatch');
  if (configuration.pausedMask & 1) throw new Error('Profile editing is temporarily unavailable.');
  const current = decode(core,'player',playerInfo,true);
  if (current && !current.wallet.equals(wallet)) throw new Error('Player account wallet mismatch');
  const usernameRecord = pda(CORE,'username',username.toLowerCase());
  const record = await connection.getAccountInfo(usernameRecord,'confirmed');
  if (record) {
    const owner = decode(core,'usernameRecord',record);
    if (owner.version !== 1 || !owner.wallet.equals(wallet)) throw new Error('Username already taken. Choose another username.');
  }
  const tx = new Transaction();
  if (!current) tx.add(await core.methods.initializePlayer().accountsStrict({wallet,player,systemProgram:SystemProgram.programId}).instruction());
  tx.add(await core.methods.setProfile(username,url,null).accountsStrict({config,wallet,player,usernameRecord,systemProgram:SystemProgram.programId}).instruction());
  const latest = await connection.getLatestBlockhash('confirmed');
  tx.feePayer = wallet; tx.recentBlockhash = latest.blockhash;
  return {tx,latest};
}

export async function verifyDeployment(connection:Connection):Promise<void>{
  await assertMainnet(connection);
  const {core,games}=getPrograms(connection);
  const keys=[CORE,GAMES,MINT,pda(CORE,'config'),pda(GAMES,'config'),pda(CORE,'rewards'),pda(CORE,'game',GAMES.toBuffer())];
  const [cp,gp,mint,ci,gi,ri,regi]=await connection.getMultipleAccountsInfo(keys,'finalized');
  if(!cp?.executable||!gp?.executable)throw Error('Mainnet programs are not deployed.');
  if(!mint||!mint.owner.equals(TOKEN)||mint.data.length!==82||mint.data[44]!==6||mint.data[45]!==1)throw Error('Unexpected DRIPZ token mint.');
  const c=decode(core,'config',ci),g=decode(games,'gamesConfig',gi),r=decode(core,'rewards',ri),reg=decode(core,'registration',regi);
  if(c.version!==2||g.version!==5||r.version!==2)throw Error('Mainnet program layout requires review.');
  if(!r.mint.equals(MINT)||!r.tokenProgram.equals(TOKEN)||asBig(r.unit)!==1000000n)throw Error('Reward configuration mismatch.');
  if(!reg.enabled||!reg.program.equals(GAMES))throw Error('Mainnet games registration is unavailable.');
}
