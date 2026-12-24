/** DRIPZ notifications — dependency-free, safe to import from any page. */
export type NotificationKind = 'success' | 'error';
export type NotificationOptions = { duration?: number };
export const NOTIFICATION_SETTINGS = {
  successMs: 3200,
  errorMs: 4800,
  exitMs: 260,
  bottomPx: 24,
  maxWidthPx: 560,
  maxQueue: 12,
};

type Notice = { kind: NotificationKind; message: string; duration: number };
let root: HTMLDivElement | undefined;
let active: Notice | undefined;
let queue: Notice[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let exitTimer: ReturnType<typeof setTimeout> | undefined;
let closing = false;

const CSS = `
#dripz-notification-root {
  position: fixed; z-index: 2147483000; pointer-events: none;
  margin: 0; padding: 0; border: 0; background: transparent; overflow: visible;
  top: auto; right: auto; height: auto;
  display: flex; justify-content: center; align-items: flex-end;
  box-sizing: border-box; padding-inline: 14px;
  font-family: inherit; color-scheme: dark;
}
#dripz-notification-root .dn-pill {
  --dn-rgb: 74, 222, 128; --dn-bg: 10, 27, 23;
  position: relative; isolation: isolate; overflow: hidden;
  box-sizing: border-box; display: flex; align-items: center; gap: 12px;
  width: 100%; max-width: var(--dn-max-width, 560px); min-height: 54px;
  padding: 10px 12px 10px 17px; border-radius: 999px;
  background: linear-gradient(180deg, rgba(var(--dn-rgb), .07), transparent 65%), rgb(var(--dn-bg));
  border: 1px solid rgba(var(--dn-rgb), .36);
  box-shadow: 0 10px 36px #0009, 0 0 24px rgba(var(--dn-rgb), .10), inset 0 1px 0 #ffffff12;
  pointer-events: auto; color: #f1f5f4;
  animation: dn-enter 300ms cubic-bezier(.2,.8,.25,1.15) both;
}
#dripz-notification-root .dn-pill[data-kind="error"] { --dn-rgb: 248, 113, 113; --dn-bg: 35, 15, 23; }
#dripz-notification-root .dn-shade {
  position: absolute; inset: 0; z-index: -1; pointer-events: none;
  background: linear-gradient(180deg, rgba(var(--dn-rgb), .18), rgba(var(--dn-rgb), .065));
  transform-origin: left center; animation: dn-drain var(--dn-life) linear forwards;
}
#dripz-notification-root .dn-shade::after { content: ''; position: absolute; right: 0; top: 0; bottom: 0; width: 1px; background: rgba(var(--dn-rgb), .24); }
#dripz-notification-root .dn-icon { width: 26px; height: 26px; flex: 0 0 26px; color: rgb(var(--dn-rgb)); filter: drop-shadow(0 0 6px rgba(var(--dn-rgb), .22)); }
#dripz-notification-root .dn-message { flex: 1; min-width: 0; font-size: 13px; line-height: 1.45; font-weight: 600; overflow-wrap: anywhere; white-space: pre-wrap; max-height: min(32vh, 160px); overflow: auto; }
#dripz-notification-root .dn-close { flex: 0 0 32px; width: 32px; height: 32px; display: grid; place-items: center; padding: 0; border: 0; border-radius: 50%; background: transparent; color: #ffffff99; cursor: pointer; }
#dripz-notification-root .dn-close:hover { background: #ffffff0d; color: white; }
#dripz-notification-root .dn-close:focus-visible { outline: 2px solid rgb(var(--dn-rgb)); outline-offset: -2px; }
#dripz-notification-root .dn-pill.dn-exit { animation: dn-exit var(--dn-exit) cubic-bezier(.4,0,.6,1) both; pointer-events: none; }
@keyframes dn-enter { from { opacity: 0; transform: translateY(18px) scale(.92); } to { opacity: 1; transform: translateY(0) scale(1); } }
@keyframes dn-drain { from { transform: scaleX(1); } to { transform: scaleX(0); } }
@keyframes dn-exit { 0% { opacity: 1; transform: scale(1); } 28% { opacity: 1; transform: scale(1.035); } 100% { opacity: 0; transform: translateY(9px) scale(.88); } }
@media(max-width: 480px) { #dripz-notification-root .dn-pill { gap: 9px; padding-left: 13px; } }
@media(prefers-reduced-motion: reduce) { #dripz-notification-root .dn-pill, #dripz-notification-root .dn-pill.dn-exit { animation: none; } #dripz-notification-root .dn-pill.dn-exit { opacity: 0; } #dripz-notification-root .dn-shade { animation: none; } }
`;

function positionRoot() {
  if (!root) return;
  const v = window.visualViewport;
  root.style.left = `${v?.offsetLeft ?? 0}px`;
  root.style.width = `${v?.width ?? window.innerWidth}px`;
  root.style.bottom = `calc(${Math.max(0, window.innerHeight - (v ? v.offsetTop + v.height : window.innerHeight)) + NOTIFICATION_SETTINGS.bottomPx}px + env(safe-area-inset-bottom, 0px))`;
  root.style.setProperty('--dn-max-width', `${NOTIFICATION_SETTINGS.maxWidthPx}px`);
}
function ensureRoot() {
  if (!document.getElementById('dripz-notification-css')) {
    const style = document.createElement('style');
    style.id = 'dripz-notification-css'; style.textContent = CSS;
    document.head.append(style);
  }
  if (!root?.isConnected) {
    root = document.createElement('div'); root.id = 'dripz-notification-root';
    document.body.append(root);
    window.addEventListener('resize', positionRoot);
    window.visualViewport?.addEventListener('resize', positionRoot);
    window.visualViewport?.addEventListener('scroll', positionRoot);
  }
  positionRoot();
  return root;
}
function icon(kind: NotificationKind | 'close') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('width', kind === 'close' ? '16' : '26'); svg.setAttribute('height', kind === 'close' ? '16' : '26');
  if (kind !== 'close') {
    svg.setAttribute('class', 'dn-icon');
    const circle = document.createElementNS(svg.namespaceURI, 'circle');
    circle.setAttribute('cx', '12'); circle.setAttribute('cy', '12'); circle.setAttribute('r', '9'); svg.append(circle);
  }
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', kind === 'success' ? 'm8 12 2.6 2.6L16 9' : kind === 'error' ? 'M12 7.5v5M12 16.5h.01' : 'm6 6 12 12M18 6 6 18');
  svg.append(path); return svg;
}
function next() {
  if (active || !queue.length) return;
  const host = ensureRoot();
  // Native modal dialogs are above ordinary z-index layers. Put the toast in
  // the active modal and promote it to the top layer where supported.
  let modal: HTMLDialogElement | null = null;
  try { modal = document.querySelector<HTMLDialogElement>('dialog:modal'); } catch { /* older browser */ }
  if (typeof host.showPopover === 'function') {
    if (host.matches(':popover-open')) host.hidePopover();
    (modal ?? document.body).append(host);
    host.setAttribute('popover', 'manual');
    try { host.showPopover(); } catch { host.removeAttribute('popover'); document.body.append(host); }
  } else {
    document.body.append(host);
  }
  positionRoot();
  const notice = queue.shift()!; active = notice; closing = false;
  const pill = document.createElement('div'); pill.className = 'dn-pill'; pill.dataset.kind = notice.kind;
  pill.style.setProperty('--dn-life', `${notice.duration}ms`);
  pill.style.setProperty('--dn-exit', `${NOTIFICATION_SETTINGS.exitMs}ms`);
  const shade = document.createElement('div'); shade.className = 'dn-shade'; shade.setAttribute('aria-hidden', 'true');
  const message = document.createElement('div'); message.className = 'dn-message';
  message.setAttribute('role', notice.kind === 'error' ? 'alert' : 'status'); message.setAttribute('aria-atomic', 'true');
  const close = document.createElement('button'); close.className = 'dn-close'; close.type = 'button';
  close.setAttribute('aria-label', 'Dismiss notification'); close.append(icon('close'));
  close.addEventListener('click', dismissNotification);
  pill.append(shade, icon(notice.kind), message, close); host.replaceChildren(pill);
  message.textContent = notice.message;
  timer = setTimeout(dismissNotification, notice.duration);
}
export function dismissNotification(): void {
  if (!active || closing) return;
  closing = true; clearTimeout(timer);
  const pill = root?.firstElementChild;
  pill?.classList.add('dn-exit');
  exitTimer = setTimeout(() => {
    root?.replaceChildren();
    if (root && typeof root.hidePopover === 'function' && root.matches(':popover-open')) root.hidePopover();
    if (root) { root.removeAttribute('popover'); document.body.append(root); }
    active = undefined; closing = false; next();
  }, NOTIFICATION_SETTINGS.exitMs);
}
function enqueue(kind: NotificationKind, input: string, options?: NotificationOptions) {
  if (typeof document === 'undefined' || !document.body) return;
  const message = String(input ?? '').trim(); if (!message) return;
  if ((!closing && active?.kind === kind && active.message === message) || queue.some(n => n.kind === kind && n.message === message)) return;
  const fallback = kind === 'success' ? NOTIFICATION_SETTINGS.successMs : NOTIFICATION_SETTINGS.errorMs;
  const requested = options?.duration ?? fallback;
  const duration = Number.isFinite(requested) ? Math.max(1000, Math.min(30000, requested)) : fallback;
  if (queue.length >= NOTIFICATION_SETTINGS.maxQueue) queue.shift();
  queue.push({kind, message, duration}); next();
}
export function success(message: string, options?: NotificationOptions): void { enqueue('success', message, options); }
export function error(message: string, options?: NotificationOptions): void { enqueue('error', message, options); }
export const notify = { success, error, dismiss: dismissNotification };
/** Optional teardown for app shutdown or hot reload. */
export function clearNotifications(): void {
  clearTimeout(timer); clearTimeout(exitTimer); queue = []; active = undefined; closing = false;
  root?.remove(); root = undefined;
  if (typeof window !== 'undefined') {
    window.removeEventListener('resize', positionRoot);
    window.visualViewport?.removeEventListener('resize', positionRoot);
    window.visualViewport?.removeEventListener('scroll', positionRoot);
  }
}
