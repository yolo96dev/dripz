// Display reads only. Do not use these helpers to build, sign, or confirm a transaction.
import type { AccountInfo, Connection, PublicKey } from '@solana/web3.js';
import type { Buffer } from 'buffer';

type Info = AccountInfo<Buffer> | null;
const hints = new WeakMap<Connection, Map<string, {key:PublicKey | null;slot:number}>>();
const rents = new WeakMap<Connection, Map<number, { expires: number; promise: Promise<number> }>>();

// A cached PDA is a hint, never cached account state. Validate the pointer
// from the newly fetched head every time, including when a round rolls over.
export async function readLinkedDisplayAccounts(
  c: Connection, namespace: string, head: PublicKey[],
  pointer: (values: Info[]) => PublicKey | null,
  linked: (key: PublicKey) => PublicKey[],
) {
  let map = hints.get(c);
  if (!map) { map = new Map(); hints.set(c, map); }
  let hint = map.get(namespace)?.key ?? null;
  let minSlot: number | undefined;
  for (let attempt = 0; attempt < 3; attempt++) {
    const keys = [...head, ...(hint ? linked(hint) : [])];
    const result = await c.getMultipleAccountsInfoAndContext(keys, {
      commitment: 'confirmed', ...(minSlot === undefined ? {} : { minContextSlot: minSlot }),
    });
    const slot = result.context.slot;
    if (!Number.isSafeInteger(slot) || slot < (minSlot ?? 0) || result.value.length !== keys.length)
      throw Error('Invalid live account context');
    const first = result.value.slice(0, head.length);
    const actual = pointer(first);
    if (actual === null || (hint && actual.equals(hint))) {
      // Reject a late/lagging provider reply instead of rolling the display
      // backwards. Do not force a new minContextSlot on ordinary warm reads.
      if (slot < (map.get(namespace)?.slot ?? 0)) throw Error('Live account context regressed');
      map.set(namespace,{key:actual,slot});
      return { head: first, linked: actual ? result.value.slice(head.length) : [], key: actual, slot };
    }
    hint = actual;
    minSlot = slot;
  }
  throw Error('Live account pointer changed during refresh');
}

export function displayRent(c: Connection, length: number): Promise<number> {
  let map = rents.get(c);
  if (!map) { map = new Map(); rents.set(c, map); }
  const old = map.get(length);
  if (old && old.expires > Date.now()) return old.promise;
  const promise = c.getMinimumBalanceForRentExemption(length, 'confirmed').then(rent => {
    if (!Number.isSafeInteger(rent) || rent < 0) throw Error('Invalid rent exemption');
    return rent;
  });
  const entry = {expires: Date.now() + 60_000, promise};
  map.set(length, entry);
  void promise.catch(() => { if (map!.get(length) === entry) map!.delete(length); });
  if (map.size > 64) map.delete(map.keys().next().value!);
  return promise;
}

// Shared WS is only an invalidation signal. HTTP + owner/PDA checks remain
// authoritative. Coalesce bursts, let callers queue a follow-up while busy,
// and remove all subscriptions/timers on scope changes. Callers serialize reads.
export function watchDisplayAccounts(c: Connection, keys: PublicKey[], refresh: () => void, delay = 300) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const ids: number[] = [];
  const schedule = () => {
    if (stopped || document.hidden || timer !== undefined) return;
    timer = setTimeout(() => { timer = undefined; if (!stopped && !document.hidden) refresh(); }, delay);
  };
  for (const key of new Map(keys.map(k => [k.toBase58(), k])).values()) {
    try { ids.push(c.onAccountChange(key, schedule, 'confirmed')); } catch { /* poll fallback */ }
  }
  return () => {
    stopped = true;
    clearTimeout(timer);
    for (const id of ids) void c.removeAccountChangeListener(id).catch(() => {});
  };
}
