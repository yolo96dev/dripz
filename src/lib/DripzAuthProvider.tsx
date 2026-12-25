import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useConnection, useWallet } from '@solana/wallet-adapter-react';
import type { User } from '@supabase/supabase-js';
import { chatClient, CHAT_NETWORK, CHAT_NETWORK_LABEL, CHAT_GENESIS, hasWalletIdentity } from './chat';

type AuthValue = {
  verified: boolean;
  busy: boolean;
  ready: boolean;
  error: string;
  login: () => Promise<void>;
  logout: () => Promise<void>;
};
const AuthContext = createContext<AuthValue | null>(null);
export function useDripzAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('DripzAuthProvider must be inside SolanaWalletProvider');
  return value;
}

// One owner of the authentication lifecycle; chat consumes the same session.
export function DripzAuthProvider({ children }: { children: ReactNode }) {
  const { connection } = useConnection();
  const { publicKey, connected, signMessage } = useWallet();
  const address = connected ? publicKey?.toBase58() ?? null : null;
  const walletRef = useRef(address);
  walletRef.current = address;
  // Change identity immediately during render, not only in a delayed effect.
  // A->B->A and RPC swaps invalidate every older asynchronous login.
  const scopeRef=useRef({address,connection});
  if(scopeRef.current.address!==address||scopeRef.current.connection!==connection)scopeRef.current={address,connection};
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(false);
  const [validated, setValidated] = useState<{ scope: typeof scopeRef.current; userId: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<{ wallet: string | null; message: string } | null>(null);
  const pending = useRef(false);
  const generation = useRef(0);
  const previous = useRef<typeof scopeRef.current | null>(null);
  const attempted = useRef<string | null>(null);
  const blocked = useRef<string | null>(null);
  const verified = !!address && validated?.scope === scopeRef.current && validated.userId === user?.id && hasWalletIdentity(user, address);

  useEffect(() => {
    const db = chatClient;
    if (!db) { setReady(true); return; }
    let active = true;
    const { data: { subscription } } = db.auth.onAuthStateChange((_event, session) => {
      if (active) { setUser(session?.user ?? null); setReady(true); }
    });
    // Also handle initialization errors without leaving the UI permanently loading.
    void db.auth.getSession().then(({ data, error }) => {
      if (!active) return;
      if (error) setFailure({ wallet: walletRef.current, message: error.message });
      // INITIAL_SESSION is emitted by onAuthStateChange; avoid overwriting a newer user.
      if (error || !data.session) setReady(true);
    }).catch(() => { if (active) setReady(true); });
    return () => { active = false; subscription.unsubscribe(); };
  }, []);

  const clearSession = useCallback(async () => {
    if (!chatClient) return;
    const { error } = await chatClient.auth.signOut({ scope: 'local' });
    if (error) throw error;
  }, []);

  // Wallet changes immediately invalidate the prior login. A disconnect clears
  // the session, but initial page-load wallet restoration does not.
  useEffect(() => {
    const old = previous.current;
    const next=scopeRef.current;
    if (old === next) return;
    previous.current = next;
    generation.current++;
    attempted.current = null;
    if(old?.address!==address)blocked.current = null;
    setValidated(null);
    setFailure(null);
    if (old?.address && !address && !pending.current) {
      pending.current = true;
      setBusy(true);
      void clearSession().catch(e => console.warn('Dripz sign-out:', e)).finally(() => {
        pending.current = false;
        setBusy(false);
      });
    }
  }, [address, connection, clearSession]);

  const login = useCallback(async () => {
    const expected = walletRef.current;
    if (!expected || !ready || pending.current) return;
    // An explicit retry is allowed if a previous disconnect was rejected.
    blocked.current = null;
    const db = chatClient;
    const network = CHAT_NETWORK;
    attempted.current = expected;
    if (!db || !network) { setFailure({ wallet: expected, message: 'Dripz authentication is not configured.' }); return; }
    if (publicKey?.toBase58() !== expected) return;
    const scope=scopeRef.current;
    if(scope.connection!==connection||scope.address!==expected)return;
    const ticket = generation.current;
    const current = () => mounted.current && scopeRef.current===scope && walletRef.current === expected && generation.current === ticket && blocked.current !== expected;
    pending.current = true;
    setBusy(true);
    setFailure(null);
    try {
      const [result, genesis] = await Promise.all([db.rpc('dripz_chat_network_v2', {p_network: network}), connection.getGenesisHash()]);
      if (result.error) throw new Error(result.error.message);
      if (result.data !== network || genesis !== CHAT_GENESIS[network]) throw new Error('Dripz database and Solana network do not match.');
      if (!current()) return;
      const { data: sessionData, error: sessionError } = await db.auth.getSession();
      if (sessionError) throw sessionError;
      if (!current()) return;
      if (sessionData.session) {
        // Verify the cached session with the Auth server before accepting it.
        const { data, error } = await db.auth.getUser();
        if (!current()) return;
        if (!error && hasWalletIdentity(data.user, expected)) {
          setUser(data.user); setValidated({ scope, userId: data.user!.id }); return;
        }
      }
      if (sessionData.session) await clearSession();
      if (!current()) return;
      if (!signMessage) throw new Error('This wallet does not support login signatures. Use a compatible wallet.');
      const url = new URL('/', window.location.origin);
      if (url.protocol !== 'https:' && !(import.meta.env.DEV && url.protocol === 'http:' && url.hostname === 'localhost')) throw new Error('Use HTTPS or http://localhost to sign in.');
      const now = Date.now();
      const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
      const message = [
        `${url.host} wants you to sign in with your Solana account:`, expected, '',
        `Sign in to Dripz (${CHAT_NETWORK_LABEL}). No transaction or spending approval.`, '',
        `URI: ${url.href}`, 'Version: 1',
        'Chain ID: solana:mainnet',
        `Nonce: ${nonce}`, `Issued At: ${new Date(now).toISOString()}`,
        `Expiration Time: ${new Date(now + 300_000).toISOString()}`,
      ].join('\n');
      const signature = await signMessage(new TextEncoder().encode(message));
      if (!current()) return;
      if (!(signature instanceof Uint8Array) || signature.length !== 64) throw new Error('Invalid Solana signature returned by wallet.');
      if (Date.now() >= now + 300_000) throw new Error('Login request expired. Try again.');
      if(await connection.getGenesisHash()!==CHAT_GENESIS[network])throw Error('Solana network changed during sign-in.');
      if(!current())return;
      const { data, error } = await db.auth.signInWithWeb3({ chain: 'solana', message, signature });
      if (error) throw error;
      if (!current()) return; // finally clears a session issued for a stale wallet.
      if (!data.session) throw new Error('Supabase did not return a login session. Try again.');
      // The initial token response may not include the full identities array.
      // Fetch the authenticated user from Supabase before checking ownership.
      const { data: confirmed, error: confirmedError } = await db.auth.getUser();
      if (!current()) return;
      if (confirmedError) throw new Error(`Unable to confirm login: ${confirmedError.message}`);
      if (!confirmed.user || confirmed.user.id !== data.session.user.id || !hasWalletIdentity(confirmed.user, expected)) {
        await clearSession();
        throw new Error('Supabase did not return a matching verified Solana identity. Check auth.identities in the chat project.');
      }
      setUser(confirmed.user);
      setValidated({ scope, userId: confirmed.user.id });
    } catch (e: unknown) {
      if (current()) { setValidated(null); setFailure({ wallet: expected, message: e instanceof Error ? e.message : String((e as {message?: unknown})?.message ?? 'Login failed. Try again.') }); }
    } finally {
      // A wallet switch during a pending signature cannot carry over a session.
      if (!current()) { try { await clearSession(); } catch (e) { console.warn('Dripz session cleanup:', e); } }
      pending.current = false;
      if(mounted.current)setBusy(false);
    }
  }, [ready, publicKey, connection, signMessage, clearSession]);

  useEffect(() => {
    if (ready && address && !busy && !verified && attempted.current !== address && blocked.current !== address) void login();
  }, [ready, address, busy, verified, login]);

  const logout = useCallback(async () => {
    blocked.current = walletRef.current;
    generation.current++;
    setValidated(null);
    setUser(null);
    setFailure(null);
    // If a signature is pending, it is invalidated above; its finally block
    // clears any late session before another wallet can authenticate.
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try { await clearSession(); }
    catch (e) { console.warn('Dripz sign-out:', e); }
    finally { pending.current = false; setBusy(false); }
  }, [clearSession]);

  return <AuthContext.Provider value={{ verified, busy, ready, error: failure?.wallet === address ? failure?.message ?? '' : '', login, logout }}>{children}</AuthContext.Provider>;
}
