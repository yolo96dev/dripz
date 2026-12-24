import { PublicKey } from "@solana/web3.js";
import { CORE, GAMES, RPC } from "@/solana/client";
export type DripzNetwork = "mainnet-beta";
export const NetworkId: DripzNetwork = "mainnet-beta";
export const RpcEndpoint = RPC;
export const ProgramIds = {coinflip:GAMES.toBase58(),jackpot:GAMES.toBase58(),core:CORE.toBase58()};
export const PrimaryProgramId = ProgramIds.coinflip;
export function getProgramPublicKey(id:string|null){return id?new PublicKey(id):null;}
