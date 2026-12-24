export type GuideStatus = "none" | "pending" | "completed" | "skipped";
export type GuideAction = "register" | "viewed" | "completed" | "skipped";
export type GuideRecord = { status: GuideStatus; viewed: boolean };
export type ProfileStage = "unknown" | "incomplete" | "ready";
export type GuideCard = { id: string; title: string; description: string; art: readonly string[]; color: string; fallback: string };
export type GuidePage = { title: string; introduction: string; cards: readonly GuideCard[]; note?: string };

export const GUIDE_PAGES: readonly GuidePage[] = [
  {
    title: "Welcome",
    introduction: "Get to know DRIPZ.",
    cards: [
      { id: "welcome", title: "Welcome to DRIPZ", description: "You're in! Take a quick tour of our games, rewards, and everything DRIPZ has to offer.", art: ["guidewelcome","dripz"], color: "#977dee", fallback: "◆" },
    ]
  },
  {
    title: "Explore the games",
    introduction: "Two different games, each with its own rules and on-chain results.",
    cards: [
      { id: "jackpot", title: "Jackpot", description: "Enter a Jackpot, watch the pot grow, and follow the suspense as the spinner slows.", art: ["guidejackpot","jackpot","jackpotgame","jackpotbanner","solana","dripz"], color: "#977dee", fallback: "◈" },
      { id: "coinflip", title: "Coinflip", description: "Pick your side, go head-to-head, and watch it all come down to a single flip.", art: ["guidecoinflip","coinflip","coinflipgame","coinflipbanner","battle","dripzheads","solana"], color: "#58c5d8", fallback: "◉" },
    ]
  },
  {
    title: "Rewards and rankings",
    introduction: "Find your available rewards, token information and weekly results.",
    cards: [
      { id: "daily-case", title: "Daily Case", description: "Check your daily eligibility and open a case to reveal your result.", art: ["guidedailycase","dailycase","case4","case3","wheel"], color: "#d9ad60", fallback: "▣" },
      { id: "token", title: "$DRIPZ", description: "View your XP and token balance, and manage conversions, staking and rewards when available.", art: ["guidedripz","guidetoken","dripztoken","dripz"], color: "#9a80fd", fallback: "◆" },
      { id: "weekly-leaderboard", title: "Weekly Leaderboard", description: "View weekly rankings and the reward pool. Claim eligible rewards once the week is finalized.", art: ["guideweeklyleaderboard","guideweeklylb","weeklyleb","leaderboard"], color: "#e0bc76", fallback: "♜" },
    ]
  },
  {
    title: "Responsible Play",
    introduction: "Manage your wager limits, reminders and time away from the website.",
    cards: [
      { id: "responsible-play", title: "Responsible Play", description: "Manage wager limits, session reminders, cooling-off periods and self-exclusion in Profile → Player Hub.", art: ["guideresponsibleplay","responsibleplay","verify","online"], color: "#aab8cb", fallback: "✓" },
    ]
  }
];

export const GUIDE_SLIDES: readonly (GuideCard & { note?: string })[] =
  GUIDE_PAGES.flatMap(page => page.cards);

export const isTerminal = (s: GuideStatus): s is "completed" | "skipped" => s === "completed" || s === "skipped";
export const validStatus = (s: unknown): s is GuideStatus => s === "none" || s === "pending" || s === "completed" || s === "skipped";
export const emptyGuideRecord = (): GuideRecord => ({ status:"none", viewed:false });
export function validGuideRecord(value: unknown): value is GuideRecord {
  if (!value || typeof value !== "object") return false;
  const r = value as Partial<GuideRecord>;
  return validStatus(r.status) && typeof r.viewed === "boolean" &&
    (!isTerminal(r.status) || r.viewed) && (r.status !== "none" || !r.viewed);
}
export function nextGuideRecord(record: GuideRecord, action: GuideAction): GuideRecord {
  if (isTerminal(record.status)) return { status:record.status, viewed:true };
  if (action === "completed" || action === "skipped") return { status:action, viewed:true };
  return { status:"pending", viewed:record.viewed || action === "viewed" };
}
export function mergeGuideRecords(local: GuideRecord, remote: GuideRecord): GuideRecord {
  const status = isTerminal(remote.status) ? remote.status : isTerminal(local.status) ? local.status :
    remote.status === "pending" || local.status === "pending" ? "pending" : "none";
  return { status, viewed:local.viewed || remote.viewed || isTerminal(status) };
}
export function shouldAutoShow(stage: ProfileStage, record: GuideRecord): boolean {
  return stage === "ready" && record.status === "pending" && !record.viewed;
}
export function guideStorageKey(network: string, wallet: string): string {
  return "dripz:getting-started:v3:" + encodeURIComponent(network) + ":" + encodeURIComponent(wallet);
}
export function legacyGuideStorageKey(network: string, wallet: string): string {
  return "dripz:getting-started:v1:" + encodeURIComponent(network) + ":" + encodeURIComponent(wallet);
}
