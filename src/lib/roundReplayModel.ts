// Pure, transaction-free playback model for finalized historical game outcomes.
export type ReplayKind = 0 | 1;
export type ReplayProfile = { name: string; avatar: string; level?: number };
export type ReplayProfiles = Record<string, ReplayProfile>;

const U64 = 1n << 64n;
export function replayU64(value: unknown): bigint {
  const text = String(value);
  if (!/^\d{1,20}$/.test(text)) throw Error("Invalid replay integer");
  const n = BigInt(text);
  if (n >= U64) throw Error("Replay integer exceeds u64");
  return n;
}

export type ReplayPlayer = {
  wallet: string;
  amount: bigint;
  start: bigint;
  end: bigint;
  side?: 0 | 1;
  claimed: boolean;
};
export type RoundReplayData = {
  address: string;
  kind: ReplayKind;
  source: string;
  nonce: bigint;
  version: number;
  players: ReplayPlayer[];
  pot: bigint;
  prize: bigint;
  bonus: bigint;
  winnerIndex: number;
  draw: bigint;
  payoutClaimed: boolean;
};

export type ReplayInput = {
  address: string;
  kind: ReplayKind;
  source: string;
  nonce: unknown;
  version: number;
  state: number;
  creator: string;
  creatorSide: number;
  wager: unknown;
  entries: { wallet: string; amount: unknown; claimed: boolean }[];
  pot: unknown;
  prize: unknown;
  bonus: unknown;
  feeBps: number;
  winner: string;
  recordedDraw: unknown;
  recomputedDraw: unknown;
};

// The caller authenticates the account/PDA and computes this draw using the
// existing fairnessDraw implementation and stored randomness. This adapter
// additionally rejects inconsistent historical totals, ticket, winner or prize.
// It does not assert independent oracle/transaction verification.
export function buildRoundReplay(input: ReplayInput): RoundReplayData {
  if (input.state !== 2) throw Error("Only settled rounds can be replayed.");
  if (input.kind !== 0 && input.kind !== 1) throw Error("Replay is available for Jackpot and Coinflip.");
  if (!(input.kind === 1 ? [5,6,7,8] : [5]).includes(input.version)) throw Error("Unsupported round version");
  if (!Number.isInteger(input.feeBps) || input.feeBps < 0 || input.feeBps > 500) throw Error("Invalid recorded fees");
  if (!Array.isArray(input.entries) || input.entries.length < 2 || input.entries.length > 100) throw Error("Invalid player records");
  const pot = replayU64(input.pot), prize = replayU64(input.prize), bonus = replayU64(input.bonus);
  const draw = replayU64(input.recomputedDraw);
  if (draw !== replayU64(input.recordedDraw)) throw Error("Recorded and recomputed draws do not match.");
  if (!pot) throw Error("Empty pot");
  const seen = new Set<string>();
  let total = 0n;
  const players: ReplayPlayer[] = input.entries.map(entry => {
    if (!entry.wallet || seen.has(entry.wallet)) throw Error("Duplicate or missing player");
    seen.add(entry.wallet);
    const amount = replayU64(entry.amount);
    if (!amount) throw Error("Invalid player amount");
    const start = total;
    total += amount;
    return {wallet:entry.wallet, amount, start, end:total - 1n, claimed:entry.claimed};
  });
  if (total !== pot) throw Error("Recorded player totals do not match the pot.");
  let winnerIndex: number;
  if (input.kind === 0) {
    if (players.length !== 2 || players[0].wallet !== input.creator || ![0,1].includes(input.creatorSide) || bonus !== 0n || draw > 1n) throw Error("Invalid Coinflip record");
    const wager = replayU64(input.wager);
    if (players.some(p => p.amount !== wager)) throw Error("Coinflip amounts do not match");
    const side = input.creatorSide as 0 | 1;
    players[0].side = side;
    players[1].side = side === 0 ? 1 : 0;
    winnerIndex = Number(draw) === side ? 0 : 1;
  } else {
    if (draw >= pot) throw Error("Recorded ticket is outside the pot");
    winnerIndex = players.findIndex(p => draw >= p.start && draw <= p.end);
  }
  if (winnerIndex < 0 || players[winnerIndex]?.wallet !== input.winner) throw Error("Recorded winner does not match the recomputed draw.");
  if (prize !== pot - pot * BigInt(input.feeBps) / 10000n + bonus) throw Error("Recorded prize does not match the round arithmetic.");
  return {address:input.address,kind:input.kind,source:input.source,nonce:replayU64(input.nonce),version:input.version,players,pot,prize,bonus,winnerIndex,draw,payoutClaimed:players[winnerIndex].claimed};
}

export function replaySol(amount: bigint): string {
  const whole = amount / 1_000_000_000n;
  const fraction = (amount % 1_000_000_000n).toString().padStart(9,"0").replace(/0+$/,"");
  return whole.toLocaleString("en-US") + (fraction ? "." + fraction : "");
}
export function replayChance(amount: bigint, pot: bigint): string {
  const basisPoints = amount * 10_000n / pot;
  if (basisPoints === 0n && amount > 0n) return "<0.01%";
  return (basisPoints / 100n).toString() + "." + (basisPoints % 100n).toString().padStart(2,"0") + "%";
}
export function replayMultiplier(prize: bigint, stake: bigint): string {
  const hundredths = (prize * 100n + stake / 2n) / stake;
  return (hundredths / 100n).toLocaleString("en-US") + "." + (hundredths % 100n).toString().padStart(2,"0") + "×";
}

// Fixed decorative sequence, not a replacement for the weighted draw. The
// centre tile is always the already-authenticated winner; no new randomness.
export function buildReplayReel(playerCount: number, winnerIndex: number) {
  if (!Number.isInteger(playerCount) || playerCount < 2 || playerCount > 100 || !Number.isInteger(winnerIndex) || winnerIndex < 0 || winnerIndex >= playerCount) throw Error("Invalid replay reel");
  const travel = Math.min(35, Math.max(14, playerCount * 3));
  const buffer = 8;
  const start = buffer;
  const stop = start + travel;
  const entries = Array.from({length:stop+buffer+1}, (_,i)=>((winnerIndex+i-stop)%playerCount+playerCount)%playerCount);
  return {entries,start,stop};
}
export function replayEase(progress: number): number {
  const p = Math.max(0,Math.min(1,progress));
  return 1 - Math.pow(1-p,3);
}
export function replayCoinAngle(outcome: bigint, progress: number): number {
  if (outcome !== 0n && outcome !== 1n) throw Error("Invalid coin side");
  return (360*6 + Number(outcome)*180) * replayEase(progress);
}
