// Read-only statistics from Dripz's existing verified round reader.
// All amounts remain exact lamports until presentation.
export type ProfileGame = 'all' | 'jackpot' | 'coinflip';
export type ProfileRound = { key: string; game: 'jackpot' | 'coinflip'; at: number; wager: bigint; payout: bigint; pending: bigint; won: boolean };
export type RoundSource = { publicKey: { toBase58(): string }; account: any };
const uint = (v: unknown): bigint => {
  const s = String(v ?? '');
  if (!/^\d+$/.test(s)) throw new Error('Invalid round amount');
  return BigInt(s);
};
export function collectProfileRounds(rows: RoundSource[], wallet: string, game: 'jackpot' | 'coinflip'): ProfileRound[] {
  const seen = new Set<string>();
  const result: ProfileRound[] = [];
  for (const { publicKey, account: r } of rows) {
    if (r.kind !== (game === 'jackpot' ? 1 : 0) || r.state !== 2) continue;
    const key = publicKey.toBase58();
    if (seen.has(key)) continue;
    seen.add(key);
    const e = r.entries.find((entry: any) => entry.wallet.toBase58() === wallet);
    if (!e) continue;
    const wager = uint(e.amount);
    const won = r.winner.toBase58() === wallet;
    const payout = won ? uint(r.prize) : 0n;
    const at = Number(uint(r.settledAt)) * 1000;
    if (!Number.isSafeInteger(at) || at <= 0 || at > 8.64e15) throw new Error('Invalid round settlement timestamp');
    result.push({ key, game, at, wager, payout, pending: won && !e.claimed ? payout : 0n, won });
  }
  return result.sort((a,b) => a.at-b.at || a.key.localeCompare(b.key));
}
export function summarizeProfileRounds(rows: ProfileRound[]) {
  let wager = 0n, payout = 0n, biggest = 0n, pending = 0n, wins = 0;
  const sorted = [...rows].sort((a,b) => a.at-b.at || a.key.localeCompare(b.key));
  for (const r of sorted) {
    wager += r.wager; payout += r.payout; pending += r.pending;
    if (r.payout > biggest) biggest = r.payout;
    if (r.won) wins++;
  }
  // Plot last 30 settlements relative to the start of that window, not fabricated daily values.
  let cumulative = 0n;
  const recent = sorted.slice(-30);
  const points = [0n, ...recent.map(r => (cumulative += r.payout-r.wager))];
  return { wager, payout, biggest, pending, pnl: payout-wager, wins, losses: sorted.length-wins, count: sorted.length, sorted, recent, points };
}
export function formatProfileSol(value: bigint, signed = false) {
  const abs = value < 0n ? -value : value;
  const cents = (abs + 5_000_000n)/10_000_000n;
  const whole = (cents/100n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${value < 0n ? '−' : signed && value > 0n ? '+' : ''}${whole}.${(cents%100n).toString().padStart(2,'0')}`;
}
export function profileChartPoints(values: bigint[], width = 320, height = 96, pad = 7) {
  const lo = values.reduce((a,b)=>a<b?a:b,0n), hi = values.reduce((a,b)=>a>b?a:b,0n);
  const y = (v: bigint) => hi === lo ? height/2 : pad + Number((hi-v)*1000000n/(hi-lo))/1e6*(height-2*pad);
  return { zeroY: y(0n), points: values.map((v,i)=>({ x: pad+(width-2*pad)*i/Math.max(1,values.length-1), y: y(v) })) };
}

// Zoom stays anchored to the newest settlement. The complete loaded history
// is reachable, even when the last zoom step is not a power of two.
export function profileChartZoom(sorted: readonly ProfileRound[], requestedCount = 30) {
  const total = sorted.length;
  const levels = [...new Set([5, 10, 15, 30].map(n => Math.min(n, total)))];
  for (let n = 60; n < total; n *= 2) levels.push(n);
  if (levels[levels.length - 1] !== total) levels.push(total);
  const target = Number.isFinite(requestedCount) ? Math.max(0, Math.trunc(requestedCount)) : 30;
  const index = levels.findIndex(n => n >= target);
  const level = index < 0 ? levels.length - 1 : index;
  const count = levels[level];
  const end = total;
  const start = end - count;
  const rounds = sorted.slice(start, end);
  let net = 0n;
  const values = [0n, ...rounds.map(r => (net += r.payout - r.wager))];
  return { count, start, end, rounds, values, net,
    zoomInCount: level > 0 ? levels[level - 1] : null,
    zoomOutCount: level < levels.length - 1 ? levels[level + 1] : null };
}

// Right-hand SOL scale: five-SOL increments by default. Widen to nice
// multiples for larger values so axis labels never overlap or clip the line.
export function profileChartAxis(values: readonly bigint[]) {
  const sol = 1_000_000_000n;
  const lo = values.reduce((a,b) => a < b ? a : b, 0n);
  const hi = values.reduce((a,b) => a > b ? a : b, 0n);
  const floorDiv = (v: bigint, d: bigint) => v < 0n ? -((-v + d - 1n) / d) : v / d;
  const ceilDiv = (v: bigint, d: bigint) => -floorDiv(-v, d);
  let step = 5n * sol;
  let min = 0n, max = 0n;
  for (let decade = 1n, done = false; !done; decade *= 10n) {
    for (const multiple of [1n, 2n, 5n]) {
      const candidate = multiple * decade * sol;
      if (candidate < 5n * sol) continue;
      step = candidate;
      min = floorDiv(lo, step) * step;
      max = ceilDiv(hi, step) * step;
      if (min === 0n && max === 0n) { min = -step; max = step; }
      else if (max - min === step) { if (max === 0n) min -= step; else max += step; }
      if ((max - min) / step <= 6n) { done = true; break; }
    }
  }
  const ticks: bigint[] = [];
  for (let v = max; v >= min; v -= step) ticks.push(v);
  return { min, max, step, ticks };
}
