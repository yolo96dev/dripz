// Daily Case UI safety helpers; the deployed program remains authoritative.
export const CASE_PREVIEW_TTL_MS = 30_000;
export function casePreviewFresh(at: number, now: number) {
  return at > 0 && now >= at && now - at <= CASE_PREVIEW_TTL_MS;
}
export function readCaseClock(info: { owner: { toBase58(): string }; data: Uint8Array } | null): bigint {
  if (!info || info.owner.toBase58() !== "Sysvar1111111111111111111111111111111111111" || info.data.byteLength !== 40)
    throw Error("Solana Clock unavailable.");
  const unix = new DataView(info.data.buffer, info.data.byteOffset, info.data.byteLength).getBigInt64(32, true);
  if (unix <= 0n) throw Error("Invalid Solana Clock.");
  return unix;
}
export function caseLevel(totalMicros: bigint) {
  if (totalMicros < 0n) throw Error("Invalid player XP.");
  let level = 1;
  while (level < 100 && 100000000n * BigInt(level) ** 2n <= totalMicros) level++;
  return level;
}
type DailyWagerInputs = { dailySettlementDay: bigint; dailyWagerLamports: bigint; minimumDailyLamports: bigint; now: bigint };
export function caseDailyWager(input: DailyWagerInputs): bigint {
  const { dailySettlementDay, dailyWagerLamports, minimumDailyLamports, now } = input;
  if (now <= 0n || dailySettlementDay < 0n || dailySettlementDay > now / 86400n ||
      dailyWagerLamports < 0n || minimumDailyLamports <= 0n) throw Error("Daily Case eligibility is unavailable.");
  return dailySettlementDay === now / 86400n ? dailyWagerLamports : 0n;
}
export function caseEligibility(input: DailyWagerInputs & { paused: boolean; pending: boolean; totalMicros: bigint; minimumMicros: bigint; nextEligible: bigint }) {
  if (input.paused) return "Daily Case is paused.";
  if (input.pending) return "A previous case needs to be recovered.";
  if (input.totalMicros < 0n || input.minimumMicros < 0n || input.nextEligible < 0n || input.now <= 0n) return "Daily Case eligibility is unavailable.";
  if (input.now < input.nextEligible) return "Daily Case cooldown is still active.";
  if (input.totalMicros < input.minimumMicros) return "Your account has not reached the current Daily Case eligibility requirement.";
  try {
    if (caseDailyWager(input) < input.minimumDailyLamports) return "Daily Case minimum settled wagers not met.";
  } catch { return "Daily Case eligibility is unavailable."; }
  return null;
}
export function canDiscardCaseReference(input: { hasRound: boolean; chainPending: boolean; expiry: number | null; finalizedHeight: number; submissionInFlight: boolean }) {
  return !input.hasRound && !input.chainPending && !input.submissionInFlight &&
    Number.isSafeInteger(input.finalizedHeight) && input.finalizedHeight >= 0 &&
    (input.expiry === null || (Number.isSafeInteger(input.expiry) && input.expiry >= 0 && input.finalizedHeight > input.expiry));
}
