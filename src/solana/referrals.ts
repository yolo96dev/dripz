import { Connection, PublicKey, SystemProgram, Transaction } from '@solana/web3.js';
import { CORE, GAMES, pda, decode, asBig, referralsEnabled, assertMainnet, getPrograms } from './client';
export const bindingKey = (wallet: PublicKey) => pda(GAMES,'referral-binding',wallet.toBuffer());
export const rewardKey = (wallet: PublicKey) => pda(GAMES,'referral-reward',wallet.toBuffer());
export function wagerReferralAccounts(round: PublicKey,wallet: PublicKey): Record<string, PublicKey> { return referralsEnabled ? {binding:bindingKey(wallet),referralWager:pda(GAMES,'referral-wager',round.toBuffer(),wallet.toBuffer())} : {}; }
export function claimReferralAccounts(round: PublicKey,wallet: PublicKey): Record<string, PublicKey> { return referralsEnabled ? {referralWager:pda(GAMES,'referral-wager',round.toBuffer(),wallet.toBuffer())} : {}; }
export async function resolveReferral(c:Connection,name:string) {
 if(!referralsEnabled) throw Error('Referrals disabled');
 if(!/^[a-zA-Z0-9_-]{2,24}$/.test(name)) throw Error('Invalid referral username');
 await assertMainnet(c);
 const username=name.toLowerCase(), usernameRecord=pda(CORE,'username',username);
 const info=await c.getAccountInfo(usernameRecord,'finalized');
 const record=decode(getPrograms(c).core,'usernameRecord',info);
 if(record.version!==1 || !PublicKey.isOnCurve(record.wallet.toBytes())) throw Error('Invalid referral owner');
 return {username,usernameRecord,referrer:record.wallet as PublicKey};
}
export async function buildBindReferral(c:Connection,wallet:PublicKey,name:string,expected:PublicKey) {
 const {username,usernameRecord,referrer}=await resolveReferral(c,name);
 if(!referrer.equals(expected)||referrer.equals(wallet)) throw Error('Invalid or changed referral owner');
 const binding=bindingKey(wallet);
 if(await c.getAccountInfo(binding,'confirmed')) throw Error('Wallet already has a referral binding');
 return new Transaction().add(await getPrograms(c).games.methods.bindReferral(username).accountsStrict({wallet,usernameRecord,binding,systemProgram:SystemProgram.programId}).instruction());
}
export async function readReferralStats(c:Connection,wallet:PublicKey) {
 if(!referralsEnabled) throw Error('Referrals disabled'); await assertMainnet(c);
 const games=getPrograms(c).games;
 const info=await c.getAccountInfo(rewardKey(wallet),'confirmed');
 const reward=decode(games,'referralReward',info,true);
 if(reward && (reward.version!==1 || !reward.wallet.equals(wallet))) throw Error('Invalid referral reward');
 const earned=asBig(reward?.earned??0),claimed=asBig(reward?.claimed??0),volume=asBig(reward?.volume??0);
 if(claimed>earned) throw Error('Invalid referral accounting');
 return {earned,claimed,volume,available:earned-claimed};
}
export async function buildClaimReferral(c:Connection,wallet:PublicKey) {
 const stats=await readReferralStats(c,wallet); if(stats.available<=0n) throw Error('No referral rewards available');
 return new Transaction().add(await getPrograms(c).games.methods.claimReferral().accountsStrict({wallet,reward:rewardKey(wallet)}).instruction());
}

export async function readReferralBinding(c:Connection,wallet:PublicKey):Promise<PublicKey|null> {
 await assertMainnet(c);
 const b=decode(getPrograms(c).games,'referralBinding',await c.getAccountInfo(bindingKey(wallet),'confirmed'),true);
 if(!b)return null;
 if(b.version!==1||!b.wallet.equals(wallet)||b.referrer.equals(wallet))throw Error('Invalid referral binding');
 return b.referrer;
}
