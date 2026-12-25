import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { GUIDE_SLIDES as ALL_GUIDE_SLIDES, guideStorageKey, legacyGuideStorageKey, isTerminal, shouldAutoShow, type GuideCard, type ProfileStage } from "@/lib/gettingStartedModel";
import { readGuideRecord, reconcileGuide } from "@/lib/gettingStarted";
import "./GettingStartedGuide.css";
import "./GettingStartedWelcome.css";
import { tokenEnabled } from "@/solana/deployment";
const GUIDE_SLIDES=tokenEnabled?ALL_GUIDE_SLIDES:ALL_GUIDE_SLIDES.filter(slide=>slide.id!=="token");

// Reuse the artwork already bundled in DRIPZ. Optional guide-* images take priority.
// A missing optional asset never breaks the production build.
const artwork = import.meta.glob(
  [
    "/src/assets/guide-*.{png,jpg,jpeg,webp,avif,svg}",
    "/src/assets/intro.png",
    "/src/assets/{jackpot,jackpotgame,jackpotbanner,coinflip,coinflipgame,coinflipbanner,battle,dripzheads,solana,dripz,dailycase,case4,case3,wheel,dripztoken,weeklylb,weeklyleb,leaderboard,profile,online,transactions,phantom,solflare,verify,responsibleplay}.{png,jpg,jpeg,webp,avif,svg}",
  ],
  { eager: true, query: "?url", import: "default" }
) as Record<string, string>;
// Optional transparent texture; missing art is safe at build time.
const introOverlay = artwork["/src/assets/intro.png"];
const GUIDE_SLIDE_MS = 6000;
const GUIDE_OUTRO_MS = 4000;
const normalName = (name: string) => name.toLowerCase().replace(/\.[^.]+$/, "").replace(/[^a-z0-9]/g, "");
const imageMap = new Map(Object.entries(artwork).map(([path, url]) => [normalName(path.split("/").pop() || ""), url]));
function GuideArt({ card }: { card: GuideCard }) {
  const sources = card.art.map(name => imageMap.get(normalName(name))).filter((url): url is string => Boolean(url));
  const [index, setIndex] = useState(0);
  const src = sources[index];
  return (
    <div className="dripz-guide-art" data-guide-card={card.id} aria-hidden="true" style={{ "--guide-card-color": card.color } as CSSProperties}>
      <span className="dripz-guide-art-light" />
      {src ? <img key={src} src={src} alt="" draggable={false} decoding="async" onError={() => setIndex(i => i + 1)} /> :
        <span className="dripz-guide-art-fallback">{card.fallback}</span>}
    </div>
  );
}

type Props = {
  wallet: string;
  network: string;
  username: string;
  stage: ProfileStage;
  suspended: boolean;
};

/**
 * Register each verified wallet; only display after a successful, complete profile read.
 * The parent keys this component by network + wallet. No gambling or wallet
 * action is initiated by this guide.
 */
export default function GettingStartedGuide({ wallet, network, username, stage, suspended }: Props) {
  // The production guide always tracks views through the verified database.
  const previewMode = false;
  const [previewClosed, setPreviewClosed] = useState(false);
  const [automatic, setAutomatic] = useState(false);
  const [step, setStep] = useState(0);
  const [outro, setOutro] = useState(false);
  const [timingPaused, setTimingPaused] = useState(false);
  const pauseRequested = useRef(false);
  const timerControl = useRef<(() => void) | null>(null);
  const viewedHere = useRef(false);
  const dismissed = useRef(false);
  const [syncRevision, setSyncRevision] = useState(0);
  const panel = useRef<HTMLDivElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const focusBefore = useRef<HTMLElement | null>(null);
  const uid = useId();
  const headingId = uid + "-heading";

  useEffect(() => {
    if (previewMode) return;
    let active = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    // Register all verified players, including existing profiles. A database
    // acknowledgement is required before offering an unseen guide.
    async function sync() {
      const record = await reconcileGuide(network,wallet,"register");
      if (!active) return;
      if (!record) {
        if (!viewedHere.current) setAutomatic(false);
        retry = setTimeout(sync,15000);
        return;
      }
      if (!viewedHere.current && !dismissed.current) {
        setAutomatic(shouldAutoShow(stage,record));
      }
    }
    void sync();
    return () => { active=false; if (retry!==undefined) clearTimeout(retry); };
  }, [network,wallet,stage,syncRevision,previewMode]);

  useEffect(() => {
    if (previewMode) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key!==guideStorageKey(network,wallet) && event.key!==legacyGuideStorageKey(network,wallet)) return;
      const record=readGuideRecord(network,wallet);
      if (record.viewed && (!viewedHere.current || isTerminal(record.status))) {
        dismissed.current=true;
        setAutomatic(false);
      }
    };
    window.addEventListener("storage",onStorage);
    return () => window.removeEventListener("storage",onStorage);
  }, [network,wallet,previewMode]);

  const visible = stage === "ready" && !suspended &&
    (previewMode ? !previewClosed : automatic && !dismissed.current);
  const card = GUIDE_SLIDES[step];
  const finalStep = step === GUIDE_SLIDES.length - 1;
  const phaseDuration = outro ? GUIDE_OUTRO_MS : GUIDE_SLIDE_MS;

  // An eligibility check alone is not a view. Wait until the portal is attached
  // and the document is visible for a paint opportunity before recording it.
  // Mark only once per mount; keep the current guide open so the user can finish.
  useEffect(() => {
    if (previewMode || !visible || viewedHere.current) return;
    let frame1=0, frame2=0;
    const cancel = () => { cancelAnimationFrame(frame1); cancelAnimationFrame(frame2); };
    const schedule = () => {
      cancel();
      if (document.visibilityState!=="visible") return;
      frame1=requestAnimationFrame(()=>{
        frame2=requestAnimationFrame(()=>{
          if (!panel.current?.isConnected || document.visibilityState!=="visible" || dismissed.current || viewedHere.current) return;
          if (readGuideRecord(network,wallet).viewed) {
            // Another tab has recorded it in the meantime.
            dismissed.current=true;
            setAutomatic(false);
            return;
          }
          viewedHere.current=true;
          // Persist immediately; retry a failed write while mounted or on next sign-in.
          void reconcileGuide(network,wallet,"viewed").then(record=>{ if (!record) setSyncRevision(n=>n+1); });
        });
      });
    };
    document.addEventListener("visibilitychange",schedule);
    schedule();
    return () => { cancel(); document.removeEventListener("visibilitychange",schedule); };
  }, [visible,network,wallet,previewMode]);

  const dismiss = useCallback((status: "completed" | "skipped") => {
    if (dismissed.current) return;
    dismissed.current = true;
    pauseRequested.current = false;
    if (previewMode) {
      setPreviewClosed(true);
    } else {
      void reconcileGuide(network,wallet,status).then(record=>{ if (!record) setSyncRevision(n=>n+1); });
      setAutomatic(false);
    }
    setStep(0);
    setOutro(false);
  }, [network, wallet, previewMode]);

  // Time only while the guide is visible and the document is in the foreground.
  // Space pauses/resumes the guide without adding navigation buttons.
  useEffect(() => {
    if (!visible) return;
    let active = true;
    let remaining = phaseDuration;
    let started: number | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      if (started !== null) remaining = Math.max(0, remaining - (performance.now() - started));
      started = null;
    };
    const sync = () => {
      if (!active) return;
      const paused = document.visibilityState !== "visible" || pauseRequested.current;
      setTimingPaused(paused);
      if (paused) { stop(); return; }
      if (timer !== undefined) return;
      started = performance.now();
      timer = setTimeout(() => {
        timer = undefined;
        started = null;
        if (!active || dismissed.current) return;
        if (document.visibilityState !== "visible" || pauseRequested.current) {
          remaining = 0;
          sync();
          return;
        }
        if (outro) dismiss("completed");
        else if (finalStep) setOutro(true);
        else setStep(current => current + 1);
      }, remaining);
    };
    timerControl.current = sync;
    document.addEventListener("visibilitychange", sync);
    sync();
    return () => {
      active = false;
      stop();
      timerControl.current = null;
      document.removeEventListener("visibilitychange", sync);
    };
  }, [visible, step, outro, finalStep, phaseDuration, dismiss]);

  useLayoutEffect(() => {
    if (!visible) return;
    focusBefore.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const previousOverflow = document.body.style.overflow;
    const previousOverscroll = document.body.style.overscrollBehavior;
    document.body.style.overflow = "hidden";
    document.body.style.overscrollBehavior = "none";
    panel.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      document.body.style.overscrollBehavior = previousOverscroll;
      if (focusBefore.current?.isConnected) focusBefore.current.focus({ preventScroll: true });
    };
  }, [visible]);

  useLayoutEffect(() => {
    if (visible && scroll.current) scroll.current.scrollTop = 0;
  }, [visible, step]);

  useEffect(() => {
    if (!visible) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopImmediatePropagation(); dismiss("skipped"); }
      if (e.code === "Space" || e.key === " ") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat) {
          pauseRequested.current = !pauseRequested.current;
          timerControl.current?.();
        }
        return;
      }
      if (e.key !== "Tab") return;
      const controls = Array.from(panel.current?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex="0"]') || []);
      if (!controls.length) { e.preventDefault(); panel.current?.focus(); return; }
      const first = controls[0]; const last = controls[controls.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current || !panel.current?.contains(document.activeElement))) {
        e.preventDefault(); last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !panel.current?.contains(document.activeElement))) {
        e.preventDefault(); first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, [visible, dismiss]);

  if (!visible || typeof document === "undefined") return null;
  return createPortal(
    <div className={outro ? "dripz-guide-overlay dripz-guide-outro" : "dripz-guide-overlay"} data-guide-paused={timingPaused}
      style={{ "--guide-phase-duration": phaseDuration + "ms" } as CSSProperties}
      onClick={event => { if (event.currentTarget === event.target) dismiss("skipped"); }}>
      <div className="dripz-guide-dialog" ref={panel} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={headingId} style={{ "--guide-card-color": outro ? "#ab91ff" : card.color } as CSSProperties}>
        {introOverlay && (
          <img className="dripz-guide-intro-overlay" src={introOverlay} alt="" aria-hidden="true" draggable={false} decoding="async" onError={event => { event.currentTarget.hidden = true; }} />
        )}
        {outro ? (
          <section className="dripz-guide-finale" aria-live="polite">
            <div className="dripz-guide-finale-halo" aria-hidden="true" />
            <div className="dripz-guide-finale-logo" aria-hidden="true">
              {imageMap.get("dripz") ? <img src={imageMap.get("dripz")} alt="" draggable={false} /> : <span>◆</span>}
            </div>
            <h2 id={headingId}>Welcome to DRIPZ</h2>
            <p>Have fun and play responsibly.</p>
            <div className="dripz-guide-finale-flare" aria-hidden="true" />
          </section>
        ) : (
          <>
        <header className="dripz-guide-header">
          <div className="dripz-guide-header-text">
            <h2 id={headingId}>{username ? "Welcome, " + username : "Welcome to DRIPZ"}</h2>
          </div>
          <div className="dripz-guide-header-actions">
            <span className="dripz-guide-count" aria-live="polite">{String(step + 1).padStart(2, "0")} <span>/</span> {GUIDE_SLIDES.length}</span>
          </div>
        </header>
        <div className="dripz-guide-progress" aria-hidden="true">
          {GUIDE_SLIDES.map((slide, i) => <span key={slide.id} className={i < step ? "done" : i === step ? "current" : ""} />)}
        </div>
        <div ref={scroll} className="dripz-guide-scroll">
          <section className="dripz-guide-slide" key={card.id} aria-label={card.title}>
            <GuideArt key={card.id} card={card} />
            <div className="dripz-guide-copy" aria-live="polite">
              <h3>{card.title}</h3>
              <p>{card.description}</p>
              {card.note && <p className="dripz-guide-note">{card.note}</p>}
            </div>
          </section>
        </div>
          </>
        )}
      </div>
    </div>,
    document.body
  );
}
