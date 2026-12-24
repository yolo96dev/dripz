// Pure, independently testable Jackpot UI helpers.
const SOL = 1_000_000_000n;
const U64 = (1n << 64n) - 1n;
// Preserve the user's decimal draft, including a trailing dot, without rounding.
export function normalizeWagerInput(input: string): string {
  return input.startsWith(".") ? "0" + input : input;
}
export function assertWagerBounds(amount: bigint, minimum: bigint, maximum: bigint): void {
  if (minimum < 0n || maximum < minimum || maximum > U64)
    throw Error("Wager limits are unavailable. Refresh before wagering.");
  if (amount < minimum) throw Error(`Minimum bet is ${formatWagerLamports(minimum)} SOL.`);
  if (amount > maximum) throw Error(`Maximum bet is ${formatWagerLamports(maximum)} SOL.`);
  if (amount <= 0n) throw Error("Enter a positive SOL amount.");
}
export function parseWagerLamports(input: string, allowZero = false): bigint {
  const s = input.trim();
  if (s.length > 32 || !/^(?:\d+(?:\.\d{0,9})?|\.\d{1,9})$/.test(s))
    throw Error("Invalid bet amount.");
  const [whole, fraction = ""] = s.split(".");
  const n = BigInt(whole || "0") * SOL + BigInt(fraction.padEnd(9, "0") || "0");
  if (n > U64) throw Error("Invalid bet amount.");
  if (!allowZero && n === 0n) throw Error("Enter a positive SOL amount.");
  return n;
}
export function formatWagerLamports(n: bigint): string {
  if (n < 0n || n > U64) throw Error("Amount is outside supported limits.");
  const fraction = (n % SOL).toString().padStart(9, "0").replace(/0+$/, "");
  return (n / SOL).toString() + (fraction ? "." + fraction : "");
}
export function safeProfileImage(value: string): string {
  try {
    const u = new URL(value.trim());
    return u.protocol === "https:" && !u.username && !u.password && !u.port &&
      ["images.dripz.win", "i.ibb.co"].includes(u.hostname) ? u.href : "";
  } catch { return ""; }
}
export function freshness(at: number, now: number, max = 15_000): boolean {
  return at > 0 && now >= at && now - at <= max;
}
export function confirmedStatus(status: { confirmationStatus?: string | null; err: unknown } | null | undefined): "confirmed" | "failed" | "unknown" {
  if (status?.confirmationStatus !== "confirmed" && status?.confirmationStatus !== "finalized") return "unknown";
  if (status.err === undefined) return "unknown";
  return status.err === null ? "confirmed" : "failed";
}
export function refundFor(round: { id: string; status: string; wallet_totals?: readonly { round_id: string; player: string; amount_lamports: string; claimed?: boolean }[] } | null, wallet: string): string {
  if (!wallet || round?.status !== "CANCELLED") return "0";
  const e = round.wallet_totals?.find(row => row.round_id === round.id && row.player === wallet);
  return e?.claimed === false && /^\d{1,20}$/.test(e.amount_lamports) && BigInt(e.amount_lamports) > 0n ? e.amount_lamports : "0";
}
// Retain only a bounded number of values, including negative cache entries.
// Expiration does not mutate earlier UI snapshots.
export class ExpiringMap<K,V> extends Map<K,V> {
  private times = new Map<K,number>();
  constructor(private capacity: number, private ttl: number, private emptyTtl = ttl) { super(); }
  override get(key: K): V | undefined {
    if (!this.has(key)) return undefined;
    return super.get(key);
  }
  override has(key: K): boolean {
    if (!super.has(key)) return false;
    const value = super.get(key);
    const at = this.times.get(key) ?? 0;
    if (Date.now() - at >= (value == null ? this.emptyTtl : this.ttl)) { this.delete(key); return false; }
    return true;
  }
  override set(key: K, value: V): this {
    this.delete(key);
    super.set(key,value); this.times.set(key,Date.now());
    while (this.size > this.capacity) this.delete(this.keys().next().value!);
    return this;
  }
  override delete(key: K): boolean { this.times.delete(key); return super.delete(key); }
  override clear(): void { this.times.clear(); super.clear(); }
}
