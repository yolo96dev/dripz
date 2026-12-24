"use client";

import { useEffect, useState } from "react";
import ResponsiblePlayRestrictions from "@/components/ResponsiblePlayRestrictions";
import GlassDropdown from "@/components/GlassDropdown";
import { createPortal } from "react-dom";
import { useWallet } from "@solana/wallet-adapter-react";
import { useDripzNetwork } from "@/components/navigation";

const SETTINGS_EVENT = "dripz-responsible-play-settings";
const MONITOR_EVENT = "dripz-responsible-play-monitor";
const MINUTE = 60_000;
const PREFIX = "dripz:responsible-play:v1:";
let activeMonitorKey: string | null = null;

type ReminderPreference = 0 | 15 | 30 | 60 | 120;
type Schedule = { minutes: ReminderPreference; nextAt: number };
type Preference = { available: true; minutes: ReminderPreference } | { available: false; minutes: 0 };

function choicesFor(network: string): ReminderPreference[] {
  return [0, 15, 30, 60, 120];
}

function preferenceKey(network: string, wallet: string) {
  return PREFIX + network + ":" + wallet;
}

function parsePreference(raw: string | null, network: string): ReminderPreference {
  if (raw === null) return 0;
  const number = Number(raw);
  return choicesFor(network).includes(number as ReminderPreference) ? number as ReminderPreference : 0;
}

function loadPreference(key: string, network: string): Preference {
  try {
    return { available: true, minutes: parsePreference(window.localStorage.getItem(key), network) };
  } catch {
    return { available: false, minutes: 0 };
  }
}

function storePreference(key: string, network: string, minutes: ReminderPreference): boolean {
  if (!choicesFor(network).includes(minutes)) return false;
  try {
    window.localStorage.setItem(key, String(minutes));
  } catch {
    return false;
  }
  window.dispatchEvent(new CustomEvent<string>(SETTINGS_EVENT, { detail: key }));
  return true;
}

function makeSchedule(minutes: ReminderPreference, now: number): Schedule {
  return { minutes, nextAt: now + minutes * MINUTE };
}

function loadSchedule(key: string, minutes: ReminderPreference, now: number): Schedule {
  try {
    const candidate: unknown = JSON.parse(window.sessionStorage.getItem(key + ":tab") || "null");
    if (candidate && typeof candidate === "object" && "minutes" in candidate && "nextAt" in candidate &&
        candidate.minutes === minutes && typeof candidate.nextAt === "number" &&
        Number.isSafeInteger(candidate.nextAt) && candidate.nextAt > 0 &&
        candidate.nextAt <= now + minutes * MINUTE + MINUTE) {
      return { minutes, nextAt: candidate.nextAt };
    }
  } catch { /* Local reminder only: fall back to an in-memory schedule. */ }
  return makeSchedule(minutes, now);
}

function persistSchedule(key: string, schedule: Schedule | null) {
  try {
    if (schedule) window.sessionStorage.setItem(key + ":tab", JSON.stringify(schedule));
    else window.sessionStorage.removeItem(key + ":tab");
  } catch { /* The in-memory timer still works until the tab reloads. */ }
}

function usePlayIdentity() {
  const { publicKey, connected } = useWallet();
  const { network } = useDripzNetwork();
  const wallet = connected ? publicKey?.toBase58() || "" : "";
  return { network, wallet, key: wallet ? preferenceKey(network, wallet) : "" };
}

function reminderLabel(minutes: ReminderPreference) {
  if (minutes === 0) return "Off";
  if (minutes === 60) return "1 hour";
  if (minutes === 120) return "2 hours";
  return minutes + " minutes";
}

/**
 * Mount once in AppShell under SolanaWalletProvider, outside individual routes.
 * This is a browser-session reminder, NOT a wager restriction or time-out.
 */
export function ResponsiblePlaySessionMonitor() {
  const { key, network } = usePlayIdentity();
  const [notice, setNotice] = useState<{ key: string; minutes: ReminderPreference } | null>(null);

  useEffect(() => {
    setNotice(null);
    if (!key) return;
    let configured: ReminderPreference | undefined;
    let schedule: Schedule | null = null;
    const sync = () => {
      const preference = loadPreference(key, network);
      const minutes = preference.minutes;
      if (configured === minutes) return;
      const initial = configured === undefined;
      configured = minutes;
      schedule = minutes === 0 ? null
        : initial ? loadSchedule(key, minutes, Date.now()) : makeSchedule(minutes, Date.now());
      persistSchedule(key, schedule);
      setNotice(null);
    };
    const tick = () => {
      if (document.hidden || !schedule || !configured) return;
      const now = Date.now();
      // If the browser clock moved backward significantly, reset the advisory timer.
      if (schedule.nextAt > now + configured * MINUTE + MINUTE) {
        schedule = makeSchedule(configured, now);
        persistSchedule(key, schedule);
        return;
      }
      if (now < schedule.nextAt) return;
      setNotice({ key, minutes: configured });
      // Never queue a burst of missed reminders after the tab resumes.
      schedule = makeSchedule(configured, now);
      persistSchedule(key, schedule);
    };
    const changed = (event: Event) => {
      if ((event as CustomEvent<string>).detail !== key) return;
      sync();
      tick();
    };
    const stored = (event: StorageEvent) => {
      if (event.key !== key && event.key !== null) return;
      sync();
      tick();
    };
    const visible = () => { if (!document.hidden) { sync(); tick(); } };
    activeMonitorKey = key;
    window.dispatchEvent(new Event(MONITOR_EVENT));
    sync();
    tick();
    const interval = window.setInterval(tick, 1000);
    window.addEventListener(SETTINGS_EVENT, changed);
    window.addEventListener("storage", stored);
    document.addEventListener("visibilitychange", visible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener(SETTINGS_EVENT, changed);
      window.removeEventListener("storage", stored);
      document.removeEventListener("visibilitychange", visible);
      if (activeMonitorKey === key) {
        activeMonitorKey = null;
        window.dispatchEvent(new Event(MONITOR_EVENT));
      }
    };
  }, [key, network]);

  if (!notice || notice.key !== key || !key) return null;
  const label = notice.minutes + "-minute";
  return createPortal(
    <aside className="dripz-rp-reminder" role="status" aria-live="polite">
      <style>{REMINDER_CSS}</style>
      <div className="dripz-rp-reminder-icon" aria-hidden="true"><i className="bi bi-clock" /></div>
      <div className="dripz-rp-reminder-content">
        <strong>Session reminder</strong>
        <p>Your {label} reminder is due. It's a good time to pause and take a break.</p>
      </div>
      <button type="button" aria-label="Dismiss session reminder" onClick={() => setNotice(null)}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </button>
    </aside>, document.body,
  );
}

export default function ResponsiblePlayPanel() {
  const { key, network, wallet } = usePlayIdentity();
  const [preference, setPreference] = useState<Preference>({ available: false, minutes: 0 });
  const [monitorReady, setMonitorReady] = useState(false);
  const [message, setMessage] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setMessage("");
    setFailed(false);
    const refresh = () => {
      setPreference(key ? loadPreference(key, network) : { available: false, minutes: 0 });
      setMonitorReady(!!key && activeMonitorKey === key);
    };
    const stored = (event: StorageEvent) => { if (event.key === key || event.key === null) refresh(); };
    const changed = (event: Event) => { if ((event as CustomEvent<string>).detail === key) refresh(); };
    refresh();
    window.addEventListener(SETTINGS_EVENT, changed);
    window.addEventListener(MONITOR_EVENT, refresh);
    window.addEventListener("storage", stored);
    return () => {
      window.removeEventListener(SETTINGS_EVENT, changed);
      window.removeEventListener(MONITOR_EVENT, refresh);
      window.removeEventListener("storage", stored);
    };
  }, [key, network]);

  function changeReminder(minutes: ReminderPreference) {
    if (!key || !monitorReady || !preference.available || !storePreference(key, network, minutes)) {
      setFailed(true);
      setMessage("The reminder could not be saved on this browser.");
      return;
    }
    setPreference({ available: true, minutes });
    setFailed(false);
    setMessage(minutes === 0 ? "Session reminders turned off." : "Session reminder saved for this browser.");
  }

  return (
    <div className="dripz-rp-panel" data-dripz-weather-surface="responsible-play">
      <style>{PANEL_CSS}</style>
      <section className="dripz-rp-section" aria-labelledby="rp-reminder-title">
        <div className="dripz-rp-section-heading">
          <div><h3 id="rp-reminder-title"><i className="bi bi-clock" aria-hidden="true" /> Session reminders</h3></div>
          <span className={monitorReady && preference.available && preference.minutes ? "dripz-rp-state active" : "dripz-rp-state"}>{monitorReady && preference.available ? preference.minutes ? "Active" : "Off" : "Unavailable"}</span>
        </div>
        <div className="dripz-rp-field">
          <label htmlFor="rp-session-duration">Remind me every</label>
          <GlassDropdown id="rp-session-duration" label="Remind me every" disabled={!key || !monitorReady || !preference.available}
            value={String(preference.minutes)} onChange={value=>changeReminder(Number(value) as ReminderPreference)}
            options={choicesFor(network).map(minutes=>({value:String(minutes),label:reminderLabel(minutes)}))}/>
        </div>
        
        {!monitorReady && <p className="dripz-rp-unavailable">Site-wide reminder monitor is not active.</p>}
        {monitorReady && !preference.available && <p className="dripz-rp-unavailable">Browser storage is unavailable; reminders cannot be configured.</p>}
        {message && <p className={failed ? "dripz-rp-unavailable" : "dripz-rp-saved"} role="status">{message}</p>}
      </section>

      <ResponsiblePlayRestrictions key={key||"guest"} wallet={wallet} network={network}/>
    </div>
  );
}

const PANEL_CSS = `
.dripz-rp-panel{position:relative;display:grid;gap:12px;color:#f1eff9;width:100%;min-width:0;box-sizing:border-box}
.dripz-rp-panel *{box-sizing:border-box}
.dripz-rp-heading{display:flex;align-items:center;gap:13px;padding:6px 1px}
.dripz-rp-icon{width:45px;height:45px;flex:0 0 45px;border:1px solid #b4a1ef44;border-radius:14px;display:grid;place-items:center;color:#d2c1ff;background:linear-gradient(150deg,#bba5f225,#18182d);box-shadow:inset 0 1px 0 #ffffff18,0 5px 16px #0003;font-size:23px}
.dripz-rp-heading h2{margin:0;font-size:21px;line-height:1.2;letter-spacing:-.035em;font-weight:850}
.dripz-rp-heading p,.dripz-rp-section p{margin:5px 0 0;font-size:12px;line-height:1.45;color:#b6b2cd}
.dripz-rp-section{min-width:0;padding:15px;border:1px solid #a697dc24;border-radius:14px;background:radial-gradient(ellipse at 95% 0%,#7e66d212,transparent 70%),linear-gradient(145deg,#22233a,#111827);box-shadow:inset 0 1px 0 #ffffff0c}
.dripz-rp-section-heading{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:13px}
.dripz-rp-section-heading>div{min-width:0}
.dripz-rp-section h3{margin:0;color:#eeeafb;font-size:14px;font-weight:830;line-height:1.3;display:flex;align-items:center;gap:8px}
.dripz-rp-section h3 i{color:#bfa9fa;font-size:15px}
.dripz-rp-state{flex-shrink:0;white-space:nowrap;display:inline-flex;align-items:center;gap:5px;font-size:10px;line-height:1;font-weight:750;padding:6px 8px;border:1px solid #a7a3ba2c;color:#c5c0d5;background:#ffffff08;border-radius:999px}
.dripz-rp-state:before{content:"";width:6px;height:6px;flex:0 0 6px;border-radius:50%;background:currentColor}
.dripz-rp-state.active{color:#83e4b3;border-color:#69d6a03d;background:#4ed99b10}
.dripz-rp-state.pending{color:#f0c989;border-color:#d2ad6933;background:#e9b46d0b}
.dripz-rp-field{display:flex;align-items:center;justify-content:space-between;gap:12px}
.dripz-rp-field label,.dripz-rp-limit>span:first-child{font-size:12px;font-weight:750;color:#ded9ef}
.dripz-rp-panel input,.dripz-rp-panel select{font:inherit;font-size:12px;font-weight:700;min-width:0;color:#f5f2ff;background:#101525;border:1px solid #a69bd54d;border-radius:10px;padding:10px 11px;outline:none;color-scheme:dark}
.dripz-rp-panel select{width:min(200px,100%);cursor:pointer}
.dripz-rp-panel input:focus-visible,.dripz-rp-panel select:focus-visible{outline:2px solid #cab5ff;outline-offset:2px}
.dripz-rp-panel select:disabled,.dripz-rp-panel input:disabled{cursor:not-allowed;color:#a5a4b6;border-color:#a7a1bf25;background:#101521;opacity:1}
.dripz-rp-limit-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;border:0;margin:0;padding:0}
.dripz-rp-limit{min-width:0;display:grid;gap:7px}
.dripz-rp-input-unit{position:relative;display:block}
.dripz-rp-input-unit input{width:100%;padding-right:40px}
.dripz-rp-input-unit>span{position:absolute;right:11px;top:50%;transform:translateY(-50%);color:#9d9bae;font-size:11px;font-weight:800;pointer-events:none}
.dripz-rp-limit small,.dripz-rp-section p.dripz-rp-footnote{color:#a5a4bc;font-size:11px;line-height:1.4}
.dripz-rp-section p.dripz-rp-footnote{margin-top:10px}
.dripz-rp-pending{display:flex;align-items:flex-start;gap:10px;background:#a57b2910;border:1px solid #eac07534;border-radius:12px;padding:11px 12px;color:#efd3a1;font-size:12px;line-height:1.45}
.dripz-rp-pending i{font-size:15px;flex:none}
.dripz-rp-section .dripz-rp-saved{color:#86e7b7}
.dripz-rp-section .dripz-rp-unavailable{color:#efc68c}
.dripz-rp-exclusion{border-color:#df86852b}
.dripz-rp-exclusion h3 i{color:#edb4a9}
@media(max-width:420px){.dripz-rp-section{padding:12px}.dripz-rp-section-heading{gap:6px}.dripz-rp-field{align-items:stretch;flex-direction:column;gap:7px}.dripz-rp-panel select{width:100%}.dripz-rp-limit-grid{grid-template-columns:1fr}}
`;

const REMINDER_CSS = `
.dripz-rp-reminder{position:fixed;right:16px;top:calc(78px + env(safe-area-inset-top,0px));width:min(365px,calc(100vw - 32px));z-index:2147482000;display:flex;align-items:flex-start;gap:10px;box-sizing:border-box;padding:13px;border-radius:16px;border:1px solid #b6a0ef66;color:#f0ecfc;background:linear-gradient(145deg,#29243e,#111b2e);box-shadow:inset 0 1px 0 #ffffff16,0 14px 38px #0008;font:inherit}
.dripz-rp-reminder-icon{display:grid;place-items:center;flex:0 0 32px;width:32px;height:32px;border-radius:11px;color:#d9c8ff;background:#bca2fb19;border:1px solid #bca2fb39;font-size:17px}
.dripz-rp-reminder-content{flex:1;min-width:0}.dripz-rp-reminder-content strong{font-size:13px;font-weight:850}.dripz-rp-reminder-content p{font-size:12px;color:#ccc7df;line-height:1.45;margin:4px 0 0}
.dripz-rp-reminder button{flex:0 0 30px;width:30px;height:30px;border-radius:50%;border:1px solid #d6c7fa30;color:#e2d8f9;background:#ffffff08;cursor:pointer;display:grid;place-items:center;padding:0}
.dripz-rp-reminder button svg{width:14px;height:14px}.dripz-rp-reminder button:hover{background:#ffffff14}.dripz-rp-reminder button:focus-visible{outline:2px solid #cbb5ff;outline-offset:2px}
`;
