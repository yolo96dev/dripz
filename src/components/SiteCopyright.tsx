import { useId, useLayoutEffect, useRef, useState } from "react";
import SiteBackground from "@/assets/bg.png";
import { policies, policyLinks, type PolicyKey } from "./sitePolicies";

const siteBackgroundUrl = SiteBackground;

type SiteCopyrightProps = {
  owner?: string;
  firstPublicationYear?: string | number;
  operator?: string;
  contact?: string;
};

export default function SiteCopyright({
  owner = import.meta.env.VITE_DRIPZ_COPYRIGHT_OWNER || "DRIPZ",
  firstPublicationYear = import.meta.env.VITE_DRIPZ_COPYRIGHT_YEAR || "2026",
  operator = import.meta.env.VITE_DRIPZ_LEGAL_OPERATOR || "",
  contact = import.meta.env.VITE_DRIPZ_LEGAL_CONTACT || "",
}: SiteCopyrightProps) {
  const [active, setActive] = useState<PolicyKey | null>(null);
  const modalRef = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const headingId = useId();
  const policy = active ? policies[active] : policies.terms;

  function openPolicy(key: PolicyKey, opener: HTMLElement) {
    openerRef.current = opener;
    setActive(key);
  }

  useLayoutEffect(() => {
    const dialog = modalRef.current;
    if (active && dialog && !dialog.open) dialog.showModal();
    if (active && scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [active]);

  return (
    <footer className="dripz-site-copyright" aria-label="Site information">
      <style>{`
        /* Route pages and the footer share a single continuous background.
           These selectors only match the scroll parent of this footer. */
        div:has(> .dripz-site-copyright):has(> :is(.dailyCasePage,.jpOuter,.weeklyLbPage)) {
          background-color: #090b16;
          background-image: url(${JSON.stringify(siteBackgroundUrl)});
          background-size: cover;
          background-position: center top;
          background-repeat: no-repeat;
          background-attachment: fixed;
        }
        div:has(> .dripz-site-copyright):has(> .dailyCasePage) {
          background-image: linear-gradient(180deg,rgba(7,9,20,.36),rgba(7,9,20,.68)),url(${JSON.stringify(siteBackgroundUrl)});
        }
        div:has(> .dripz-site-copyright) > :is(.dailyCasePage,.jpOuter,.weeklyLbPage) {
          background: transparent !important;
        }
        div:has(> .dripz-site-copyright) > .jpOuter::before,
        div:has(> .dripz-site-copyright) > .jpOuter::after {
          content: none !important;
        }
        .dripz-site-copyright {
          position: relative; z-index: 1; isolation: isolate; box-sizing: border-box; width: 100%; min-width: 0;
          flex: 0 0 auto; padding: 16px 16px 24px; color: #d0cddd;
          text-align: center;
          background: transparent !important;
          box-shadow: none; border: 0;
          text-shadow: 0 1px 4px #000b;
          font-family: system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;
          font-size: 12px; line-height: 1.5; letter-spacing: .02em;
          overflow-wrap: anywhere;
        }
        .dripz-site-copyright::before {
          content: ""; position: absolute; inset: 0 12% auto; height: 1px;
          background: linear-gradient(90deg,transparent,rgba(228,220,255,.22),transparent);
          pointer-events: none;
        }
        .dripz-copyright-links { display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 6px 14px; margin-bottom: 6px; }
        .dripz-copyright-link {
          appearance: none; border: 1px solid transparent; border-radius: 8px; background: transparent;
          padding: 6px 10px; cursor: pointer; color: #f0edf9; font: 650 13px/1.4 system-ui,sans-serif;
          transition: color .18s,background .18s,border-color .18s;
        }
        .dripz-copyright-link:hover {
          color: #fff; background: linear-gradient(160deg,#ffffff14,#ffffff05);
          border-color: #ffffff19;
        }
        .dripz-copyright-link:focus-visible,.dripz-policy-close:focus-visible { outline: 2px solid #c4a8ff; outline-offset: 2px; }
        .dripz-site-copyright-owner { color: #e4e0ef; font-weight: 700; }
        /* Policy dialogs use the same slate/indigo glass palette as chat. */
        .dripz-policy-dialog {
          box-sizing: border-box; position: fixed; inset: 0; margin: auto;
          width: min(660px, calc(100% - 36px)); max-width: none;
          max-height: min(790px, calc(100vh - 56px)); max-height: min(790px, calc(100dvh - 56px));
          padding: 0; overflow: hidden; color: #e5e7eb; text-align: left;
          background:
            radial-gradient(900px 500px at 20% 0%, rgba(124,58,237,.16), transparent 55%),
            radial-gradient(700px 400px at 90% 20%, rgba(37,99,235,.14), transparent 55%),
            #080d19;
          border: 1px solid rgba(148,163,184,.24); border-radius: 22px;
          box-shadow: 0 30px 90px rgba(0,0,0,.72), inset 0 1px 0 rgba(255,255,255,.055);
          font: 15px/1.7 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
          letter-spacing: normal; text-shadow: none;
          color-scheme: dark;
        }
        .dripz-policy-dialog[open] {
          display: flex; flex-direction: column;
          animation: dripz-policy-in .22s cubic-bezier(.2,.75,.25,1) both;
        }
        .dripz-policy-dialog::backdrop {
          background: rgba(2,6,14,.71); -webkit-backdrop-filter: blur(9px); backdrop-filter: blur(9px);
        }
        .dripz-policy-dialog-header {
          position: relative; display: flex; align-items: center; justify-content: space-between;
          gap: 16px; flex: 0 0 auto; min-width: 0;
          padding: 21px 24px 20px;
          border-bottom: 1px solid rgba(148,163,184,.14);
          background: linear-gradient(180deg, rgba(255,255,255,.045), rgba(255,255,255,0));
        }
        .dripz-policy-dialog-header::before {
          position: absolute; content: ""; top: 0; left: 7%; right: 7%; height: 1px;
          background: linear-gradient(90deg, transparent, rgba(201,188,250,.45), rgba(166,190,243,.35), transparent);
          pointer-events: none;
        }
        .dripz-policy-dialog-header > div { min-width: 0; }
        .dripz-policy-dialog-header h2 {
          color: #f3f1fa; margin: 0; font-size: 25px; line-height: 1.22;
          font-weight: 800; letter-spacing: -.65px;
          filter: drop-shadow(0 2px 5px rgba(171,158,242,.13));
        }
        @supports ((-webkit-background-clip: text) or (background-clip: text)) {
          .dripz-policy-dialog-header h2 {
            background: linear-gradient(175deg,#ffffff 8%,#f1f0ff 49%,#b7c1f2 100%);
            -webkit-background-clip: text; background-clip: text;
            color: transparent; -webkit-text-fill-color: transparent;
          }
        }
        /* Match ChatSideBar styles.closeButton: 34px square, 12px corners and ✕. */
        .dripz-policy-close {
          appearance: none; box-sizing: border-box;
          display: grid; place-items: center; width: 34px; height: 34px; flex: 0 0 34px;
          margin: 0; padding: 0; color: #cbd5e1; cursor: pointer;
          font: 400 16px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
          border: 1px solid rgba(148,163,184,.18); border-radius: 12px;
          background: rgba(255,255,255,.04);
          transition: background .18s ease, border-color .18s ease, color .18s ease;
        }
        .dripz-policy-close:hover {
          color: #fff; background: rgba(255,255,255,.09); border-color: rgba(148,163,184,.33);
        }
        .dripz-policy-close:active { background: rgba(255,255,255,.13); }
        .dripz-policy-body {
          flex: 1 1 auto; min-height: 0; overflow: auto; overscroll-behavior: contain;
          -webkit-overflow-scrolling: touch;
          padding: 18px 24px 24px; display: grid; gap: 10px;
          align-content: start;
          scrollbar-width: thin; scrollbar-color: #48546b transparent; scrollbar-gutter: stable;
        }
        .dripz-policy-body:focus-visible { outline: 2px solid #b8a9ed; outline-offset: -3px; border-radius: 5px; }
        .dripz-policy-body::-webkit-scrollbar { width: 6px; }
        .dripz-policy-body::-webkit-scrollbar-track { background: transparent; }
        .dripz-policy-body::-webkit-scrollbar-thumb { background: #48546b; border-radius: 8px; }
        .dripz-policy-section {
          min-width: 0; padding: 16px 17px 17px;
          background: linear-gradient(160deg,rgba(255,255,255,.045),rgba(255,255,255,.018));
          border: 1px solid rgba(148,163,184,.12); border-radius: 13px;
          box-shadow: inset 0 1px 0 rgba(255,255,255,.025);
        }
        .dripz-policy-section h3 {
          display: flex; align-items: flex-start; gap: 10px;
          color: #f1f3fc; margin: 0 0 9px;
          font-size: 15.5px; line-height: 1.45; font-weight: 730; letter-spacing: -.14px;
        }
        .dripz-policy-section h3::before {
          content: ""; display: block; flex: 0 0 3px; width: 3px; height: 15px;
          margin-top: 4px; border-radius: 4px;
          background: linear-gradient(180deg,#bdadf1,#768cd7);
          box-shadow: 0 0 8px rgba(171,158,242,.18);
        }
        .dripz-policy-section p,
        .dripz-policy-section li {
          color: #cbd5e1; font-size: 14px; font-weight: 400; line-height: 1.75;
          overflow-wrap: anywhere;
        }
        .dripz-policy-section p { margin: 0 0 10px; }
        .dripz-policy-section p:last-child { margin-bottom: 0; }
        .dripz-policy-section ul { list-style: disc; margin: 4px 0 0; padding-left: 20px; }
        .dripz-policy-section li { padding-left: 3px; margin: 0 0 7px; }
        .dripz-policy-section li:last-child { margin-bottom: 0; }
        .dripz-policy-section li::marker { color: #a9a0df; }
        @keyframes dripz-policy-in {
          from { opacity: 0; transform: translateY(9px) scale(.985); }
          to { opacity: 1; transform: none; }
        }
        @media (max-width: 991px) {
          div:has(> .dripz-site-copyright):has(> :is(.dailyCasePage,.jpOuter,.weeklyLbPage)) { background-attachment: scroll; }
          .dripz-site-copyright { padding-bottom: calc(112px + env(safe-area-inset-bottom, 0px)); }
        }
        @media (max-width: 600px) {
          .dripz-policy-dialog { width: calc(100% - 24px); border-radius: 18px; max-height: calc(100vh - 32px); max-height: calc(100dvh - 32px); }
          .dripz-policy-dialog-header { padding: 16px 16px 15px; gap: 12px; }
          .dripz-policy-dialog-header h2 { font-size: 22px; }
          .dripz-policy-body { padding: 12px 12px 16px; gap: 9px; }
          .dripz-policy-section { padding: 13px 14px 14px; border-radius: 11px; }
          .dripz-policy-section h3 { font-size: 15px; }
          .dripz-policy-section p,.dripz-policy-section li { font-size: 14px; line-height: 1.72; }
        }
        @media (prefers-reduced-motion: reduce) {
          .dripz-policy-dialog[open] { animation: none; }
          .dripz-copyright-link,.dripz-policy-close { transition: none; }
        }
      `}</style>
      <div className="dripz-copyright-links" role="navigation" aria-label="Policies">
        {policyLinks.map(({ key, label }) => (
          <button type="button" className="dripz-copyright-link" key={key}
            aria-haspopup="dialog" onClick={(e) => openPolicy(key, e.currentTarget)}>
            {label}
          </button>
        ))}
      </div>
      <span>© {firstPublicationYear} <span className="dripz-site-copyright-owner">{owner}</span>. All rights reserved.</span>
      <dialog ref={modalRef} className="dripz-policy-dialog" aria-labelledby={headingId}
        aria-modal="true"
        onClose={() => { setActive(null); openerRef.current?.focus(); openerRef.current = null; }}
        onClick={(e) => {
          // Only clicks outside the actual dialog rectangle dismiss it.
          if (e.target !== e.currentTarget) return;
          const r = e.currentTarget.getBoundingClientRect();
          if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) {
            e.currentTarget.close();
          }
        }}>
        <header className="dripz-policy-dialog-header">
          <div>
            <h2 id={headingId}>{policy.title}</h2>
          </div>
          <button type="button" className="dripz-policy-close" aria-label="Close" onClick={() => modalRef.current?.close()}>
            <span aria-hidden="true">✕</span>
          </button>
        </header>
        <div ref={scrollRef} className="dripz-policy-body" key={active ?? "closed"} tabIndex={0} aria-label={policy.title + " content"}>
          {policy.sections.map((section) => (
            <section className="dripz-policy-section" key={section.title}>
              <h3>{section.title}</h3>
              {section.paragraphs?.map((p) => <p key={p}>{p}</p>)}
              {section.bullets && <ul>{section.bullets.map((b) => <li key={b}>{b}</li>)}</ul>}
            </section>
          ))}
          {(operator || contact) && (
            <section className="dripz-policy-section">
              <h3>Contact</h3>
              {operator && <p>{operator}</p>}
              {contact && <p>{contact}</p>}
            </section>
          )}
        </div>
      </dialog>
    </footer>
  );
}
