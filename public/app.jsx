/* global React, ReactDOM */
const { useState, useEffect, useRef, useCallback, useMemo } = React;
const CONTENT = window.PORTFOLIO_CONTENT || {};
const { EXPERIENCE, EXPERTISE, PROJECTS, SOCIALS } = window.PORTFOLIO_DATA;
const { useTime, useReveal, useActiveSection } = window.PORTFOLIO_HOOKS;

/* Live content context — App subscribes to Firestore content/published via
   window.subscribeContent() and provides the latest snapshot here, so the
   visible content sections (hero, about, expertise, work, projects, cards,
   contact) update in place when you publish from the admin — no refresh.
   Defaults to the synchronous CONTENT for instant first paint and for any
   component rendered outside the provider. */
const ContentCtx = React.createContext(CONTENT);
const useSiteContent = () => React.useContext(ContentCtx) || CONTENT;

/* tiny rich-text helper — admin text fields use <b>/<em>/<br/>; rendering via
   dangerouslySetInnerHTML is fine because the source is the portfolio owner. */
const rt = (html) => ({ __html: String(html == null ? '' : html) });

/* Bot markdown renderer — shared module (md.jsx): lists, bold, italic, code.
   Capture impl before a local wrapper; global `function mdInline` overwrites window.mdInline. */
const _mdInlineImpl = window.mdInline;
// The arrow of a button or link. Drawn, because the character is tiny in the mono font.
function BtnArrow() {
  return (
    <svg className="btn__arrow" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2.5 9.5l7-7M4 2.5h5.5V8" />
    </svg>
  );
}

function renderMd(text) {
  const fn = _mdInlineImpl;
  return (typeof fn === 'function' ? fn : (t) => [String(t == null ? '' : t)])(text);
}

/* =====================================================
   ANALYTICS — fire-and-forget POST to the /track function,
   which writes Firestore counters + per-day buckets + a
   recent-events feed (with geo/source enrichment). The
   admin dashboard reads those back in real time.
   ===================================================== */
function logEvent(type, meta) {
  try {
    const base = window.FUNCTIONS_BASE;
    if (!base) return;
    fetch(base + '/track', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type, meta, guest: guest.now ? guest.now.id : undefined, referrer: (typeof document !== 'undefined' && document.referrer) || '' }),
      keepalive: true, // survive page navigation (e.g. CV download / external link)
    }).then((res) => (type === 'view' && res.status === 200 ? res.json() : null))
      .then((d) => { if (d && d.guest) guest.keep(d.guest); })
      .catch(() => { });
  } catch (e) { /* never let analytics break the UX */ }
}

/* The number of this visitor. The server gives it out on the first page view, and the browser
   keeps it with a random ID; a visitor who deletes both gets the next number. */
const GUEST_KEY = 'amritos.guest';
const guest = {
  now: null,
  listeners: new Set(),
  keep({ id, number }) {
    if (typeof id !== 'string' || !Number.isInteger(number)) return;
    guest.now = { id, number };
    try { localStorage.setItem(GUEST_KEY, JSON.stringify(guest.now)); } catch (e) { /* the number lasts for this page */ }
    guest.listeners.forEach((fn) => fn());
  },
  listen(fn) { guest.listeners.add(fn); return () => guest.listeners.delete(fn); },
};
try {
  const kept = JSON.parse(localStorage.getItem(GUEST_KEY));
  if (kept && typeof kept.id === 'string' && Number.isInteger(kept.number)) guest.now = kept;
} catch (e) { /* no number yet */ }
function useGuestName() {
  const now = React.useSyncExternalStore(guest.listen, () => guest.now);
  return 'guest' + (now ? now.number : '');
}

/* Cross-origin `download` on <a> is ignored (Firebase Storage). Fetch the PDF
   bytes (bucket CORS must allow GET — see storage.cors.json) and blob-save so
   the file lands in Downloads instead of navigating to the Storage URL. */
async function downloadCv(url, filename) {
  const name = filename || 'Amrit-Dash-CV.pdf';
  const saveBlob = (blob) => {
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = name;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
  };
  const fetchUrl = /^https?:\/\//i.test(url) ? url : new URL(url, location.href).href;
  try {
    const res = await fetch(fetchUrl, { mode: 'cors' });
    if (!res.ok) throw new Error('fetch failed');
    saveBlob(await res.blob());
    return { ok: true };
  } catch (e) {
    console.warn('[downloadCv]', e);
    return { ok: false };
  }
}

/* =====================================================
   ICONS — consistent inline SVGs for expertise + UI
   ===================================================== */

function Icon({ name, size = 18 }) {
  const s = { width: size, height: size, display: 'block' };
  // Custom uploaded SVG icons (admin → Expertise → Add Icon), stored in
  // content.icons and published. Resolved here so the live site shows them.
  if (typeof name === 'string' && name.indexOf('custom_') === 0) {
    const lib = (typeof window !== 'undefined' && window.__SKILL_ICONS) || (CONTENT && CONTENT.icons) || [];
    const hit = Array.isArray(lib) ? lib.find((ic) => ic && ic.id === name) : null;
    if (hit && hit.svg) return (<span className="skillicon" style={s} dangerouslySetInnerHTML={{ __html: hit.svg }} />);
    return <span style={s} />;
  }
  const common = {
    width: size, height: size, viewBox: '0 0 24 24',
    fill: 'none', stroke: 'currentColor', strokeWidth: '1.6',
    strokeLinecap: 'round', strokeLinejoin: 'round'
  };
  switch (name) {
    case 'brain':
      return (
        <span style={{
          display: 'block',
          width: size,
          height: size,
          backgroundColor: 'currentColor',
          WebkitMaskImage: 'url(assets/icons/brain.svg)',
          WebkitMaskSize: 'contain',
          WebkitMaskRepeat: 'no-repeat',
          WebkitMaskPosition: 'center',
          maskImage: 'url(assets/icons/brain.svg)',
          maskSize: 'contain',
          maskRepeat: 'no-repeat',
          maskPosition: 'center',
          flexShrink: 0,
        }} />);

    case 'automation': // interlocking gears
      return (
        <svg {...common} data-comment-anchor="6a39bb8af3-svg-20-9">
          <circle cx="9" cy="9" r="2.5" />
          <path d="M9 4v1.2M9 12.8V14M4 9h1.2M12.8 9H14M5.8 5.8l.85.85M11.35 11.35l.85.85M5.8 12.2l.85-.85M11.35 6.65l.85-.85" />
          <circle cx="15.5" cy="15.5" r="2" />
          <path d="M15.5 11.8v1M15.5 18v1M11.8 15.5h1M18 15.5h1M13.2 13.2l.7.7M17.6 17.6l.7.7M13.2 17.8l.7-.7M17.6 13.9l.7-.7" />
        </svg>);

    case 'rag': // brain / nodes
      return (
        <svg {...common}>
          <circle cx="6" cy="7" r="2" />
          <circle cx="6" cy="17" r="2" />
          <circle cx="18" cy="12" r="2" />
          <circle cx="12" cy="12" r="1.4" />
          <path d="M8 7l2.6 4.3M8 17l2.6-4.3M16 12h-2.6" />
        </svg>);

    case 'gas': // braces { }
      return (
        <svg {...common}>
          <path d="M8 4c-2 0-3 1-3 3v3c0 1-.6 2-2 2 1.4 0 2 1 2 2v3c0 2 1 3 3 3" />
          <path d="M16 4c2 0 3 1 3 3v3c0 1 .6 2 2 2-1.4 0-2 1-2 2v3c0 2-1 3-3 3" />
        </svg>);

    case 'flutter': // phone with chevron
      return (
        <svg {...common}>
          <rect x="6" y="3" width="12" height="18" rx="2.5" />
          <path d="M9 18h6" />
          <path d="M10 8l3 3-3 3" />
        </svg>);

    case 'bots': // friendly bot face
      return (
        <svg {...common} data-comment-anchor="aa1cf25a2a-svg-51-9">
          <rect x="4" y="7" width="16" height="12" rx="3" />
          <circle cx="9" cy="13" r="1.4" fill="currentColor" stroke="none" />
          <circle cx="15" cy="13" r="1.4" fill="currentColor" stroke="none" />
          <path d="M12 3v4" />
          <circle cx="12" cy="2.5" r="1" fill="currentColor" stroke="none" />
        </svg>);

    case 'shopify': // bag
      return (
        <svg {...common}>
          <path d="M5 8h14l-1.5 12h-11L5 8z" />
          <path d="M9 8V6a3 3 0 016 0v2" />
        </svg>);

    case 'sun':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="4" />
          <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4" />
        </svg>);

    case 'moon':
      return (
        <svg {...common}>
          <path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" />
        </svg>);

    case 'arrow-up':
      return (
        <svg {...common}>
          <path d="M12 19V5M5 12l7-7 7 7" />
        </svg>);

    case 'link':
      return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1" /></svg>;
    case 'check':
      return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;
    case 'image':
      return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM3.500 17l5-5 4 4 3-3 5 4.500M15.500 8.500h.01" /></svg>;
    case 'out':
      return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8" /></svg>;
    case 'arrow-left':
      return (
        <svg {...common}>
          <path d="M19 12H5M12 5l-7 7 7 7" />
        </svg>);

    case 'arrow-right':
      return (
        <svg {...common}>
          <path d="M5 12h14M12 5l7 7-7 7" />
        </svg>);

    case 'arrow-ne':
      return (
        <svg {...common}>
          <path d="M7 17L17 7M9 7h8v8" />
        </svg>);

    case 'home':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" style={{ display: 'block' }} data-comment-anchor="06bd0db7ed-svg-94-9">
          <path d="M12 3.2 3 11h2v9h5v-6h4v6h5v-9h2z" />
        </svg>);

    case 'send':
      return (
        <svg {...common}>
          <path d="M3 12L21 3l-7 18-2-7-9-2z" />
        </svg>);

    case 'github':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" style={{ display: 'block' }}>
          <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.1.79-.25.79-.56v-2c-3.2.69-3.87-1.36-3.87-1.36-.52-1.32-1.27-1.67-1.27-1.67-1.04-.71.08-.7.08-.7 1.15.08 1.76 1.18 1.76 1.18 1.02 1.75 2.69 1.24 3.34.95.1-.74.4-1.24.72-1.53-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.18-3.1-.12-.29-.51-1.46.11-3.04 0 0 .96-.31 3.15 1.18a10.93 10.93 0 015.74 0c2.19-1.49 3.15-1.18 3.15-1.18.62 1.58.23 2.75.11 3.04.73.81 1.18 1.84 1.18 3.1 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.55C20.21 21.38 23.5 17.07 23.5 12 23.5 5.65 18.35.5 12 .5z" />
        </svg>);

    case 'linkedin':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" style={{ display: 'block' }}>
          <path d="M4.98 3.5C4.98 4.88 3.87 6 2.5 6S0 4.88 0 3.5 1.12 1 2.5 1s2.48 1.12 2.48 2.5zM.22 8h4.56v15H.22V8zm7.62 0H12v2.06h.06c.62-1.18 2.13-2.43 4.39-2.43 4.7 0 5.56 3.09 5.56 7.11V23h-4.6v-7.07c0-1.69-.03-3.86-2.36-3.86-2.36 0-2.72 1.85-2.72 3.75V23H7.84V8z" />
        </svg>);

    case 'instagram':
      return (
        <svg {...common}>
          <rect x="3" y="3" width="18" height="18" rx="5" />
          <circle cx="12" cy="12" r="4" />
          <circle cx="17.5" cy="6.5" r=".9" fill="currentColor" stroke="none" />
        </svg>);

    case 'whatsapp':
      return (
        <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" style={{ display: 'block' }}>
          <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.876 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413" data-comment-anchor="add17625c2-path-127-11" />
        </svg>);

    case 'terminal':
      return (
        <svg {...common}>
          <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
          <path d="M7 9.5l3 2.5-3 2.5M12.5 14.5H17" />
        </svg>);
    case 'timeline': // a line with a block at each stop
      return (
        <svg {...common}>
          <path d="M18.5 3.5v17M15.500 7h3M15.500 16h3" />
          <rect x="4" y="4" width="8.500" height="6" rx="1.500" />
          <rect x="4" y="13" width="8.500" height="6.500" rx="1.500" />
        </svg>);
    case 'view-reel': // one card between two arrows
      return (
        <svg {...common}>
          <rect x="7" y="6" width="10" height="12" rx="2" />
          <path d="M4 9.500L2 12l2 2.500M20 9.500l2 2.500-2 2.500" />
        </svg>);
    case 'view-grid':
      return (
        <svg {...common}>
          <rect x="4" y="4" width="6.500" height="6.500" rx="1.500" />
          <rect x="13.500" y="4" width="6.500" height="6.500" rx="1.500" />
          <rect x="4" y="13.500" width="6.500" height="6.500" rx="1.500" />
          <rect x="13.500" y="13.500" width="6.500" height="6.500" rx="1.500" />
        </svg>);
    case 'view-icons':
      return (
        <svg {...common} strokeWidth="3">
          <path d="M5 5h.01M12 5h.01M19 5h.01M5 12h.01M12 12h.01M19 12h.01M5 19h.01M12 19h.01M19 19h.01" />
        </svg>);
    case 'folders': // a list beside a page
      return (
        <svg {...common}>
          <rect x="3" y="4.500" width="18" height="15" rx="2.500" />
          <path d="M9.500 4.500v15M5.500 9h1.500M5.500 12h1.500" />
        </svg>);
    case 'folders-phone': // the list below the page
      return (
        <svg {...common}>
          <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
          <path d="M3 12.5h18M7 16h3.5M13.5 16H17" />
        </svg>);
    case 'timeline-phone': // the line is at the left there
      return (
        <svg {...common}>
          <path d="M5.5 3.5v17M8.5 7h-3M8.5 16h-3" />
          <rect x="11.5" y="4" width="8.5" height="6" rx="1.5" />
          <rect x="11.5" y="13" width="8.5" height="6.5" rx="1.5" />
        </svg>);
    case 'messages': // the frame of 'terminal' with a message from each side
      return (
        <svg {...common}>
          <rect x="3" y="4.5" width="18" height="15" rx="2.5" />
          <path d="M7 9.5h6M11 14.5h6" />
        </svg>);
    case 'clear':
      return (
        <svg {...common}>
          <path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" />
        </svg>);

    case 'close':
      return (
        <svg {...common}>
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>);

    case 'aboutme':
      return (
        <svg {...common}>
          <circle cx="12" cy="8" r="3" />
          <path d="M5 20c0-4 3.1-7 7-7s7 3 7 7" />
        </svg>);

    case 'email':
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M3 7l9 6 9-6" />
        </svg>);

    case 'user':
      return (
        <svg {...common}>
          <circle cx="12" cy="8" r="4" />
          <path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8" />
        </svg>);

    case 'web':
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <line x1="3" y1="9" x2="21" y2="9" />
          <circle cx="6.5" cy="6.5" r=".6" fill="currentColor" />
          <circle cx="9" cy="6.5" r=".6" fill="currentColor" />
          <path d="M8 13l-2 2 2 2" />
          <path d="M16 13l2 2-2 2" />
          <line x1="11" y1="17" x2="13" y2="13" />
        </svg>);

    case 'ios':
      return (
        <svg {...common} data-comment-anchor="b866a9365b-svg-158-9">
          <rect x="7" y="2.5" width="10" height="19" rx="2.2" />
          <line x1="10.5" y1="5.5" x2="13.5" y2="5.5" strokeLinecap="round" strokeWidth="1.6" />
          <line x1="11" y1="18.5" x2="13" y2="18.5" />
        </svg>);

    case 'comedy':
      return (
        <svg {...common}>
          <rect x="9" y="2.5" width="6" height="11" rx="3" />
          <path d="M6 12.5a6 6 0 0 0 12 0" />
          <line x1="12" y1="18.5" x2="12" y2="21.5" />
          <line x1="9" y1="21.5" x2="15" y2="21.5" />
        </svg>);

    default:
      return <svg style={s} />;
  }
}

window.Icon = Icon;

const BOOT_LINES = [
  { text: '', delay: 60 },
  { text: 'AMRIT.OS v5.0.0 (build 26.05.28)', color: 'acc', delay: 120 },
  { text: 'Copyright (c) 2017-2026 amrit dash & co.', color: 'dim', delay: 80 },
  { text: '', delay: 80 },
  { text: 'self-test ........... PASS', delay: 90 },
  { text: 'mem check ........... 16384k OK', delay: 90 },
  { text: 'init devices ........ keyboard, mouse, retina', delay: 90 },
  { text: 'mount /home/amrit ... ok', delay: 90 },
  { text: 'load profile ........ software-engineer.cfg', delay: 90 },
  { text: 'loading modules ..... [automation] [rag] [flutter] [gas]', delay: 110 },
  { text: 'compile portfolio ... done', delay: 90 },
  { text: '', delay: 60 },
  { text: '> launching desktop session ...', color: 'acc', delay: 140 }];


/* The bot's mark in the terminal view: a robot head made of characters. It is SVG text,
   because browsers do not go below a smallest font size. */
const BOT_ROWS = [
  '         ::',
  '         &8',
  '         ::',
  '    +%%%%@#%%%%+',
  '  :8%:        :%#:',
  '  #%   :    :   %#',
  '  @+  @@    @#  +@',
  '  @+  +%    %%  +@',
  '  8@            &8',
  '   %@%++++++++%@#',
  '     :++++++++:'];
const BOT_WIDTH = 20; // characters
const AsciiBot = () =>
  <svg className="term-bot" viewBox={`0 0 ${BOT_WIDTH * 6} ${BOT_ROWS.length * 9}`} aria-hidden="true">
    {BOT_ROWS.map((row, i) =>
      <text key={i} y={i * 9 + 7.6} textLength={BOT_WIDTH * 6}>{row.padEnd(BOT_WIDTH).replace(/ /g, '\u00A0')}</text>)}
  </svg>;

/* The same robot as a line drawing, for the modern view. */
const RobotIcon = ({ size = 28 }) =>
  <svg className="robot-icon" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
    <circle cx="12" cy="3.1" r="1.6" />
    <path d="M12 4.7V8M7.2 8h9.6a5 5 0 0 1 5 5v3a5 5 0 0 1-5 5H7.2a5 5 0 0 1-5-5v-3a5 5 0 0 1 5-5z" />
    <path className="robot-icon__eyes" d="M8.3 13v2.6M15.7 13v2.6" />
  </svg>;

/* Beside the bot's messages in the modern view: only the robot's face, which blinks. */
const BotFace = () =>
  <svg className="bot-face" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
    <path className="bot-face__eyes" d="M4.6 5v2.6M11.4 5v2.6" />
    <path d="M4.8 11.2c1.9 1.5 4.5 1.5 6.4 0" />
  </svg>;

/* The wordmark on the splash, in the block letters of old terminals. It is drawn as shapes,
   so that no font can pull it apart. Every character is 1 wide and 2 high. */
const BOOT_AMRIT = [
  ' █████╗ ███╗   ███╗██████╗ ██╗████████╗',
  '██╔══██╗████╗ ████║██╔══██╗██║╚══██╔══╝',
  '███████║██╔████╔██║██████╔╝██║   ██║',
  '██╔══██║██║╚██╔╝██║██╔══██╗██║   ██║',
  '██║  ██║██║ ╚═╝ ██║██║  ██║██║   ██║',
  '╚═╝  ╚═╝╚═╝     ╚═╝╚═╝  ╚═╝╚═╝   ╚═╝'];
const BOOT_OS = [
  '    ██████╗ ███████╗',
  '   ██╔═══██╗██╔════╝',
  '   ██║   ██║███████╗',
  '   ██║   ██║╚════██║',
  '██╗╚██████╔╝███████║',
  '╚═╝ ╚═════╝ ╚══════╝'];
/* The double lines a character is made of. */
const BOOT_STROKES = {
  '═': ['M0 .8H1', 'M0 1.2H1'], '║': ['M.32 0V2', 'M.68 0V2'],
  '╗': ['M0 .8H.68V2', 'M0 1.2H.32V2'], '╝': ['M0 1.2H.68V0', 'M0 .8H.32V0'],
  '╔': ['M1 .8H.32V2', 'M1 1.2H.68V2'], '╚': ['M1 1.2H.32V0', 'M1 .8H.68V0'],
};
const bootWord = (rows) => rows.map((row, y) => ({
  blocks: Array.from(row.matchAll(/█+/g), (run) =>
    `M${run.index} ${y * 2 + .1}h${run[0].length}v1.8h-${run[0].length}z`).join(''),
  lines: Array.from(row, (char, x) => ({ x, y: y * 2, d: (BOOT_STROKES[char] || []).join('') })).filter((c) => c.d),
}));
const BOOT_MARK = { amrit: bootWord(BOOT_AMRIT), os: bootWord(BOOT_OS) };
const BootWord = ({ word }) => word.map(({ blocks, lines }, i) =>
  <g key={i} className="boot__mark-row">
    <path d={blocks} />
    <g className="boot__mark-lines">{lines.map(({ x, y, d }) => <path key={x} transform={`translate(${x} ${y})`} d={d} />)}</g>
  </g>);

/* `anim`: how the wordmark comes to rest (cosmetics.bootAnim). `look`: the background
   (cosmetics.bootStyle). `isShort`: only the wordmark,
   for a visitor who has seen the whole boot before. */
function BootSequence({ onDone, anim, look, isShort }) {
  const [visible, setVisible] = useState(0);
  const [phase, setPhase] = useState(isShort ? 'logo' : 'booting'); // booting → logo → fading
  const [progress, setProgress] = useState(0);
  const doneRef = useRef(false);
  const finish = useCallback(() => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDone();
  }, [onDone]);

  // line-by-line reveal
  useEffect(() => {
    if (phase !== 'booting') return;
    if (visible >= BOOT_LINES.length) {
      const t = setTimeout(() => setPhase('logo'), 200);
      return () => clearTimeout(t);
    }
    const line = BOOT_LINES[visible];
    const id = setTimeout(() => {
      setVisible((v) => v + 1);
      setProgress(Math.min(100, Math.round((visible + 1) / BOOT_LINES.length * 100)));
    }, line.delay || 80);
    return () => clearTimeout(id);
  }, [visible, phase]);

  // Logo hold — then transition to fade. Skip/auto-advance handled below.
  useEffect(() => {
    if (phase !== 'logo') return;
    // Visible "press any key" window. This is the single largest contributor to
    // LCP: the splash is opaque and full-bleed, so the hero underneath cannot
    // count as a contentful paint until it clears. Trimmed 1900 -> 1200; still
    // long enough to read as a deliberate beat rather than a flicker. The wordmark
    // needs 1 s to come to rest.
    const HOLD = isShort ? 1050 : 1200;
    const t = setTimeout(() => setPhase('fading'), HOLD);
    return () => clearTimeout(t);
  }, [phase]);

  // Finish after fade-out (separate effect so the timer isn't cleared when phase flips).
  useEffect(() => {
    if (phase !== 'fading') return;
    const FADE_MS = 460;
    const t = setTimeout(() => finish(), FADE_MS);
    return () => clearTimeout(t);
  }, [phase, finish]);

  // A click or a key goes on: from the boot text to the wordmark, and from there to the page.
  useEffect(() => {
    const skip = () => (phase === 'booting' ? setPhase('logo') : finish());
    document.addEventListener('keydown', skip);
    document.addEventListener('click', skip);
    return () => {
      document.removeEventListener('keydown', skip);
      document.removeEventListener('click', skip);
    };
  }, [phase, finish]);

  const handleFadeEnd = useCallback((e) => {
    if (e.target !== e.currentTarget) return;
    if (phase === 'fading' && e.animationName === 'fadeBoot') finish();
  }, [phase, finish]);

  // Never leave the splash stuck if timers or CSS animation fail.
  useEffect(() => {
    const t = setTimeout(() => finish(), 14000);
    return () => clearTimeout(t);
  }, [finish]);

  return (
    <div
      data-style={look}
      className={'boot ' + (phase === 'fading' ? 'boot--fading' : '')}
      onAnimationEnd={handleFadeEnd}
      aria-live="polite"
    >
      {phase === 'booting' &&
        <div className="boot__panel">
          <div className="boot__header">
            <span className="acc">●</span> <span>system boot</span>
            <span className="boot__progress-num">[ {progress.toString().padStart(3, ' ')}% ]</span>
          </div>
          <div className="boot__progress">
            <div className="boot__progress-fill" style={{ width: progress + '%' }} />
          </div>
          <div className="boot__lines">
            {BOOT_LINES.slice(0, visible).map((line, i) =>
              <div key={i} className="crt__line">
                <span className={line.color || ''}>{line.text || '\u00A0'}</span>
              </div>
            )}
            {visible < BOOT_LINES.length && <span className="boot__cursor" />}
          </div>
        </div>
      }

      {(phase === 'logo' || phase === 'fading') &&
        <div className="boot__logo">
          <svg className="boot__mark" data-anim={anim} viewBox="0 0 53 11.4" role="img" aria-label="amrit.os">
            <g className="boot__mark-amrit"><BootWord word={BOOT_MARK.amrit} /></g>
            <g className="boot__mark-os" transform="translate(39 3) scale(.7)"><BootWord word={BOOT_MARK.os} /></g>
          </svg>
          <div className="boot__tagline">a software engineer's portfolio</div>
          <div className="boot__hint mono">press any key or click to continue_</div>
        </div>
      }
    </div>);
}

/* =====================================================
   MENU BAR
   ===================================================== */

/* Download CV. While the pointer is on it, a message says that the other theme has its own CV,
   and html[data-cv-hint] makes the theme button in the menu bar stand out. */
const CV_HINT_TOUCH_MS = 4500;
const CV_HINT_ROOM = 84; // px the hint needs under the button (two lines on a phone); with less it opens above
const CV_HINT_EDGE = 12;  // px it keeps from the sides of the screen; the arrow stays on the button

function keepTipOnScreen(el) {
  if (!el) return;
  const middle = parseFloat(el.style.left), half = el.offsetWidth / 2 + CV_HINT_EDGE;
  const place = Math.max(half, Math.min(document.documentElement.clientWidth - half, middle));
  el.style.setProperty('--tip-shift', `${Math.round(place - middle)}px`);
}
function CvButton({ url, variant, fileName }) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [tip, setTip] = useState(null);
  const ref = useRef(null);
  const timer = useRef(0);
  const other = variant === 'dark' ? 'light' : 'dark';

  const show = () => {
    clearTimeout(timer.current);
    const box = ref.current.getBoundingClientRect();
    const above = window.innerHeight - box.bottom < CV_HINT_ROOM;
    setTip({ above, left: box.left + box.width / 2, top: above ? box.top : box.bottom });
  };
  const hide = () => { clearTimeout(timer.current); setTip(null); };
  const isOpen = !!tip;
  useEffect(() => {
    if (!isOpen) return undefined;
    const root = document.documentElement;
    root.dataset.cvHint = '';
    const scroller = document.querySelector('.os-root');
    scroller && scroller.addEventListener('scroll', hide, { passive: true });
    return () => {
      delete root.dataset.cvHint;
      scroller && scroller.removeEventListener('scroll', hide);
    };
  }, [isOpen]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const download = async () => {
    if (busy) return;
    setFailed(false);
    setBusy(true);
    logEvent('cv:download', variant);
    const result = await downloadCv(url, fileName);
    setBusy(false);
    if (!result.ok) setFailed(true);
  };
  return (
    <>
      {/* Not `disabled` while it loads: a disabled button does not say when the pointer leaves. */}
      <button ref={ref} type="button" className="btn btn--primary" aria-disabled={busy} aria-busy={busy}
        aria-describedby={isOpen ? 'cv-tip' : undefined} onClick={download}
        onPointerEnter={(e) => { if (e.pointerType === 'mouse') show(); }}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse') hide(); }}
        onPointerUp={(e) => { if (e.pointerType !== 'mouse') { show(); timer.current = setTimeout(hide, CV_HINT_TOUCH_MS); } }}
        onFocus={(e) => { if (e.target.matches(':focus-visible')) show(); }} onBlur={hide}>
        {busy ? 'Downloading…' : 'Download CV'}
      </button>
      {failed && <span className="cv-download-err mono" role="alert">Couldn&apos;t download. Try again.</span>}
      {tip && ReactDOM.createPortal(
        <div ref={keepTipOnScreen} className="cv-tip" id="cv-tip" role="tooltip" data-above={tip.above || undefined}
          style={{ left: tip.left, top: tip.top }}>Switch to {other} mode to get the {other} CV.</div>, document.body)}
    </>);
}

function scrollHeroBotIntoView(focusInput) {
  const root = document.querySelector('.os-root');
  const bot = document.querySelector('.hero__bot .console') || document.querySelector('.hero__bot');
  if (!root || !bot) return;

  // Cancel any in-flight smooth scroll so position math is stable.
  const frozenTop = root.scrollTop;
  const prevBehavior = root.style.scrollBehavior;
  root.style.scrollBehavior = 'auto';
  root.scrollTop = frozenTop;
  root.style.scrollBehavior = prevBehavior;

  const rootRect = root.getBoundingClientRect();
  const botRect = bot.getBoundingClientRect();
  const botTop = frozenTop + (botRect.top - rootRect.top);
  const botHeight = bot.offsetHeight || botRect.height;
  const maxScroll = Math.max(0, root.scrollHeight - root.clientHeight);
  let target;
  if (botHeight >= root.clientHeight - 24) {
    target = botTop - 12;
  } else {
    target = botTop - (root.clientHeight - botHeight) / 2;
  }
  target = Math.max(0, Math.min(target, maxScroll));

  root.scrollTo({ top: target, behavior: 'smooth' });

  if (!focusInput) return;
  const focusInputEl = () => {
    const inp = document.querySelector('.hero__bot .console__input input');
    if (!inp) return;
    try { inp.focus({ preventScroll: true }); } catch (e) { inp.focus(); }
  };
  let done = false;
  const finish = () => {
    if (done) return;
    done = true;
    focusInputEl();
  };
  if (typeof document !== 'undefined' && 'onscrollend' in document.createElement('div')) {
    root.addEventListener('scrollend', finish, { once: true });
  }
  setTimeout(finish, 800);
}

function scrollToSection(id) {
  const root = document.querySelector('.os-root');
  const el = document.getElementById(id);
  if (!root || !el) return;
  const rootRect = root.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  const target = root.scrollTop + (elRect.top - rootRect.top) - 12;
  root.scrollTo({ top: Math.max(0, target), behavior: 'smooth' });
  try { history.replaceState(null, '', '#' + id); } catch (e) { location.hash = id; }
  try { window.dispatchEvent(new CustomEvent('amritos:scroll-sync')); } catch (e) { }
}

function useMaxWidth(px) {
  const query = `(max-width: ${px}px)`;
  const [match, setMatch] = useState(() => (
    typeof window !== 'undefined' && window.matchMedia(query).matches
  ));
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatch(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return match;
}

function MenuBar({ theme, onToggleTheme, active, onBotClick, botPanelOpen, onBotPanelClose, botIcon, botIconColor, botLook, botPanelInputRef }) {
  const now = useTime();
  const botBtnRef = useRef(null);
  const t = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false });
  const d = now.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
  const items = [
    { id: 'intro', label: 'home' },
    { id: 'about', label: 'about' },
    { id: 'work', label: 'work' },
    { id: 'projects', label: 'projects' },
    { id: 'contact', label: 'contact' }];

  return (
    <>
    <header className="menubar" data-comment-anchor="25c503c02a-header-216-5">
      <svg className="menubar__wave" viewBox="0 0 88 26" preserveAspectRatio="none" aria-hidden="true">
        <path className="menubar__wave-fill" d="M0 0C20 0 18 26 38 26H88V0Z" />
        <path className="menubar__wave-edge" d="M0 0C20 0 18 26 38 26H88" />
      </svg>
      <div className="menubar__logo">
        <a
          href="#intro"
          className="pixel-home"
          title="Back to top"
          aria-label="Back to top"
          onClick={(e) => { e.preventDefault(); scrollToSection('intro'); }}>
          <span className="pixel-mark" data-comment-anchor="32ef46f7b4-span-70-9"><Icon name="home" size={11} /></span>
        </a>
        <span>amrit.os</span>
      </div>
      <nav className="menubar__items">
        {items.map((it) =>
          <a
            key={it.id}
            href={'#' + it.id}
            className={active === it.id ? 'active' : ''}
            onClick={(e) => { e.preventDefault(); scrollToSection(it.id); }}>{it.label}</a>
        )}
      </nav>
      <div className="menubar__right">
        <button
          ref={botBtnRef}
          className={'pill pill--btn pill--bot' + (botPanelOpen ? ' pill--bot-active' : '')}
          title="Chat with amrit-bot"
          data-comment-anchor="dafd2ad3a1-span-229-9"
          onClick={onBotClick}
          aria-expanded={botPanelOpen || undefined}>
          <span className="dot" /> amrit-bot</button>
        <span className="menubar__clock">{d}  ·  {t}</span>
        <div className="menubar__theme-wrap">
          <button className="icon-btn" onClick={onToggleTheme} title={'Switch to ' + (theme === 'dark' ? 'light' : 'dark') + ' mode'} aria-label="Toggle theme" data-comment-anchor="ccd391eba6-button-231-9">
            <Icon name={theme === 'dark' ? 'sun' : 'moon'} size={14} />
          </button>
        </div>
      </div>
    </header>
    <BotPanel
      open={botPanelOpen}
      anchorRef={botBtnRef}
      botIcon={botIcon}
      botIconColor={botIconColor}
      botLook={botLook}
      inputRef={botPanelInputRef}
      onClose={onBotPanelClose} />
    </>);

}

/* =====================================================
   AMRITBOT CONSOLE — interactive replacement for the CRT
   ===================================================== */

// Bot content — all sourced from CONTENT.bot (data.jsx defaults + admin
// override). System prompt, Q&A pairs, quick-chip commands and LLM provider
// config flow through here. Edit them at /admin.html → AmritBot.
const BOT = (CONTENT && CONTENT.bot) || {};
const PROVIDERS = (typeof window !== 'undefined' && window.LLM_PROVIDERS) || [];
const BOT_SCRIPT = Array.isArray(BOT.qa) ? BOT.qa : [];
const QUICK_PROMPTS = (Array.isArray(BOT.commands) ? BOT.commands : [])
  .filter((c) => c && c.id && c.id !== 'clear' && c.id !== 'help' && c.id !== 'commands')
  .slice(0, 6)
  .map((c) => ({ id: c.id, label: c.label || c.id }));
const BOT_INTRO = (Array.isArray(BOT.intro) ? BOT.intro : [
  "Hey 👋 I'm amrit-bot. Ask me anything about Amrit.",
  'Try /stats, /links, /work or /help for all commands.',
]);
const BOT_BEHAVIOR = BOT.behavior || { temperature: 0.7, maxTokens: 300, matchThreshold: 0.28 };

// ─── Local Q&A matcher — fallback when no API key is set; also used as a
// suggested-answer hint to the LLM when a key is present. ─────────────────
const STOPWORDS = new Set(['a', 'an', 'the', 'is', 'are', 'am', 'was', 'were', 'do', 'does', 'did', 'you', 'your', 'i', 'me', 'my', 'what', 'who', 'where', 'when', 'why', 'how', 'tell', 'about', 'some', 'any', 'can', 'could', 'would', 'have', 'has', 'had', 'will', 'be', 'been', 'being', 'of', 'in', 'on', 'at', 'to', 'for', 'with', 'by', 'from', 'it', 'its', 'this', 'that', 'these', 'those', 'he', 'his', 'him', 'she', 'her', 'they', 'we', 'or', 'and', 'but', 'if', 'so', 'than', 'too', 'very', 'just', 'get', 'into']);
function qaStem(w) { return w.replace(/(ing|tion|tions|ed|er|ly)$/, '').replace(/ies$/, 'y'); }
function qaTokenize(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length > 2 && !STOPWORDS.has(w)).map(qaStem); }
function qaJaccard(a, b) { const A = new Set(qaTokenize(a)), B = new Set(qaTokenize(b)); if (!A.size || !B.size) return 0; const inter = [...A].filter(w => B.has(w)).length; return inter / new Set([...A, ...B]).size; }
function findBestMatch(query, threshold) {
  const th = typeof threshold === 'number' ? threshold : (BOT_BEHAVIOR.matchThreshold != null ? BOT_BEHAVIOR.matchThreshold : 0.28);
  const pick = (v) => Array.isArray(v) ? v[Math.floor(Math.random() * v.length)] : v;
  let best = { score: 0, answer: null };
  for (const item of BOT_SCRIPT) {
    const qs = Array.isArray(item.qs) ? item.qs : (item.q ? [item.q] : []);
    for (const q of qs) { const s = qaJaccard(query, q); if (s > best.score) best = { score: s, answer: pick(item.as || item.a) }; }
  }
  return best.score >= th ? best.answer : null;
}

// Call the active provider configured in admin → AmritBot → LLM Providers.
// Throws on missing key or empty response; the caller falls back to local Q&A.
async function callBot(query, suggestion) {
  // The bot never holds a key in the browser. It POSTs to the /chat Cloud
  // Function, which reads the active provider + key from the private config/llm
  // doc server-side and calls the LLM. Throwing here makes the caller fall back
  // to the local Q&A matcher (offline-friendly + zero-cost).
  const base = window.FUNCTIONS_BASE;
  if (!base) throw new Error('no-proxy');
  const headers = { 'Content-Type': 'application/json' };
  // When the owner is signed in (admin "Test bot"), attach the ID token so the
  // proxy skips the per-IP rate limit.
  try {
    if (window.fb && window.fb.auth && window.fb.auth.currentUser) {
      headers.Authorization = 'Bearer ' + (await window.fb.auth.currentUser.getIdToken());
    }
  } catch (e) { /* anonymous visitor — rate-limited path */ }
  const res = await fetch(base + '/chat', { method: 'POST', headers, body: JSON.stringify({ message: query, suggestion, guest: guest.now ? guest.now.id : undefined }) });
  if (res.status === 429) { const e = new Error('rate-limit'); e.rate = true; throw e; }
  const d = await res.json().catch(() => null);
  if (!d || d.fallback || !d.text) throw new Error('fallback');
  return d.text;
}

function BotMsg({ children, typing }) {
  return (
    <div className="bot-msg" data-typing={typing || undefined}>
      <span className="bot-msg__avatar"><BotFace /></span>
      <div className="bot-msg__bubble">
        {typing ?
          <span className="bot-typing"><span /><span /><span /></span> :
          children}
      </div>
    </div>);

}

function UserMsg({ children }) {
  return (
    <div className="user-msg">
      <div className="user-msg__bubble">{children}</div>
    </div>);

}

function EduCard() {
  return (
    <div className="bot-card">
      <div className="bot-card__row"><b>B.Tech CSE</b>: KIIT University, Bhubaneswar</div>
      <div className="bot-card__row"><b>Class 11-12</b>: DAV Pokhariput, BBSR</div>
      <div className="bot-card__row"><b>School</b>: St. Joseph's High School, BBSR</div>
      <div className="bot-card__row"><b>Hack DAV</b>: Co-organised India's first high-school hackathon</div>
    </div>);
}

function OriginCard() {
  return (
    <div className="bot-card">
      <div className="bot-card__row">Always been into tech. Tinkered through school and built websites early on.</div>
      <div className="bot-card__row"><b>Spark:</b> managing interns at HighRadius. He wrote Apps Script to auto-generate their daily task lists.</div>
      <div className="bot-card__row">That one script became a company-wide toolkit, and he never stopped automating after that.</div>
    </div>);
}

function ComedyCard() {
  return (
    <div className="bot-card">
      <div className="bot-card__row"><b>Style</b>: Observational, tech &amp; work-life edge</div>
      <div className="bot-card__row"><b>Currently</b>: Underground Comedy Club &middot; Big Pitcher &middot; Bloom (Bangalore)</div>
      <div className="bot-card__row"><b>Cities</b>: BBSR &rarr; Guwahati &rarr; Zoom &rarr; Delhi &rarr; Lucknow &rarr; Bangalore + Chandigarh, Kolkata, Kochi, Chennai</div>
      <div className="bot-card__row"><b>Opened for</b>: Harsh Gujral &middot; Devesh Dikshit &middot; Vipul Goyal &middot; Manik Mahna &amp; more</div>
    </div>);
}

/* The featured projects, filled up with the newest others. */
function ProjectsCard() {
  const all = (useSiteContent().projects || []).filter((p) => p && !p.hidden);
  const list = [...all.filter((p) => p.featured), ...all.filter((p) => !p.featured)].slice(0, 6);
  return (
    <div className="bot-card">
      {list.map((p) => <div key={p.id} className="bot-card__row"><b>{p.title}</b>{p.cat && `: ${p.cat}`}</div>)}
    </div>);
}

function StackCard() {
  return (
    <div className="bot-card">
      <div className="bot-card__row"><b>Automation</b>: Make · Zapier · n8n · Apps Script</div>
      <div className="bot-card__row"><b>AI / RAG</b>: Genkit · Vertex AI · LLMs · Firebase</div>
      <div className="bot-card__row"><b>Mobile</b>: Flutter · SwiftUI · Android · iOS</div>
      <div className="bot-card__row"><b>Web / Bots</b>: React · Next.js · Twilio · Shopify Liquid</div>
    </div>);

}

/* The key facts of the About section, plus two that only the chat has. */
function StatsCard() {
  const stats = window.SHARED_SCHEMA.aboutStats(useSiteContent().about);
  return (
    <div className="bot-card">
      {stats.map((s, i) => <div key={i} className="bot-card__row"><b>{s.value}</b> {s.label}</div>)}
      <div className="bot-card__row"><b>4</b> CAA clients gone live</div>
      <div className="bot-card__row"><b>150+</b> users on shipped bots</div>
    </div>);

}

/* What the Contact section shows, plus About.me. */
function LinksCard() {
  const c = useSiteContent().contact || {};
  const socials = Array.isArray(c.socials) ? c.socials : SOCIALS;
  const links = [
    ...socials.map((s) => ({ name: s.icon, href: window.SHARED_SCHEMA.webAddress(s.href), label: s.label || s.icon })),
    ...(c.email ? [{ name: 'email', href: 'mailto:' + c.email, label: 'Email' }] : []),
    { name: 'aboutme', href: 'https://about.me/amritdash', label: 'About.me' }];

  return (
    <div className="bot-links">
      {links.map((l) =>
        <a key={l.label} className="bot-link" href={l.href} target="_blank" rel="noreferrer">
          <Icon name={l.name} size={14} />
          <span>{l.label}</span>
        </a>
      )}
    </div>);

}

/* The companies of the Work section with the title held last. */
function WorkCard() {
  const list = useSiteContent().experience;
  return (
    <div className="bot-card">
      {(Array.isArray(list) ? list : []).filter(Boolean).map((e, i) =>
        <div key={e.id || i} className="bot-card__row">
          <b>{e.short || e.company}</b>{e.current && ' · now'}<br />
          {window.SHARED_SCHEMA.experienceView(e).title}
        </div>)}
    </div>);

}

const BotSessionCtx = React.createContext(null);

/* The chat goes on by itself only while somebody can see it and nothing is being written. */
const botStage = { inView: new Set(), finishWriting: null };
const canBotGoOn = () => !document.hidden && botStage.inView.size > 0 && !botStage.finishWriting
  && document.documentElement.dataset.boot !== 'active';

/* Runs each step after its wait. Time during which the chat may not go on does not count,
   so nothing piles up while the page is in the background. */
function runBotSteps(steps) {
  const left = steps.slice();
  let waited = 0;
  const timer = setInterval(() => {
    if (!canBotGoOn()) return;
    waited += 100;
    if (waited < left[0].wait) return;
    waited = 0;
    const step = left.shift();
    if (!left.length) clearInterval(timer);
    step.run();
  }, 100);
  return () => clearInterval(timer);
}

function BotSessionProvider({ children }) {
  const MAX_MSG = 10;
  const trim = (msgs) => msgs.length > MAX_MSG ? msgs.slice(msgs.length - MAX_MSG) : msgs;
  const [thread, setThread] = useState([]);
  const [phase, setPhase] = useState('intro');
  const [scriptIdx, setScriptIdx] = useState(0);
  const [input, setInput] = useState('');
  const [thinking, setThinking] = useState(false);

  useEffect(() => {
    if (phase !== 'intro') return;
    if (!BOT_INTRO.length) { setPhase('scripted'); return; }
    return runBotSteps(BOT_INTRO.map((text, i) => ({
      wait: 500,
      run: () => {
        setThread((prev) => [...prev, { from: 'bot', body: text }]);
        if (i === BOT_INTRO.length - 1) setPhase('scripted');
      },
    })));
  }, [phase]);

  useEffect(() => {
    if (phase !== 'scripted' || !BOT_SCRIPT.length) return;
    const item = BOT_SCRIPT[scriptIdx % BOT_SCRIPT.length];
    const pick = (v) => Array.isArray(v) ? v[Math.floor(Math.random() * v.length)] : v;
    const q = pick(item.qs || item.q);
    const a = pick(item.as || item.a);
    return runBotSteps([
      { wait: 6000, run: () => setThread((prev) => trim([...prev, { from: 'user', body: q }])) },
      { wait: 900, run: () => setThinking(true) },
      {
        wait: 1500,
        run: () => {
          setThinking(false);
          setThread((prev) => trim([...prev, { from: 'bot', body: a }]));
          setScriptIdx((i) => i + 1);
        },
      },
    ]);
  }, [phase, scriptIdx]);

  const runCommand = useCallback((cmd) => {
    setPhase('idle');
    if (cmd !== 'clear') logEvent('bot:chat', { command: cmd });
    setThread((prev) => [...prev, { from: 'user', body: '/' + cmd }]);
    setThinking(true);
    setTimeout(() => {
      setThinking(false);
      let body;
      switch (cmd) {
        case 'whoami':
          body = <>Amrit Dash is an AI &amp; Automation Engineer based in Bangalore. He works on process automation and RAG / agentic AI workflows.</>;
          break;
        case 'stats': body = <StatsCard />; break;
        case 'links': body = <LinksCard />; break;
        case 'work': body = <WorkCard />; break;
        case 'stack': body = <StackCard />; break;
        case 'projects': body = <ProjectsCard />; break;
        case 'edu': body = <EduCard />; break;
        case 'origin': body = <OriginCard />; break;
        case 'comedy': body = <ComedyCard />; break;
        case 'help':
        case 'commands':
          body = (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', paddingTop: '2px' }}>
              {(Array.isArray(BOT.commands) ? BOT.commands : []).map((c) =>
                <button key={c.id} className="console__chip" onClick={() => runCommand(c.id)} title={c.desc || ''}>/{c.id}</button>
              )}
            </div>);
          break;
        case 'clear':
          setThread([]);
          setPhase('intro');
          setScriptIdx(0);
          return;
        default: body = <em>Command not found: /{cmd}</em>;
      }
      setThread((prev) => [...prev, { from: 'bot', body }]);
    }, 480);
  }, []);

  const sendInput = useCallback(async () => {
    const q = input.trim();
    if (!q) return;
    setPhase('idle');
    setInput('');
    if (q.startsWith('/')) {
      runCommand(q.slice(1).trim());
      return;
    }
    setThread((prev) => [...prev, { from: 'user', body: q }]);
    logEvent('bot:chat');
    setThinking(true);
    const matched = findBestMatch(q);
    try {
      const text = await callBot(q, matched);
      setThinking(false);
      setThread((prev) => [...prev, { from: 'bot', body: text }]);
    } catch (e) {
      setThinking(false);
      const fallback = e && e.rate
        ? "You've sent a lot of messages. Give it a few minutes and try again."
        : (matched || "I'm offline right now. Try /stats, /links, /work or /comedy.");
      setThread((prev) => [...prev, { from: 'bot', body: fallback }]);
    }
  }, [input, runCommand]);

  const value = useMemo(() => ({
    thread, thinking, input, setInput, sendInput, runCommand, setThread,
  }), [thread, thinking, input, sendInput, runCommand]);

  return (
    <BotSessionCtx.Provider value={value}>
      {children}
    </BotSessionCtx.Provider>);
}

function useBotSession() {
  return React.useContext(BotSessionCtx);
}

/* A message keeps its key when older ones leave the list. */
const msgKeys = new WeakMap();
let lastMsgKey = 0;
function keyOfMsg(m) {
  if (!msgKeys.has(m)) msgKeys.set(m, ++lastMsgKey);
  return msgKeys.get(m);
}

/* Writes its content out behind a moving block, once per message. What is not reached yet is
   hidden, so this works for plain text, formatted text and cards alike. */
const writtenMsgs = new WeakSet();
function WriteOut({ msg, onStep, children }) {
  const ref = useRef(null);
  React.useLayoutEffect(() => {
    const box = ref.current;
    if (writtenMsgs.has(msg) || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    writtenMsgs.add(msg);
    // One answer is written at a time: a new one completes the one before.
    if (botStage.finishWriting) botStage.finishWriting();
    const steps = [];
    let total = 0;
    (function collect(parent) {
      for (const node of parent.childNodes) {
        if (node.nodeType === 3) {
          const chars = Array.from(node.data);
          steps.push({ node, chars, from: total });
          total += chars.length;
        } else if (node.nodeType === 1) {
          steps.push({ node, from: total });
          if (node.namespaceURI === 'http://www.w3.org/1999/xhtml') collect(node);
        }
      }
    })(box);
    const isText = (step) => !!step.chars;
    steps.forEach((step) => { if (isText(step)) step.node.data = ''; else step.node.setAttribute('data-unwritten', ''); });
    // The same pace for every answer; only a very long one goes a little faster.
    const speed = Math.min(110, Math.max(65, total / 7)) / 1000;
    let at = 0;
    let frame = 0;
    let last = 0;
    let written = 0;
    let writing = null;
    const mark = (el) => {
      if (writing === el) return;
      if (writing) writing.removeAttribute('data-writing');
      if (el) el.setAttribute('data-writing', '');
      writing = el;
    };
    const show = (count) => {
      while (at < steps.length && steps[at].from <= count) {
        const step = steps[at];
        if (isText(step)) {
          const chars = Math.min(step.chars.length, count - step.from);
          step.node.data = step.chars.slice(0, chars).join('');
          mark(step.node.parentElement);
          if (chars < step.chars.length) return;
        } else step.node.removeAttribute('data-unwritten');
        at += 1;
      }
    };
    const finish = () => {
      cancelAnimationFrame(frame);
      show(Infinity);
      mark(null);
      if (botStage.finishWriting === finish) botStage.finishWriting = null;
    };
    const tick = (now) => {
      // A hidden page draws no frames. The time away counts as one frame, so writing goes on
      // where it was instead of catching up.
      if (last) written += Math.min(now - last, 50) * speed;
      last = now;
      show(Math.floor(written));
      if (onStep) onStep();
      if (at >= steps.length) { finish(); return; }
      frame = requestAnimationFrame(tick);
    };
    botStage.finishWriting = finish;
    show(0);
    frame = requestAnimationFrame(tick);
    return finish;
  }, [msg]);
  return <div className="term-out" ref={ref}>{children}</div>;
}

/* The text field with an underscore for a cursor, drawn under the place where typing goes on. */
function TerminalInput({ inputRef, value, onChange, ...rest }) {
  const own = useRef(null);
  const ref = inputRef || own;
  const [caret, setCaret] = useState({ at: 0, left: 0 });
  const sync = () => {
    const el = ref.current;
    if (!el) return;
    const next = { at: el.selectionStart === el.selectionEnd ? el.selectionEnd : -1, left: el.scrollLeft };
    setCaret((now) => (now.at === next.at && now.left === next.left ? now : next));
  };
  React.useLayoutEffect(sync, [value]);
  useEffect(() => {
    document.addEventListener('selectionchange', sync);
    return () => document.removeEventListener('selectionchange', sync);
  }, []);
  return (
    <span className="term-input">
      <input ref={ref} type="text" value={value} onChange={onChange} onSelect={sync} onScroll={sync} onFocus={sync} {...rest} />
      {caret.at >= 0 &&
        <span className="term-input__line" aria-hidden="true">
          {/* Starts again with every key, so the cursor stays solid while typing. */}
          <span style={{ transform: `translateX(${-caret.left}px)` }}>{value.slice(0, caret.at)}<i key={caret.at} /></span>
        </span>
      }
    </span>
  );
}

/* Both sides write their name in the same way. */
function TerminalName({ isBot }) {
  const guestName = useGuestName();
  return <span className="term-msg__who">$ {isBot ? 'amrit-bot' : guestName}@amrit.os &gt;</span>;
}

function TerminalMsg({ msg, onStep }) {
  const isBot = msg.from === 'bot';
  const body = typeof msg.body === 'string' && isBot ? renderMd(msg.body) : msg.body;
  return (
    <div className="term-msg" data-from={msg.from}>
      <TerminalName isBot={isBot} />
      {isBot ? <WriteOut msg={msg} onStep={onStep}>{body}</WriteOut> : <div className="term-out">{body}</div>}
    </div>
  );
}

/* A look the visitor picked with a button on the page. It holds in every open place and for the
   next visit. Without a pick it is the owner's setting, and in the admin preview a pick ends as
   soon as that setting changes. The first of `values` is the default. */
const IS_ADMIN_PREVIEW = (() => { try { return new URLSearchParams(location.search).has('adminpreview'); } catch (e) { return false; } })();
function visitorPick(key, values) {
  let value = null;
  if (!IS_ADMIN_PREVIEW) { try { value = localStorage.getItem(key); } catch (e) { /* storage off */ } }
  return {
    key, value, values, listeners: new Set(),
    set(next) { this.value = next; this.listeners.forEach((listener) => listener(next)); },
  };
}
const botLookPick = visitorPick('amritos.botLook', ['terminal', 'modern']);
const workLayoutPick = visitorPick('amritos.workLayout', ['timeline', 'folders']);
const expertiseViewPick = visitorPick('amritos.expertiseView', ['reel', 'grid', 'icons']);
function useVisitorPick(store, ownerValue) {
  const [picked, setPicked] = useState(store.value);
  useEffect(() => {
    store.listeners.add(setPicked);
    setPicked(store.value);
    return () => { store.listeners.delete(setPicked); };
  }, []);
  const shown = useRef(ownerValue);
  useEffect(() => {
    if (shown.current === ownerValue) return;
    shown.current = ownerValue;
    if (IS_ADMIN_PREVIEW) store.set(null);
  }, [ownerValue]);
  const pick = (value) => {
    if (!IS_ADMIN_PREVIEW) { try { localStorage.setItem(store.key, value); } catch (e) { /* storage off */ } }
    store.set(value);
  };
  return [store.values.find((value) => value === (picked || ownerValue)) || store.values[0], pick];
}

/* While the chat is in its terminal view, windows, cards and the menu bar have an accent outline
   (styles.css, "Neon frames"). Now and then one in view lights up for a moment: --lit goes from 0 (at rest) to 1,
   along a curve that is made up anew each time. */
const NEON_FRAMES = '.window, .exp-folder, .projects-desktop, .info-card, .menubar, .console';
function neonCurve() {
  const between = (from, to) => from + Math.random() * (to - from);
  const points = [[0, 0]]; // [ms, light]
  const to = (ms, light) => points.push([points[points.length - 1][0] + ms, light]);
  for (let left = Math.floor(Math.random() * 3); left > 0; left--) { // a loose contact
    to(between(30, 80), between(.2, .7));
    to(between(40, 160), between(0, .15));
  }
  const peak = between(.5, 1);
  to(between(50, 140), peak);
  to(between(60, 260), peak * between(.75, 1));
  to(between(220, 520), 0);
  const duration = points[points.length - 1][0];
  return { duration, keyframes: points.map(([ms, light]) => ({ '--lit': light.toFixed(3), offset: ms / duration, easing: 'ease-in-out' })) };
}
function useNeonFrames(ownerLook) {
  const [look] = useVisitorPick(botLookPick, ownerLook);
  useEffect(() => {
    document.documentElement.dataset.botLook = look;
    if (look !== 'terminal' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    let timer = 0;
    let animation = null;
    let last = null;
    const wait = () => { timer = setTimeout(light, 1500 + 8500 * Math.random() ** 1.6); }; // mostly soon, sometimes after a long pause
    const light = () => {
      const inView = document.hidden ? [] : Array.from(document.querySelectorAll(NEON_FRAMES)).filter((el) => {
        const { top, bottom, height } = el.getBoundingClientRect();
        return el !== last && height > 0 && bottom > 0 && top < window.innerHeight;
      });
      const el = inView[Math.floor(Math.random() * inView.length)];
      wait();
      if (!el) return;
      last = el;
      const { duration, keyframes } = neonCurve();
      animation = el.animate(keyframes, { duration });
    };
    wait();
    return () => { clearTimeout(timer); if (animation) animation.cancel(); };
  }, [look]);
}

function AmritBotConsole({ botIcon, botIconColor, botLook, inputRef, className }) {
  const session = useBotSession();
  const bodyRef = useRef(null);
  const thread = session ? session.thread : [];
  const thinking = session ? session.thinking : false;
  const input = session ? session.input : '';
  const setInput = session ? session.setInput : () => {};
  const sendInput = session ? session.sendInput : () => {};
  const runCommand = session ? session.runCommand : () => {};
  const setThread = session ? session.setThread : () => {};

  useEffect(() => {
    const el = bodyRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [thread, thinking]);

  const hasSession = !!session;
  useEffect(() => {
    const el = bodyRef.current;
    if (!el) return undefined;
    const watch = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting) botStage.inView.add(el); else botStage.inView.delete(el);
    });
    watch.observe(el);
    return () => { watch.disconnect(); botStage.inView.delete(el); };
  }, [hasSession]);

  const [look, pickLook] = useVisitorPick(botLookPick, botLook);
  const isTerminal = look === 'terminal';
  const otherLook = isTerminal ? 'modern' : 'terminal';
  const switchLook = () => {
    // What is on screen already is not written out again.
    thread.forEach((m) => writtenMsgs.add(m));
    pickLook(otherLook);
  };
  useEffect(() => { bodyRef.current?.scrollTo({ top: bodyRef.current.scrollHeight, behavior: 'instant' }); }, [look]);
  const follow = () => { const el = bodyRef.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'instant' }); };

  if (!session) return null;

  return (
    <div data-look={isTerminal ? 'terminal' : 'modern'} className={'console' + (className ? ' ' + className : '')} data-comment-anchor="107d543fe3-div-108-5">
      <div className="console__head">
        <span className="console__avatar">
          {isTerminal ?
            <AsciiBot /> :
            <BotAvatarIcon icon={botIcon} size={28} iconColor={botIconColor} />}
        </span>
        <div>
          <div className="console__name">amrit-bot</div>
          <div className="console__sub"><span className="console__dot" /> online · agent v1.0</div>
        </div>
        <div className="console__tools">
          <button type="button" className="console__tool" onClick={switchLook} title={`Switch to ${otherLook} view`} aria-label={`Switch to ${otherLook} view`}>
            <Icon name={isTerminal ? 'messages' : 'terminal'} size={16} />
          </button>
          <button type="button" className="console__tool" onClick={() => setThread([])} title="Clear chat" aria-label="Clear chat">
            <Icon name="clear" size={14} />
          </button>
        </div>
      </div>

      <div className="console__body" ref={bodyRef} data-comment-anchor="9ae4af3e04-div-552-7">
        {thread.map((m, i) =>
          isTerminal ? <TerminalMsg key={keyOfMsg(m)} msg={m} onStep={follow} /> :
          m.from === 'bot' ?
            <BotMsg key={i}>{typeof m.body === 'string' ? renderMd(m.body) : m.body}</BotMsg> :
            <UserMsg key={i}>{m.body}</UserMsg>
        )}
        {thinking && (isTerminal
          ? <div className="term-msg" data-from="bot"><TerminalName isBot /><span className="term-block" role="img" aria-label="Thinking" /></div>
          : <BotMsg typing />)}
      </div>

      <div className="console__chips" data-comment-anchor="e4fa8aa953-div-515-7">
        {QUICK_PROMPTS.map((p) =>
          <button
            key={p.id}
            className="console__chip"
            onClick={() => runCommand(p.id)}>
            /{p.label}
          </button>
        )}
      </div>

      <form
        className="console__input"
        onSubmit={(e) => { e.preventDefault(); sendInput(); }}>
        <span className="console__prompt">{isTerminal ? '$' : '›'}</span>
        {isTerminal
          ? <TerminalInput inputRef={inputRef} placeholder="ask amrit-bot anything..." aria-label="Message to amrit-bot"
              autoComplete="off" autoCapitalize="none" spellCheck={false} value={input} onChange={(e) => setInput(e.target.value)} />
          : <input
              ref={inputRef}
              type="text"
              placeholder="ask amrit-bot anything..."
              value={input}
              onChange={(e) => setInput(e.target.value)} />}
        <button type="submit" className="console__send" aria-label="Send">
          <Icon name="send" size={14} />
        </button>
      </form>
    </div>);
}

function BotPanel({ open, anchorRef, botIcon, botIconColor, botLook, onClose, inputRef }) {
  const [pos, setPos] = useState(null);
  const popoutRef = useRef(null);

  const updatePos = useCallback(() => {
    const btn = anchorRef && anchorRef.current;
    if (!btn) return;
    const r = btn.getBoundingClientRect();
    setPos({ top: r.bottom + 20 });
  }, [anchorRef]);

  useEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    updatePos();
    const root = document.querySelector('.os-root');
    window.addEventListener('resize', updatePos);
    root && root.addEventListener('scroll', updatePos, { passive: true });
    return () => {
      window.removeEventListener('resize', updatePos);
      root && root.removeEventListener('scroll', updatePos);
    };
  }, [open, updatePos]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e) => {
      const popout = popoutRef.current;
      const btn = anchorRef && anchorRef.current;
      if (popout && popout.contains(e.target)) return;
      if (btn && btn.contains(e.target)) return;
      onClose();
    };
    const t = setTimeout(() => {
      document.addEventListener('pointerdown', onPointerDown, true);
    }, 0);
    return () => {
      clearTimeout(t);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open, onClose, anchorRef]);

  if (!open || !pos) return null;

  return (
    <div
      ref={popoutRef}
      className="bot-popout"
      role="dialog"
      aria-label="amrit-bot chat"
      style={{ top: pos.top }}>
      <AmritBotConsole botIcon={botIcon} botIconColor={botIconColor} botLook={botLook} inputRef={inputRef} className="console--panel" />
    </div>);
}

/* =====================================================
   HERO
   ===================================================== */

function Hero({ botIcon, botIconColor, botLook }) {
  const h = useSiteContent().hero || {};
  const ctas = Array.isArray(h.ctas) ? h.ctas : [];
  // The text under the name ends where the name does, before its full stop.
  const intro = useRef(null);
  React.useLayoutEffect(() => {
    const box = intro.current;
    const fit = () => {
      const end = box.querySelector('.hero__name em');
      box.style.setProperty('--name-width', end.offsetLeft + end.offsetWidth + 'px');
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(box);
    if (document.fonts) document.fonts.ready.then(fit);
    return () => watch.disconnect();
  }, [h.name, h.nameEm]);
  return (
    <section id="intro" className="hero">
      <div className="hero__intro" ref={intro}>
        <div className="hero__handle" data-reveal data-reveal-type="left">{h.handle}</div>
        <h1 className="hero__name" data-reveal data-reveal-type="up" data-reveal-delay="1">
          {h.name}&nbsp;<em>{h.nameEm}</em>.
        </h1>
        <div className="hero__subtitle" data-reveal data-reveal-type="up" data-reveal-delay="1" style={{ fontFamily: "Manrope" }}>
          {h.subtitle}
        </div>
        <p className="hero__role" data-reveal data-reveal-type="up" data-reveal-delay="2" dangerouslySetInnerHTML={rt(h.role)} />
        <div className="hero__cta-row" data-reveal data-reveal-type="up" data-reveal-delay="3">
          {ctas.map((c, i) => (
            <a key={i} href={window.SHARED_SCHEMA.webAddress(c.href) || '#'} className={'btn' + (c.primary ? ' btn--primary' : '')}
              onClick={() => logEvent('cta:click', { label: c.label, href: c.href || '' })}>
              {c.label}{c.primary && <BtnArrow />}
            </a>
          ))}
        </div>
      </div>
      <div className="hero__bot" data-reveal data-reveal-type="scale" data-reveal-delay="2">
        <AmritBotConsole botIcon={botIcon} botIconColor={botIconColor} botLook={botLook} />
      </div>
    </section>);

}

/* =====================================================
   REEL — a row of slides that moves on by itself, and by hand with a swipe, a sideways
   scroll, a mouse drag, the arrow keys or `move(1)` and `move(-1)`. The row starts with a copy
   of the last slide and ends with one of the first, so that it runs in a circle; on a copy it
   jumps to the real one, which looks the same. The photos of the About window and, on phones,
   the expertise cards run in one.
   ===================================================== */
const REEL_WAIT = 5000;
const REEL_GLIDE = 720;
function useReel(count, onIndex) {
  const moveRef = useRef(() => {});
  const trackRef = useRef(null);
  const [isSeen, setIsSeen] = useState(false);
  const latest = useRef(onIndex);
  latest.current = onIndex;
  useEffect(() => {
    const track = trackRef.current;
    if (!track) return undefined;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)');
    let slot = 1; // place in the row; 0 and count + 1 are the copies
    let frame = 0, rest = 0, next = 0;
    let drag = null, isTouched = false, isHovered = false, isInView = false;
    const width = () => track.clientWidth;
    const real = (n) => ((n - 1 + count) % count) + 1;
    const report = () => latest.current(real(slot) - 1);
    const jump = (n) => { slot = n; track.scrollLeft = n * width(); };
    const plan = () => {
      clearTimeout(next);
      if (!isInView || isTouched || isHovered || drag || still.matches || document.hidden || track.matches(':focus-visible, :has(:focus-visible)')) return;
      next = setTimeout(() => glide(slot + 1), REEL_WAIT);
    };
    const stop = () => { cancelAnimationFrame(frame); frame = 0; };
    const settle = () => {
      jump(real(slot));
      track.style.scrollSnapType = '';
      report();
      plan();
    };
    const glide = (n) => {
      stop();
      clearTimeout(next);
      slot = Math.max(0, Math.min(count + 1, n));
      report();
      if (still.matches) { settle(); return; }
      const from = track.scrollLeft, way = slot * width() - from, begin = performance.now();
      track.style.scrollSnapType = 'none';
      const step = (now) => {
        const t = Math.min(1, Math.max(0, (now - begin) / REEL_GLIDE));
        track.scrollLeft = from + way * (1 - Math.pow(1 - t, 4));
        if (t < 1) { frame = requestAnimationFrame(step); return; }
        frame = 0;
        settle();
      };
      frame = requestAnimationFrame(step);
    };

    // Swipes and sideways scrolling are the browser's own; this follows them.
    const onScroll = () => {
      if (frame || drag) return;
      clearTimeout(next);
      const at = Math.round(track.scrollLeft / (width() || 1));
      if (at !== slot) { slot = at; report(); }
      clearTimeout(rest);
      rest = setTimeout(() => { if (!isTouched && !drag && !frame) settle(); }, 140);
    };
    const onTouchStart = () => { isTouched = true; stop(); track.style.scrollSnapType = ''; clearTimeout(next); };
    const onTouchEnd = () => { isTouched = false; onScroll(); };

    const onDown = (e) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      stop();
      clearTimeout(next);
      clearTimeout(rest);
      drag = { id: e.pointerId, x: e.clientX, from: track.scrollLeft, slot, last: e.clientX, time: e.timeStamp, speed: 0 };
    };
    const onMove = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      if (!track.dataset.dragging) { // a click on a slide is not a drag
        if (Math.abs(e.clientX - drag.x) < 6) return;
        track.setPointerCapture(e.pointerId);
        track.style.scrollSnapType = 'none';
        track.dataset.dragging = 'true';
      }
      const passed = Math.max(1, e.timeStamp - drag.time);
      drag.speed = (e.clientX - drag.last) / passed;
      drag.last = e.clientX;
      drag.time = e.timeStamp;
      track.scrollLeft = drag.from - (e.clientX - drag.x);
    };
    const onUp = (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const { x, last, speed, slot: from } = drag;
      drag = null;
      if (!track.dataset.dragging) { plan(); return; }
      delete track.dataset.dragging;
      const moved = last - x;
      const isFar = Math.abs(moved) > width() * .18 || (Math.abs(speed) > .4 && Math.abs(moved) > 12);
      glide(isFar ? from - Math.sign(moved) : from);
    };
    const onKey = (e) => {
      const way = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!way || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      moveRef.current(way);
    };
    moveRef.current = (way) => {
      if (frame) { stop(); jump(real(slot)); }
      glide(slot + way);
    };
    const onEnter = (e) => { if (e.pointerType === 'mouse') { isHovered = true; clearTimeout(next); } };
    const onLeave = () => {
      isHovered = false;
      if (drag && !track.dataset.dragging) drag = null; // pressed, but left before it became a drag
      plan();
    };

    const watch = window.IntersectionObserver && new IntersectionObserver(([entry]) => {
      isInView = entry.isIntersecting;
      if (isInView) setIsSeen(true);
      plan();
    }, { threshold: .4 });
    if (watch) watch.observe(track); else setIsSeen(true);
    // The first call sets the starting place, later ones keep it when the width changes.
    const size = window.ResizeObserver && new ResizeObserver(() => { if (!drag) { stop(); jump(real(slot)); } });
    if (size) size.observe(track); else jump(1);
    const on = [['scroll', onScroll], ['touchstart', onTouchStart], ['touchend', onTouchEnd], ['touchcancel', onTouchEnd],
      ['pointerdown', onDown], ['pointermove', onMove], ['pointerup', onUp], ['pointercancel', onUp],
      ['pointerenter', onEnter], ['pointerleave', onLeave], ['keydown', onKey], ['focus', plan], ['blur', plan]];
    on.forEach(([name, run]) => track.addEventListener(name, run, { passive: name !== 'keydown' }));
    document.addEventListener('visibilitychange', plan);
    latest.current(0);
    return () => {
      stop();
      clearTimeout(rest);
      clearTimeout(next);
      if (watch) watch.disconnect();
      if (size) size.disconnect();
      on.forEach(([name, run]) => track.removeEventListener(name, run));
      document.removeEventListener('visibilitychange', plan);
    };
  }, [count]);
  return { trackRef, isSeen, move: (way) => moveRef.current(way) };
}

function PhotoReel({ photos, onIndex }) {
  const count = photos.length;
  const { trackRef, isSeen } = useReel(count, onIndex);
  const row = [photos[count - 1], ...photos, photos[0]];
  return (
    <div className="reel" ref={trackRef} tabIndex={0} role="group" aria-roledescription="carousel"
      aria-label={`${count} photos of Amrit Dash. Swipe, drag or use the arrow keys.`}>
      {row.map((photo, i) => {
        const isCopy = i === 0 || i === count + 1;
        // The other photos load once the window is in view.
        return (
          <div className="reel__slide" key={i} aria-hidden={isCopy || undefined}>
            {(i === 1 || isSeen) &&
              <img src={photo.src} alt={isCopy ? '' : `Amrit Dash, photo ${i} of ${count}`} draggable={false}
                loading={i === 1 ? 'lazy' : undefined} decoding="async" fetchpriority="low" />}
          </div>
        );
      })}
    </div>
  );
}

/* =====================================================
   ABOUT WINDOW
   ===================================================== */

function AboutWindow({ cvUrl, cvVariant, cvFileName }) {
  const a = useSiteContent().about || {};
  const meta = Array.isArray(a.meta) ? a.meta : [];
  const impact = Array.isArray(a.impact) ? a.impact : [];
  const stats = window.SHARED_SCHEMA.aboutStats(a);
  const photoStamp = String(
    a.photoStamp
    || (window.PORTFOLIO_DEFAULTS && window.PORTFOLIO_DEFAULTS.about && window.PORTFOLIO_DEFAULTS.about.photoStamp)
    || ''
  ).trim();
  const photos = window.SHARED_SCHEMA.aboutPhotos({ ...a, photoStamp });
  const [photoAt, setPhotoAt] = useState(0);
  const stamp = (photos[photoAt] || photos[0] || { stamp: photoStamp }).stamp;
  return (
    <section id="about" className="section">
      <div className="section__label" data-reveal data-reveal-type="left">/ABOUT.ME</div>
      <div className="window" data-reveal data-reveal-type="window">
        <div className="window__titlebar">
          <div className="window__lights"><span /><span /><span /></div>
          <div className="window__title">~/about/amrit.dash - readme.md</div>
          <div className="window__meta">88×42</div>
        </div>
        <div className="window__body">
          <div className="about-grid">
            <div>
              <div className="about-photo-stack" data-reveal data-reveal-type="scale">
                {photoStamp ? (
                  <div className="about-stamp-header">
                    <span className="about-stamp-label">
                      <span className="about-stamp-label__bracket" aria-hidden="true">[</span>
                      {stamp}
                      <span className="about-stamp-label__bracket" aria-hidden="true">]</span>
                    </span>
                    <span className="about-stamp-rule" aria-hidden="true" />
                  </div>
                ) : null}
                <div className="about-photo">
                  {/* Below the fold on every viewport — the LCP element is the hero
                      role line, not this. Eager-loading it put ~1 MB on the critical
                      path. .about-photo pins aspect-ratio 4/5 so lazy costs no CLS. */}
                  {photos.length > 1
                    ? <PhotoReel photos={photos} onIndex={setPhotoAt} />
                    : <img src={photos.length ? photos[0].src : 'assets/about-photo.jpg'} alt="Amrit Dash"
                        loading="lazy" decoding="async" fetchpriority="low" />}
                </div>
              </div>
              <div className="about-meta" data-reveal data-reveal-delay="1">
                {meta.map((m, i) => <span key={i}><b>{m.label}</b> {m.value}</span>)}
              </div>
            </div>
            <div className="about-text">
              <h2 data-reveal data-reveal-type="up" dangerouslySetInnerHTML={rt(a.heading)} />
              <p data-reveal data-reveal-type="up" data-reveal-delay="1" dangerouslySetInnerHTML={rt(a.intro)} />
              <ul className="about-impact" data-reveal data-reveal-type="up" data-reveal-delay="2">
                {impact.map((m, i) => <li key={i}><b>{m.label}</b> <span dangerouslySetInnerHTML={rt(m.html)} /></li>)}
              </ul>
              {stats.length > 0 &&
                <dl className="about-stats" data-reveal data-reveal-type="up" data-reveal-delay="3">
                  {stats.map((s, i) => <div key={i}><dt>{s.label}</dt><dd>{s.value}</dd></div>)}
                </dl>}
              <div className="hero__cta-row" data-reveal data-reveal-type="up" data-reveal-delay="3">
                <CvButton url={cvUrl} variant={cvVariant} fileName={cvFileName} />
                <a href="https://about.me/amritdash" target="_blank" rel="noreferrer" className="btn">About.me <BtnArrow /></a>
              </div>
            </div>
          </div>
        </div>
      </div>
    </section>);

}

/* =====================================================
   EXPERTISE
   ===================================================== */

/* The chosen skills, shared by the expertise cards and the pills above the folders. */
function useSkillFilter() {
  const [skills, setSkills] = useState([]);
  useEffect(() => {
    const onFilter = (e) => setSkills(e.detail);
    window.addEventListener('skill-filter', onFilter);
    return () => window.removeEventListener('skill-filter', onFilter);
  }, []);
  const choose = (next) => window.dispatchEvent(new CustomEvent('skill-filter', { detail: next }));
  return [skills, choose];
}

/* Opens a list that phones show shortened. Wider screens show all of it and no button. */
function ShowMore({ isOpen, more, onToggle }) {
  return (
    <button type="button" className="show-more" aria-expanded={isOpen} onClick={onToggle}>
      {isOpen ? 'Show less' : more}<span className="show-more__arrow" aria-hidden="true" />
    </button>
  );
}

/* The cards on phones: one at a time, with a button on each side. */
function ExpertiseReel({ count, slide }) {
  const [at, setAt] = useState(0);
  const { trackRef, move } = useReel(count, setAt);
  const row = [count - 1, ...Array(count).keys(), 0];
  return (
    <div className="expertise-reel" role="group" aria-roledescription="carousel" aria-label="Expertise">
      <button type="button" className="expertise-reel__go" onClick={() => move(-1)} aria-label="Previous"><span /></button>
      <div className="reel" ref={trackRef}>
        {row.map((n, i) => {
          const isCopy = i === 0 || i === count + 1;
          return <div className="reel__slide" key={i} aria-hidden={isCopy || undefined}>{slide(n, i - 1 !== at)}</div>;
        })}
      </div>
      <button type="button" className="expertise-reel__go" data-next onClick={() => move(1)} aria-label="Next"><span /></button>
      <div className="expertise-reel__place" aria-hidden="true">{Array.from({ length: count }, (_, i) => <i key={i} data-on={i === at || undefined} />)}</div>
    </div>
  );
}

function ExpertiseWindow() {
  const EXPERTISE = useSiteContent().expertise || [];
  const [skills, setSkills] = useSkillFilter();
  const [isLong, setIsLong] = useState(false); // the grid on phones starts with the first 4 (styles.css)
  // Phones have three views; wider screens always show all cards.
  const isPhone = useMaxWidth(540);
  const [picked, pickView] = useVisitorPick(expertiseViewPick, 'reel');
  const view = !isPhone ? undefined : picked === 'reel' && EXPERTISE.length < 2 ? 'grid' : picked;
  const nextView = { reel: 'grid', grid: 'icons', icons: 'reel' }[view];
  const nextLabel = { reel: 'Show one at a time', grid: 'Show as a grid', icons: 'Show only the icons' }[nextView];

  // A card shows only its own projects; the pills above the folders combine several.
  const handleClick = (icon) => {
    const next = skills.length === 1 && skills[0] === icon ? null : icon;
    setSkills(next ? [next] : []);
    if (next) {
      const root = document.querySelector('.os-root');
      const projects = document.getElementById('projects');
      if (root && projects) {
        setTimeout(() => root.scrollTo({ top: projects.offsetTop - 80, behavior: 'smooth' }), 120);
      }
    }
  };

  // `isAside`: a card of the carousel that is not in view.
  const card = (e, i, isAside) => {
    const isActive = skills.includes(e.icon);
    const reveal = view ? {} : { 'data-reveal': true, 'data-reveal-type': 'up', 'data-reveal-delay': Math.min(i, 5) };
    return (
      <button
        type="button"
        key={e.num}
        className="expertise-card"
        {...reveal}
        data-active={isActive}
        onClick={() => handleClick(e.icon)}
        tabIndex={isAside ? -1 : undefined}
        aria-pressed={isActive}
        aria-label={view === 'icons' ? e.title : undefined}
        title={isActive ? 'Click again to clear filter' : 'Filter projects by ' + e.title}>
        <div className="expertise-card__part">
          <div className="expertise-card__icon"><Icon name={e.icon} size={30} /></div>
          <div className="expertise-card__num">MOD_{e.num}</div>
        </div>
        {view !== 'icons' &&
          <div className="expertise-card__part">
            <div className="expertise-card__title">{e.title}</div>
            {view !== 'grid' && <div className="expertise-card__sub">{e.sub}</div>}
          </div>}
      </button>);
  };

  return (
    <section id="expertise" className="section" style={{ paddingTop: '40px' }}>
      <div className="section__label" data-reveal data-reveal-type="left">/EXPERTISE.SYS</div>
      <div className="window" data-reveal data-reveal-type="window">
        <div className="window__titlebar">
          <div className="window__lights"><span /><span /><span /></div>
          <div className="window__title">~/system/expertise<span className="meta-hint"> - installed_modules.list</span></div>
          <div className="window__meta">{EXPERTISE.length.toString().padStart(2, '0')} modules<span className="meta-hint"> · click to filter</span></div>
          {view &&
            <button type="button" className="window__tool" onClick={() => pickView(nextView)} title={nextLabel} aria-label={nextLabel}>
              <Icon name={`view-${nextView}`} size={18} />
            </button>}
        </div>
        <div className="window__body" data-comment-anchor="fe2f9673c1-div-233-9">
          {view === 'reel'
            ? <ExpertiseReel count={EXPERTISE.length} slide={(i, isAside) => card(EXPERTISE[i], i, isAside)} />
            : <div className="expertise-grid" key={view || 'wide'} data-view={view} data-short={(view === 'grid' && !isLong) || undefined}>{EXPERTISE.map((e, i) => card(e, i))}</div>}
          {view === 'grid' && EXPERTISE.length > 4 &&
            <ShowMore isOpen={isLong} more={`Show all ${EXPERTISE.length}`} onToggle={() => setIsLong(!isLong)} />
          }
        </div>
      </div>
    </section>);

}

/* =====================================================
   EXPERIENCE FOLDER (tabs)
   ===================================================== */

const initialsOf = (name) => String(name || '').split(/[^\p{L}\p{N}]+/u).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase() || '?';

/* The logo on an old TV. `state`: 'off' before the visitor gets here, 'tuning' while the
   set warms up and finds the channel, 'on' after that. `run` restarts the tuning. */
function CrtLogo({ src, name, isWide, channel, state, run, onTuned, onClick }) {
  const [broken, setBroken] = useState(null);
  const picture = src && broken !== src
    ? <img src={src} alt="" onError={() => setBroken(src)} />
    : <span className="crt__name">{initialsOf(name)}</span>;
  return (
    <div className="crt" data-wide={isWide || undefined} role="img" aria-label={`${name} logo`} onClick={onClick}>
      <div className="crt__screen" key={run} data-state={state}
        onAnimationEnd={(e) => { if (e.animationName === 'crt-end') onTuned(); }}>
        <div className="crt__picture">{picture}</div>
        {state === 'tuning' && <>
          <div className="crt__picture crt__tear" aria-hidden="true">{picture}</div>
          <div className="crt__picture crt__tear crt__tear--2" aria-hidden="true">{picture}</div>
          <div className="crt__static" />
          <div className="crt__band" />
          <div className="crt__channel" aria-hidden="true">CH {String(channel).padStart(2, '0')}</div>
          <div className="crt__shutter" />
          <div className="crt__beam" />
        </>}
        <div className="crt__glass" />
      </div>
    </div>
  );
}

/* Line drawings on a 64 grid. `tube` is the sign, `spark` the small part that has a mind of its own. */
const NEON_SIGNS = {
  trophy: {
    tube: ['M20 10h24v14c0 9-5 15-12 15s-12-6-12-15z', 'M20 15h-8c0 9 3 14 9.500 15', 'M44 15h8c0 9-3 14-9.500 15', 'M32 39v8', 'M23 54c0-4 4-7 9-7s9 3 9 7z'],
    spark: ['M32 16l2 4.200 4.600.600-3.400 3.200.900 4.600-4.100-2.300-4.100 2.300.900-4.600-3.400-3.200 4.600-.600z'],
  },
  certificate: {
    tube: ['M35 44H12a4 4 0 0 1-4-4V14a4 4 0 0 1 4-4h40a4 4 0 0 1 4 4v18', 'M17 20h22', 'M17 27h15', 'M17 34h9'],
    spark: ['M46 32a8 8 0 1 0 0 16 8 8 0 0 0 0-16z', 'M41 47l-2 11 7-4 7 4-2-11'],
  },
  cap: {
    tube: ['M5 25l27-12 27 12-27 12z', 'M17 31v13c0 4 7 8 15 8s15-4 15-8V31'],
    spark: ['M56 27v15', 'M56 42l-3 9h6z'],
  },
  school: {
    tube: ['M20 32H8v22', 'M44 32h12v22', 'M20 54V25l12-9 12 9v29', 'M4 54h56', 'M27 54V43h10v11'],
    spark: ['M32 16V5h10l-3 3.500 3 3.500H32', 'M32 28a3.500 3.500 0 1 0 0 7 3.500 3.500 0 0 0 0-7z'],
  },
  mask: {
    tube: ['M9 13c7 3 15 4.500 23 4.500S48 16 55 13v19c0 13-10 22-23 27C19 54 9 45 9 32z', 'M19 39h26c-1 8-7 12-13 12s-12-4-13-12z'],
    spark: ['M17 30c2-5 9-5 11 0', 'M36 30c2-5 9-5 11 0'],
  },
  mic: {
    tube: ['M20 22v-5a12 12 0 0 1 24 0v5z', 'M18.500 22h27v5.500h-27z', 'M22 27.500l3 27a4 4 0 0 0 4 3.500h6a4 4 0 0 0 4-3.500l3-27', 'M25 9.500L37.500 22', 'M39 9.500L26.500 22'],
    spark: ['M32 35v7'],
  },
  wand: {
    tube: ['M8 50l29-29 6 6-29 29z', 'M30 28l6 6'],
    spark: ['M50 5l2 6 6 2-6 2-2 6-2-6-6-2 6-2z', 'M24 7v8M20 11h8', 'M54 33v8M50 37h8'],
  },
};

/* A neon sign with a loose contact: after a random while it flickers a random number of times. */
function NeonSign({ name }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    if (!window.IntersectionObserver || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return undefined;
    const between = (from, to) => from + Math.random() * (to - from);
    let timer = 0;
    const show = (part, light) => { el.dataset.lit = light; el.dataset.part = part; };
    const wait = () => { show('all', 'on'); timer = setTimeout(flicker, between(3000, 14000)); };
    const flicker = () => {
      const part = Math.random() < .35 ? 'spark' : 'all';
      const steps = [];
      for (let left = 1 + Math.floor(Math.random() * 3); left > 0; left--) {
        steps.push([Math.random() < .5 ? 'off' : 'dim', between(45, 150)], ['on', between(70, 320)]);
      }
      if (Math.random() < .25) steps.push(['off', between(350, 1100)]);
      const step = () => {
        const next = steps.shift();
        if (!next) { wait(); return; }
        show(part, next[0]);
        timer = setTimeout(step, next[1]);
      };
      step();
    };
    const seen = new IntersectionObserver(([entry]) => {
      clearTimeout(timer);
      if (entry.isIntersecting) flicker(); else show('all', 'on');
    });
    seen.observe(el);
    return () => { clearTimeout(timer); seen.disconnect(); };
  }, []);
  const sign = NEON_SIGNS[name];
  const lines = (className) => ['tube', 'spark'].map((part) =>
    <g key={part} className={`neon__${part} ${className}`}>{sign[part].map((d) => <path key={d} d={d} />)}</g>);
  return (
    <svg ref={ref} className="neon" data-sign={name} data-lit="on" data-part="all" viewBox="0 0 64 64" aria-hidden="true">
      {lines('neon__glass')}{lines('neon__glow')}{lines('neon__core')}
    </svg>
  );
}

/* The photo of a certificate or an award. */
/* Keyboard focus for a window over the page: it moves in, Tab stays inside, and on closing it
   goes back. `getOpener`: what gets it back, if not the element that had it. */
function useDialogFocus(box, getOpener) {
  const back = useRef(getOpener);
  back.current = getOpener;
  useEffect(() => {
    const opener = document.activeElement;
    const onKey = (e) => {
      if (e.key !== 'Tab' || !box.current) return;
      const stops = Array.from(box.current.querySelectorAll('a[href], button:not(:disabled), input, select, textarea'))
        .filter((el) => el.getClientRects().length > 0);
      const [first, last] = [stops[0], stops[stops.length - 1]];
      const now = document.activeElement;
      const isInside = box.current.contains(now) && now !== box.current;
      if (first && isInside && now !== (e.shiftKey ? first : last)) return;
      e.preventDefault();
      if (first) (e.shiftKey ? last : first).focus();
    };
    document.addEventListener('keydown', onKey);
    box.current.focus({ preventScroll: true });
    return () => {
      document.removeEventListener('keydown', onKey);
      const target = (back.current && back.current()) || opener;
      if (target && target.focus) target.focus({ preventScroll: true });
    };
  }, []);
}

/* The photos of one card line. Several are a row that goes by swipe, the arrows or the arrow keys. */
function PhotoModal({ item, onClose }) {
  const { images, photoLinks, photoTitles, otherLinks } = item;
  const box = useRef(null);
  const track = useRef(null);
  const target = useRef(0); // where the row is heading, ahead of `at` while it moves
  const [at, setAt] = useState(0);
  useDialogFocus(box);
  const go = (way) => {
    const row = track.current;
    if (!row) return;
    target.current = (target.current + way + images.length) % images.length;
    const isStill = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    row.scrollTo({ left: target.current * row.clientWidth, behavior: isStill ? 'auto' : 'smooth' });
  };
  const rest = useRef(0);
  const onScroll = (e) => {
    const row = e.currentTarget;
    const now = Math.round(row.scrollLeft / (row.clientWidth || 1));
    setAt(now);
    clearTimeout(rest.current);
    rest.current = setTimeout(() => { target.current = now; }, 140);
  };
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') onClose();
      const way = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (!way || images.length < 2 || e.altKey || e.ctrlKey || e.metaKey) return;
      e.preventDefault();
      go(way);
    };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      clearTimeout(rest.current);
      document.body.style.overflow = '';
    };
  }, []);
  const name = item.text.replace(/<[^>]*>/g, '');
  const isMany = images.length > 1;
  const own = photoLinks[at]; // the link of the photo in view
  const links = own ? [own, ...otherLinks] : otherLinks;
  const hasBar = isMany || photoLinks.some(Boolean) || photoTitles.some(Boolean) || otherLinks.length > 0;
  const altOf = (i) => photoTitles[i] || (isMany ? `${name}, photo ${i + 1} of ${images.length}` : name);
  return (
    <div className="project-modal-bg" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="photo-modal window" data-many={isMany || undefined} role="dialog" aria-modal="true" aria-label={name} tabIndex={-1} ref={box}>
        <div className="window__titlebar">
          <div className="window__lights"><span style={{ cursor: 'pointer' }} onClick={onClose} title="close" /><span /><span /></div>
          <div className="window__title">{name}</div>
          <button className="photo-modal__close" onClick={onClose} aria-label="Close" title="Close"><Icon name="close" size={16} /></button>
        </div>
        {isMany
          ? <div className="photo-modal__track" ref={track} onScroll={onScroll} tabIndex={-1}>
              {images.map((src, i) => <div key={src} className="photo-modal__slide" aria-hidden={i !== at}><img src={src} alt={altOf(i)} /></div>)}
            </div>
          : <div className="photo-modal__body"><img src={images[0]} alt={altOf(0)} /></div>}
        {hasBar &&
          <div className="photo-modal__bar">
            {isMany &&
              <div className="photo-modal__nav">
                <button type="button" className="photo-modal__step" onClick={() => go(-1)} aria-label="Previous photo"><Icon name="arrow-left" size={16} /></button>
                <span aria-live="polite">{at + 1} / {images.length}</span>
                <button type="button" className="photo-modal__step" onClick={() => go(1)} aria-label="Next photo"><Icon name="arrow-right" size={16} /></button>
              </div>}
            <span className="photo-modal__title" aria-live="polite">{photoTitles[at]}</span>
            {links.map(({ href, label }) =>
              <a key={href} className="photo-modal__step photo-modal__step--link" href={href} target="_blank" rel="noreferrer"
                title={`Open ${label}`} aria-label={`Open ${label}: ${name}`} onClick={() => logEvent('link:click', { label: name, href })}><Icon name="out" size={16} /></a>)}
          </div>
        }
      </div>
    </div>
  );
}

/* A line of a list card: the text on the left, its note at the other end of a dotted line.
   The first one (`isLead`) is the title of the card. */
function CardItem({ item, onPhoto, isLead }) {
  const name = item.text.replace(/<[^>]*>/g, '');
  // "Levels 1-4" stays on one line.
  const line = (value) => rt(value.replace(/(\d)[-–](\d)/g, '$1\u2060-\u2060$2'));
  const Text = isLead ? 'h3' : 'span';
  const { images, links } = item;
  const text = <span dangerouslySetInnerHTML={line(item.text)} />;
  const seePhotos = images.length > 1 ? `See the ${images.length} photos` : 'See the photo';
  // One button: with photos it opens the window, where each photo has its link. Only a link opens at once.
  const linkProps = ({ href, label }) => ({
    href, target: '_blank', rel: 'noreferrer', title: links.length > 1 ? `Open ${label}` : 'Open the link', onClick: () => logEvent('link:click', { label: name, href }),
  });
  return (
    <>
      <Text className="info-item__main">
        {images.length > 0
          // A link, not a button: only a link breaks with the text, so that the icon stays at the last word.
          ? <a className="info-item__open" href={images[0]} role="button" onClick={(e) => { e.preventDefault(); onPhoto(); }} onKeyDown={(e) => { if (e.key === ' ') { e.preventDefault(); onPhoto(); } }} title={seePhotos}>{text}</a>
          : links.length > 0 ? <a className="info-item__open" {...linkProps(links[0])}>{text}</a> : text}
        {images.length > 0 &&
          <span className="info-item__links">{'\u00a0'}<button type="button" className="info-item__go" data-count={images.length > 1 || undefined} onClick={onPhoto} aria-label={`${seePhotos}: ${name}`} title={seePhotos}><Icon name="image" size={13} />{images.length > 1 && images.length}</button></span>}
        {images.length === 0 && links.map((link) =>
          <span key={link.href} className="info-item__links">{'\u00a0'}<a className="info-item__go" aria-label={`Open ${link.label}: ${name}`} {...linkProps(link)}><Icon name="out" size={13} /></a></span>)}
      </Text>
      {item.note && <small className={isLead ? 'info-card__sub' : 'info-item__note'} dangerouslySetInnerHTML={line(item.note)} />}
    </>
  );
}

/* Education, achievements, certifications, off-duty */
function InfoCards() {
  const cards = useSiteContent().cards || [];
  const [photo, setPhoto] = useState(null);
  return (
    <>
      <div className="dual-col">
        {cards.map((c, i) => {
          const { lead, items, sign, side, points } = window.SHARED_SCHEMA.cardView(c);
          const scores = Array.isArray(c.scores) ? c.scores : [];
          const scoreRow = scores.length > 0 &&
            <div className="score-row">{scores.map((s, k) => <span key={k}><b>{s.label}</b> {s.value}</span>)}</div>;
          return (
            <div key={c.id || i} className="info-card" data-sign-side={side} data-list={!lead ? undefined : c.id === 'certifications' ? 'ticks' : 'stars'} data-reveal data-reveal-type="up" data-reveal-delay={String(i + 1)}>
              <div className="info-card__head"><span>{c.eyebrow}</span><b>{c.meta}</b></div>
              {lead &&
                <div className="info-point__head">
                  {sign && <NeonSign name={sign} />}
                  <div><CardItem isLead item={lead} onPhoto={() => setPhoto(lead)} /></div>
                </div>}
              {points.map((p, k) =>
                <div key={k} className="info-point">
                  <div className="info-point__head">
                    {p.sign && <NeonSign name={p.sign} />}
                    <div>
                      {p.title && <h3>{p.title}</h3>}
                      {p.sub && <div className="info-card__sub">{p.sub}</div>}
                    </div>
                  </div>
                  {p.body && <p dangerouslySetInnerHTML={rt(p.body)} />}
                  {k === 0 && scoreRow}
                </div>
              )}
              {items.length > 0 &&
                <ul className="info-list">
                  {items.map((item, k) => <li key={k}><CardItem item={item} onPhoto={() => setPhoto(item)} /></li>)}
                </ul>}
              {!points.length && scoreRow}
            </div>
          );
        })}
      </div>
      {photo && <PhotoModal item={photo} onClose={() => setPhoto(null)} />}
    </>
  );
}

/* The roles inside one company on a phone: a button that opens the list below it. */
function RolePick({ roles, current, present, label, onPick }) {
  const [isOpen, setIsOpen] = useState(false);
  const box = useRef(null);
  const close = () => { setIsOpen(false); box.current.querySelector('.exp-pick__button').focus({ preventScroll: true }); };
  useEffect(() => {
    if (!isOpen) return undefined;
    box.current.querySelector('[aria-pressed="true"]').focus({ preventScroll: true });
    const onDown = (e) => { if (!box.current.contains(e.target)) setIsOpen(false); };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [isOpen]);
  const onKey = (e) => {
    if (!isOpen) return;
    if (e.key === 'Escape') { close(); return; }
    const way = { ArrowDown: 1, ArrowUp: -1 }[e.key];
    if (!way) return;
    e.preventDefault();
    const options = Array.from(box.current.querySelectorAll('.exp-pick__option'));
    options[(options.indexOf(document.activeElement) + way + options.length) % options.length].focus();
  };
  const onBlur = (e) => { if (e.relatedTarget && !box.current.contains(e.relatedTarget)) setIsOpen(false); };
  const { parseSubRoleDate, formatSubRoleDate } = window.SHARED_SCHEMA;
  return (
    <div className="exp-pick" ref={box} data-open={isOpen || undefined} onKeyDown={onKey} onBlur={onBlur}>
      <button type="button" className="exp-pick__button" aria-expanded={isOpen} aria-label={`${label}: ${current.name}`} onClick={() => setIsOpen(!isOpen)}>
        {current === present && <span className="exp-dot" aria-hidden="true" />}
        <span className="exp-pick__name">{current.name}</span>
        <span className="exp-pick__count" aria-hidden="true">{roles.indexOf(current) + 1}/{roles.length}</span>
        <span className="exp-pick__arrow" aria-hidden="true" />
      </button>
      {isOpen &&
        <div className="exp-pick__list" role="group" aria-label={label}>
          {roles.map((r) =>
            <button key={r.id} type="button" className="exp-pick__option" aria-pressed={r === current} onClick={() => { onPick(r.id); close(); }}>
              {r === present && <span className="exp-dot" role="img" aria-label="Present role" />}
              <span className="exp-pick__name">{r.name}</span>
              <span className="exp-pick__date">{formatSubRoleDate(parseSubRoleDate(r.date))}</span>
            </button>
          )}
        </div>
      }
    </div>
  );
}

/* ---------- The timeline ----------
   The companies, drawn to scale by their months (careerTimeline in shared-schema.js): the whole
   folder on a phone, its sidebar on wide screens. Past the oldest one
   "Show more" jumps back in time inside the same box, four times; the last jump is the Big Bang,
   which starts the whole page again (App listens for `amritos:big-bang`). */
// `length` in pixels and `ms`: each jump is longer than the one before. `tick`: the marks on the line stay
// further apart than they move in a frame, else they seem to stand still. `passing`: [year, what happened].
const ERAS = [
  { id: 'born', year: 2000, mark: '2000', date: '26 January 2000', title: 'Amrit is born', text: 'Version 1.0. No documentation.', more: 'Show more', length: 1500, ms: 2800, tick: 38,
    passing: [[2016, 'TikTok launches'], [2007, 'The first iPhone'], [2001, 'Wikipedia starts']] },
  { id: 'christ', year: 0, mark: '1\u00a0BC', date: '25 December, 1 BC', title: 'Jesus Christ is born', text: 'The calendar starts counting around here, give or take a few years.', more: 'Go further back', skipped: '2,000 years', length: 3600, ms: 4600, tick: 56,
    passing: [[1969, 'Moon landing'], [1903, 'First powered flight'], [1440, 'Printing press'], [1066, 'Battle of Hastings'], [476, 'Rome falls'], [79, 'Vesuvius erupts']] },
  { id: 'trex', year: -67e6 + 1, mark: '67M', date: '14 Rawruary, 67,000,000 BC', title: 'Tiny the T-Rex is born', text: 'Big plans. Short arms.', more: 'Go way further back', skipped: '67 million years', length: 8000, ms: 7000, tick: 84,
    passing: [[-2560, 'Pyramids of Giza'], [-9700, 'The ice age ends'], [-40000, 'Cave paintings'], [-3e5, 'First modern humans'], [-33e5, 'First stone tools'], [-2e7, 'Apes, everywhere'], [-66e6, 'The asteroid']] },
  { id: 'bang', year: -13.8e9 + 1, mark: '13.8B BC', title: 'Big Bang', more: 'Go all the way back', skipped: '13.7 billion years', length: 14000, ms: 9600, tick: 110,
    passing: [[-15e7, 'First flowers, soon'], [-23e7, 'First dinosaurs'], [-54e7, 'Animals get eyes'], [-15e8, 'Single cells only'], [-37e8, 'First life'], [-454e7, 'Earth forms'], [-136e8, 'First stars']] },
];
const GAP_PX = 76; // length of a finished jump: .tl__gap in styles.css
const CRUNCH_MS = 1100;

// How far a jump is after the share `t` of its time: it gathers speed, holds it, and takes longer to stop.
const GATHER = .28;
const SLOW = .42;
function cruise(t) {
  const ramp = (s) => s ** 3 - s ** 4 / 2;
  const all = 1 - GATHER / 2 - SLOW / 2;
  if (t < GATHER) return GATHER * ramp(t / GATHER) / all;
  if (t > 1 - SLOW) return 1 - SLOW * ramp((1 - t) / SLOW) / all;
  return (GATHER / 2 + t - GATHER) / all;
}

const PIXELS = {
  trex: [
    '...........########..', '..........##.#######.', '..........##########.', '..........##########.', '..........#####......',
    '..........#####......', '#........#####.......', '#......#######.......', '##....##########.....', '###..#########.#.....',
    '##############.......', '.############........', '..###########........', '...#########.........', '....#######..........',
  ],
  legsA: ['.....###.##..........', '.....##...#..........', '.....#....##.........', '.....##..............'],
  legsB: ['.....###.##..........', '......##..#..........', '......##..#..........', '..........##.........'],
  cake: ['...#########...', '...#########...', '...#.##.##.#...', '.#############.', '.#############.', '.##.###.###.##.', '.#############.', '###############'],
};
const pixelPath = (rows, top = 0) => rows.map((row, y) =>
  [...row].map((c, x) => (c === '#' ? `M${x} ${y + top}h1v1h-1z` : '')).join('')).join('');

/* What the T-Rex walks past, in pixels of half a unit that stand on the line at y 19. A strip repeats
   every 48 units and is long enough for the widest card. */
const PLANTS = {
  tuft: ['#...#..', '.#.#..#', '.#.#.#.', '..###..'],
  blades: ['..#..', '#.#.#', '.###.'],
  sprout: ['#.#', '.#.'],
  stone: ['..###..', '.#####.', '#######'],
  pebble: ['.##.', '####'],
  fern: ['#..#..#', '.#.#.#.', '#.###.#', '.#.#.#.', '...#...', '...#...'],
  palm: ['..###.###..', '.###.#.###.', '##..###..##', '#..#.#.#..#', '.....#.....', '.....#.....', '....##.....', '....#......', '....#......', '....#......', '....#......', '...###.....'],
};
const strip = (things) => [-96, -48, 0, 48, 96, 144].map((from) => things.map(([x, name, drop = 0]) => {
  const rows = PLANTS[name];
  return rows.map((row, y) => [...row].map((c, i) => (c === '#' ? `M${from + x + i / 2} ${19 + drop + (y - rows.length) / 2}h.5v.5h-.5z` : '')).join('')).join('');
}).join('')).join('');
const GROUND = {
  far: strip([[2, 'palm'], [13, 'fern'], [21, 'stone'], [28, 'palm'], [36, 'fern'], [42, 'fern']]),
  grass: strip([[1, 'tuft'], [5, 'sprout'], [11, 'blades'], [19, 'sprout'], [22, 'tuft'], [26, 'blades'], [34, 'sprout'], [37, 'tuft'], [45, 'blades']]),
  stones: strip([[7.5, 'pebble'], [15, 'stone'], [30, 'pebble'], [41.5, 'stone'], [3, 'pebble', 2], [12, 'pebble', 2.5], [25, 'pebble', 2], [33, 'pebble', 2.5], [44, 'pebble', 2]]),
};

function EraArt({ id }) {
  if (id === 'born') {
    return (
      <div className="era-art" aria-hidden="true">
        <svg viewBox="-3 -6 21 14" shapeRendering="crispEdges">
          <path className="era-cake" d={pixelPath(PIXELS.cake)} />
          <g className="era-candle"><path d="M7 -3h1v3h-1z" /><path className="era-flame" d="M7 -5h1v2h-1z" /></g>
        </svg>
        {Array.from({ length: 14 }, (_, i) => <i key={i} className="era-bit" style={{ '--a': `${i * 25.7 - 180}deg`, '--far': `${44 + (i * 17) % 34}px`, '--late': `${(i % 4) * 40}ms` }} />)}
      </div>
    );
  }
  if (id === 'christ') {
    return (
      <div className="era-art" aria-hidden="true">
        <svg viewBox="0 0 120 70">
          <defs>
            <radialGradient id="era-halo"><stop offset="0" stopColor="currentColor" stopOpacity=".55" /><stop offset=".45" stopColor="currentColor" stopOpacity=".16" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></radialGradient>
            <linearGradient id="era-beam" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="currentColor" stopOpacity=".5" /><stop offset="1" stopColor="currentColor" stopOpacity=".32" /></linearGradient>
            <linearGradient id="era-fall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="currentColor" stopOpacity="0" /><stop offset=".6" stopColor="currentColor" stopOpacity=".3" /><stop offset="1" stopColor="currentColor" stopOpacity="0" /></linearGradient>
            <clipPath id="era-cone"><path d="M59 16h2L82 68H38z" /></clipPath>
          </defs>
          {[[12, 14], [27, 30], [40, 8], [82, 9], [97, 26], [110, 10], [16, 48], [104, 47], [30, 52], [92, 56], [5, 32], [116, 34]].map(([x, y], i) =>
            <path key={i} className="era-far-star" d={`M${x} ${y - 2.200}l.5 1.700 1.700.5-1.700.5-.5 1.700-.5-1.700-1.700-.5 1.700-.5z`} style={{ '--ms': `${1500 + (i * 370) % 1700}ms`, '--late': `${(i * 530) % 1900}ms` }} />)}
          <g className="era-light">
            <path fill="url(#era-beam)" d="M59 16h2L82 68H38z" />
            <g clipPath="url(#era-cone)">
              {[0, 1, 2].map((i) => <rect key={i} className="era-fall" x="36" y="-10" width="48" height="26" fill="url(#era-fall)" style={{ '--late': `${i * -.9}s` }} />)}
            </g>
          </g>
          <circle className="era-halo" cx="60" cy="16" r="17" fill="url(#era-halo)" />
          <path className="era-star" d="M60 0l1.900 14.100L74 16l-12.100 1.900L60 36l-1.900-18.100L46 16l12.100-1.900z" />
          <path className="era-stable" d="M46 60 60 49l14 11M50 58v10M70 58v10M34 68h52" />
        </svg>
      </div>
    );
  }
  // One round of 4 s: two roars, each with the mouth open. They are behind the head, so they come out of it.
  return (
    <div className="era-art" aria-hidden="true">
      <svg viewBox="-1 -3 38 24" shapeRendering="crispEdges">
        <path className="era-strip era-strip--far" fill="currentColor" d={GROUND.far} />
        {[0, 1].map((i) => <text key={i} className="era-roar" x="17" y="6.9" data-second={i || undefined}>RAWR</text>)}
        <g className="era-trex">
          <g className="era-body">
            <path d={pixelPath(PIXELS.trex)} />
            <path className="era-jaw" d="M14 5h4v1h-4z" />
            <path className="era-lid" d="M12 1h1v1h-1z" />
          </g>
          <path className="era-legs" d={pixelPath(PIXELS.legsA, 15)} />
          <path className="era-legs era-legs--b" d={pixelPath(PIXELS.legsB, 15)} />
          {[0, 1, 2].map((i) => <path key={i} className="era-dust" fill="currentColor" d="M6 18.5h.5v.5h-.5z" style={{ '--x': `${-1.5 - i * 1.3}px`, '--y': `${-.6 - (i % 2) * .9}px` }} />)}
        </g>
        <path className="era-ground" fill="currentColor" d="M-96 19h288v.5h-288z" />
        <path className="era-strip era-strip--stones" fill="currentColor" d={GROUND.stones} />
        <path className="era-strip era-strip--grass" fill="currentColor" d={GROUND.grass} />
      </svg>
    </div>
  );
}

/* The time right now, to the second. */
function useSecond(isPaused) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (isPaused) return undefined;
    let timer;
    const tick = () => { setNow(new Date()); timer = setTimeout(tick, 1000 - (Date.now() % 1000)); };
    tick();
    return () => clearTimeout(timer);
  }, [isPaused]);
  return now;
}

/* The hourglass. Its sand lies in cells of half a pixel: `SAND` has the ones of the top half in the
   order they empty, the surface first and its middle before its sides. The lower half is the mirror image
   and fills in the same order, so a turned glass looks like a new one. */
const GLASS = { width: 34, height: 52, neck: 26 };
const chance = (n) => { const x = Math.sin(n * 12.9898) * 43758.5453; return x - Math.floor(x); }; // 0 to 1, always the same for n
const SAND = (() => {
  // The wall is a straight line down to 12 and a curve from there to the neck (the path in Hourglass).
  const curve = (a, b, c, d, t) => a * (1 - t) ** 3 + 3 * b * (1 - t) ** 2 * t + 3 * c * (1 - t) * t ** 2 + d * t ** 3;
  const wallAt = (y) => { let t = 0; while (t < 1 && curve(12, 19, 21, 26, t) < y) t += .01; return curve(5, 5, 15.5, 15.5, t); };
  const cells = [];
  for (let y = 10; y < GLASS.neck * 2; y++) {
    const half = Math.max(.5, GLASS.width / 2 - wallAt(y / 2) - 1.3) * 2;
    for (let x = 0; x < GLASS.width * 2; x++) {
      const side = Math.abs(x + .5 - GLASS.width);
      if (side <= half) cells.push({ x, y, order: y + side * .35 + chance(x * 131 + y) * 1.6 });
    }
  }
  return cells.sort((a, b) => a.order - b.order);
})();

/* The sand of one hour: a random number of grains, about ten a second, each at its own moment. */
function drawSand(canvas, { now, total, isTurning, isStill }) {
  const pen = canvas.getContext('2d');
  const [width, height] = [canvas.width, canvas.height];
  const ms = now.getMinutes() * 60000 + now.getSeconds() * 1000 + now.getMilliseconds();
  const gone = isTurning ? SAND.length : Math.round(SAND.length * ms / 3600000);
  const solid = document.documentElement.dataset.theme === 'light' ? .75 : .45; // on light ground, faint grains get lost
  const dot = (x, y, seed) => { pen.globalAlpha = solid + (.95 - solid) * chance(seed); pen.fillRect(x, y, 1, 1); };
  pen.clearRect(0, 0, width, height);
  pen.fillStyle = getComputedStyle(canvas).color;
  SAND.forEach(({ x, y }, i) => dot(x, i < gone ? height - 1 - y : y, x * 7 + y * 13));
  if (isTurning || isStill) return;
  const floor = gone ? height - 1 - SAND[gone - 1].y : height - 11;
  const second = Math.floor(ms / 1000);
  for (let s = Math.max(0, second - 1); s <= second; s++) {
    const count = window.SHARED_SCHEMA.grainsInSecond(total, s);
    for (let i = 0; i < count; i++) {
      const seed = s * 31 + i;
      const age = ms / 1000 - s - (i + chance(seed)) / count;
      const y = GLASS.neck * 2 + 14 * age + 95 * age * age;
      if (age < 0 || y > floor) continue;
      pen.globalAlpha = .95;
      pen.fillRect(Math.round(width / 2 - 1 + (chance(seed + .5) - .5) * (1.5 + age * 7)), Math.round(y), 1, 1);
    }
  }
}

const Hourglass = React.memo(function Hourglass({ isTurning, isPaused }) {
  const canvas = useRef(null);
  React.useLayoutEffect(() => {
    const el = canvas.current;
    const isStill = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const total = 30000 + Math.floor(Math.random() * 12000); // a new number with every load and every hour
    const draw = () => drawSand(el, { now: new Date(), total, isTurning, isStill });
    draw();
    if (isTurning || isPaused) return undefined;
    if (isStill || !window.IntersectionObserver) {
      const timer = setInterval(draw, 5000);
      const theme = new MutationObserver(draw); // the sand takes the color of the theme at once
      theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
      return () => { clearInterval(timer); theme.disconnect(); };
    }
    let frame = 0;
    const step = () => { draw(); frame = requestAnimationFrame(step); };
    const seen = new IntersectionObserver((entries) => {
      cancelAnimationFrame(frame);
      if (entries[entries.length - 1].isIntersecting) step();
    });
    seen.observe(el);
    return () => { seen.disconnect(); cancelAnimationFrame(frame); };
  }, [isTurning, isPaused]);
  return (
    <span className="tl__glass" data-turning={isTurning || undefined} aria-hidden="true">
      <canvas ref={canvas} width={GLASS.width * 2} height={GLASS.height * 2} />
      <svg viewBox={`0 0 ${GLASS.width} ${GLASS.height}`}>
        <path d="M5 2V12C5 19 15.5 21 15.5 26S5 33 5 40V50M29 2V12C29 19 18.5 21 18.5 26S29 33 29 40V50M2.5 1.5H31.5M2.5 50.5H31.5" />
      </svg>
    </span>
  );
});

/* Beside "now": how long the career has run, like the uptime of a computer, and on a click the time of
   day instead. `from` is the first month, counted like careerTimeline does; without one there is only the
   time. The uptime counts up once, when it is first seen: years and months each to their own figure, in a
   place as wide as that figure, so that nothing beside them moves. Its glass runs for an hour, and the line to
   "now" for a minute: 60 dashes, one more each second. */
function TimelineClock({ from, isPaused }) {
  const now = useSecond(isPaused);
  const [isTime, setIsTime] = useState(from === null);
  const second = now.getSeconds();
  const isTurning = now.getMinutes() === 0 && second < 2;
  const total = from === null ? 0 : Math.max(0, now.getFullYear() * 12 + now.getMonth() - from);
  const [part, setPart] = useState(0); // how far the count is, 0 to 1
  const box = useRef(null);
  useEffect(() => {
    if (!window.IntersectionObserver || window.matchMedia('(prefers-reduced-motion: reduce)').matches) { setPart(1); return undefined; }
    let frame = 0;
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      const began = performance.now();
      const step = (time) => {
        const t = Math.min(1, Math.max(0, time - began) / 1800);
        setPart(1 - (1 - t) ** 3);
        if (t < 1) frame = requestAnimationFrame(step);
      };
      frame = requestAnimationFrame(step);
    }, { threshold: .6 });
    seen.observe(box.current);
    return () => { seen.disconnect(); cancelAnimationFrame(frame); };
  }, [total]);
  const figure = (end) => <span className="tl__figure" style={{ minWidth: `${String(end).length}ch` }}>{Math.round(end * part)}</span>;
  const since = from === null ? '' : `${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][from % 12]} ${Math.floor(from / 12)}`;
  const [h, m, s] = [now.getHours(), now.getMinutes(), second].map((n) => String(n).padStart(2, '0'));
  const today = now.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' }).replace(',', '');
  const label = isTime ? `Time now: ${h}:${m}, ${today}.` : `${Math.floor(total / 12)} years and ${total % 12} months of work since ${since}.`;
  const swap = isTime ? 'Show the uptime' : 'Show the time';
  return (
    <button type="button" className="tl__clock" data-face={isTime ? 'time' : 'uptime'} data-arrived={second === 0 || undefined} ref={box}
      disabled={from === null} title={from === null ? undefined : swap} aria-label={from === null ? label : `${label} ${swap}`} onClick={() => setIsTime(!isTime)}>
      {!isTime && <Hourglass isTurning={isTurning} isPaused={isPaused} />}
      <span className="tl__time">
        {isTime
          ? <span key="time" className="tl__value">{h}:{m}:<span className="tl__sec" data-beat={second % 2}>{s}</span></span>
          : <span key="uptime" className="tl__value">{figure(Math.floor(total / 12))}<i>y</i> {figure(total % 12)}<i>m</i></span>}
        <span className="tl__minute" style={{ '--second': second + 1 }} />
      </span>
      <span key={swap} className="tl__today">{isTime ? today : `uptime since ${since}`}</span>
    </button>
  );
}

/* The picture of the company. While a company with a logo per sub-role is open beside the timeline,
   it is the logo of the open sub-role (`view`). */
function TimelineLogo({ entry, view }) {
  const logo = (view && entry.logoPerRole && view.logo) || window.SHARED_SCHEMA.headerLogo(entry);
  return (
    <span className="tl__logo" aria-hidden="true">
      {logo ? <img key={logo} src={logo} alt="" /> : (entry.short || entry.company || '?').charAt(0)}
    </span>
  );
}

// Large ones are rounded, so that the figure keeps its width while it runs.
function yearText(year) {
  if (year > 0) return String(year);
  const ago = 1 - year;
  if (ago >= 1e9) return `${(ago / 1e9).toFixed(1)}B BC`;
  if (ago >= 1e6) return `${ago < 1e7 ? (ago / 1e6).toFixed(1) : Math.round(ago / 1e6)}M BC`;
  return `${(ago >= 1e4 ? Math.round(ago / 1000) * 1000 : ago).toLocaleString('en-US')} BC`;
}

function CareerTimeline({ entries, isSidebar, active, view, isHidden, onOpen }) {
  const { careerTimeline, experienceView, roleSteps, presentSubRole, formatExperienceDateRange } = window.SHARED_SCHEMA;
  const rows = useMemo(() => careerTimeline(entries), [entries]);
  const [shown, setShown] = useState(0);        // eras on the page
  const [run, setRun] = useState(null);         // the era the jump leads to
  const [isThere, setIsThere] = useState(false); // the jump has arrived and its line is being folded
  const box = useRef(null);
  const track = useRef(null);
  const warp = useRef(null);
  const count = useRef(null);
  const bang = useRef(0);
  const thisYear = new Date().getFullYear();
  const firstYear = rows.reduce((year, r) => (r.from === null ? year : Math.min(year, Math.floor(r.from / 12))), thisYear);
  const firstMonth = rows.reduce((first, r) => (r.from === null ? first : Math.min(first, r.from)), Infinity);
  const isStill = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const arrive = (era) => {
    if (era.id !== 'bang') return;
    bang.current = setTimeout(() => {
      const dot = box.current.querySelector('.tl__spark').getBoundingClientRect();
      window.dispatchEvent(new CustomEvent('amritos:big-bang', { detail: { x: dot.left + dot.width / 2, y: dot.top + dot.height / 2 } }));
    }, 2300);
  };
  useEffect(() => () => clearTimeout(bang.current), []);

  const jump = () => {
    if (run !== null || shown >= ERAS.length) return;
    const el = box.current;
    // From now on the box keeps its size and scrolls inside, so the page does not move.
    if (!el.style.height) el.style.height = `${el.offsetHeight}px`;
    if (isStill()) { setShown(shown + 1); arrive(ERAS[shown]); } else { setIsThere(false); setRun(shown); }
  };
  useEffect(() => { if (shown && isStill()) box.current.scrollTo({ top: box.current.scrollHeight }); }, [shown]);

  /* The jump: the row glides past a long stretch of years to the next era, then that stretch folds
     up into the dotted line while the era stays where it is. The row is moved by a transform and not
     by scrolling, so nothing the visitor scrolls meanwhile gets in its way. */
  React.useLayoutEffect(() => {
    if (run === null) return undefined;
    const era = ERAS[run];
    const [el, row, line] = [box.current, track.current, warp.current];
    const seen = el.clientHeight;
    const from = el.scrollTop;
    line.style.height = `${era.length}px`;
    line.style.setProperty('--tick', `${era.tick}px`);
    el.scrollTo({ top: 0, behavior: 'instant' });
    const full = el.scrollHeight;
    const start = line.getBoundingClientRect().top - el.getBoundingClientRect().top;
    const end = full - seen;
    const place = (at) => { row.style.transform = `translate3d(0, ${-at}px, 0)`; };
    place(from);

    // Twenty years pass evenly. From there on equal steps are equal factors in time.
    const [near, far] = [Math.max(1, thisYear - (run ? ERAS[run - 1].year : firstYear)), thisYear - era.year];
    const yearAt = (p) => (p >= 1 ? era.year : Math.round(thisYear - (run ? near * (far / near) ** p : near + (far - near) * p)));
    const shareOf = (year) => (run ? Math.log((thisYear - year) / near) / Math.log(far / near) : (thisYear - year - near) / (far - near));
    // What happened on the way crosses the pointer (the middle of the box) when the count is there.
    era.passing.forEach(([year], i) => {
      const at = from + shareOf(year) * (end - from) + seen / 2 - start;
      const label = line.querySelectorAll('.tl__passing')[i];
      label.style.top = `${at}px`;
      label.hidden = at < 30 || at > era.length - 24;
    });

    // Only the part in view folds up; the rest goes unseen.
    const open = Math.max(GAP_PX, Math.min(era.length, seen - (full - start - era.length) + 30));
    let began = 0;
    let frame = 0;
    let hasArrived = false;
    // A tap or a key goes straight to the era.
    let isSkipped = false;
    const skip = (e) => { if (e.type === 'pointerdown' ? el.contains(e.target) : ['Escape', 'Enter', ' '].includes(e.key)) isSkipped = true; };
    document.addEventListener('pointerdown', skip);
    document.addEventListener('keydown', skip);
    const step = (now) => {
      began = began || now;
      const passed = (now - began) + (isSkipped && !hasArrived ? era.ms : 0);
      if (isSkipped && !hasArrived) began -= era.ms;
      if (passed < era.ms) {
        const p = cruise(passed / era.ms);
        place(from + (end - from) * p);
        count.current.textContent = yearText(yearAt(p));
        count.current.parentNode.style.opacity = Math.min(1, passed / 350);
        frame = requestAnimationFrame(step);
        return;
      }
      if (!hasArrived) {
        hasArrived = true;
        count.current.textContent = yearText(era.year);
        setIsThere(true);
        arrive(era);
      }
      const t = Math.min(1, (passed - era.ms) / CRUNCH_MS);
      const fold = t < .5 ? 4 * t ** 3 : 1 - (2 - 2 * t) ** 3 / 2;
      const size = open + (GAP_PX - open) * fold;
      line.style.height = `${size}px`;
      line.style.setProperty('--tick', `${era.tick + (8 - era.tick) * fold}px`);
      line.style.setProperty('--fold', fold);
      place(end - era.length + size);
      if (t < 1) { frame = requestAnimationFrame(step); return; }
      row.style.transform = '';
      line.removeAttribute('style');
      el.scrollTo({ top: el.scrollHeight, behavior: 'instant' });
      setShown(run + 1);
      setRun(null);
    };
    frame = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('pointerdown', skip); document.removeEventListener('keydown', skip); };
  }, [run]);

  const visited = ERAS.slice(0, run === null ? shown : run + 1);
  const next = ERAS[visited.length];
  return (
    <div className="tl" data-sidebar={isSidebar || undefined} data-hidden={isHidden || undefined} data-jumping={run !== null || undefined}>
      <div className="tl__scroll" ref={box}><div className="tl__track" ref={track}>
        <div className="tl__row tl__row--now">
          <TimelineClock from={firstMonth < Infinity ? firstMonth : null} isPaused={isHidden} />
          <span className="tl__mark tl__mark--now">now</span>
        </div>
        {rows.map(({ entry, size, years }, i) => {
          const name = entry.short || entry.company;
          const isOpen = isSidebar && entry.id === active;
          const steps = roleSteps(entry);
          return (
            <div key={entry.id} className="tl__row" data-active={isOpen || undefined} data-ongoing={(i === 0 && entry.current) || undefined} style={{ minHeight: isSidebar ? size * .8 : size }}>
              <button type="button" className="tl__card" data-company={entry.id} aria-pressed={isSidebar ? isOpen : undefined} aria-label={[name, ...(steps.length ? steps.map((r) => r.name) : [experienceView(entry).title]), formatExperienceDateRange(entry)].filter(Boolean).join(', ')}
                onClick={(e) => { const step = e.target.closest('[data-step]'); onOpen(entry.id, step ? step.dataset.step : undefined); }}>
                <TimelineLogo entry={entry} view={isOpen ? view : null} />
                <span className="tl__text">
                  <span className="tl__name">{name}<span className="tl__open" aria-hidden="true" /></span>
                  {steps.length
                    ? <span className="tl__steps">
                      {steps.map((r) => <span key={r.id} className="tl__step" data-step={r.id} data-open={(isOpen && view.role === r) || undefined} data-present={r === presentSubRole(entry) || undefined}>{r.name}</span>)}
                    </span>
                    : <span className="tl__role">{experienceView(entry).title}</span>}
                </span>
              </button>
              {years.map(({ year, at, up }) => <span key={year} className="tl__mark" style={{ '--at': `calc(${at * 100}% - ${up}px)` }}>{year}</span>)}
            </div>
          );
        })}
        <div className="tl__tail" />
        {visited.map((era, i) => {
          const isRunning = i === run;
          const isComing = (isRunning && !isThere) || undefined;
          return (
            <React.Fragment key={era.id}>
              <div className="tl__gap" ref={isRunning ? warp : undefined} data-running={isRunning || undefined}>
                <span className="tl__skipped">{era.skipped || `${Math.max(1, firstYear - era.year)} years`} skipped</span>
                {isRunning && era.passing.map(([year, text]) => <span key={year} className="tl__passing" aria-hidden="true"><b>{text}</b>{yearText(year)}</span>)}
              </div>
              {era.id === 'bang'
                ? <div className="tl__row tl__row--bang" data-coming={isComing}><span className="tl__spark" /><span className="tl__mark tl__mark--era">{era.mark}</span><span className="tl__bang-text">{era.title}</span></div>
                : <div className="tl__row tl__row--era" data-era={era.id} data-coming={isComing}>
                  <div className="tl__era">
                    <EraArt id={era.id} />
                    <div className="tl__era-date">{era.date}</div>
                    <div className="tl__name">{era.title}</div>
                    <div className="tl__role">{era.text}</div>
                  </div>
                  <span className="tl__mark tl__mark--era">{era.mark}</span>
                </div>}
            </React.Fragment>
          );
        })}
        {next &&
          <div className="tl__end">
            <button type="button" className="tl__more" onClick={jump} aria-disabled={run !== null || undefined}>{next.more}<span className="show-more__arrow" aria-hidden="true" /></button>
            {visited.length > 0 && <button type="button" className="tl__return" onClick={() => box.current.scrollTo({ top: 0, behavior: isStill() ? 'auto' : 'smooth' })}>Back to now</button>}
          </div>}
      </div></div>
      {run !== null && <div className="tl__count" data-leaving={isThere || undefined} aria-hidden="true"><span ref={count}>{firstYear}</span></div>}
    </div>
  );
}

function ExperienceFolder({ layout: ownerLayout, showFullLogo }) {
  const [layout, pickLayout] = useVisitorPick(workLayoutPick, ownerLayout);
  const otherLayout = layout === 'timeline' ? 'folders' : 'timeline';
  const EXPERIENCE = useSiteContent().experience || [];
  const [active, setActive] = useState(() => (EXPERIENCE[0] && EXPERIENCE[0].id));
  const [activeRole, setActiveRole] = useState({});
  // The TV tunes in when the section is first seen and on a click on the logo or the company
  // name. Any other change shows the next logo at once.
  const [tv, setTv] = useState({ state: 'off', run: 0 });
  const [swapped, setSwapped] = useState(''); // the layout and company whose other logo is on
  const folderRef = useRef(null);
  const tune = () => {
    const isStill = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setTv(({ run }) => ({ state: isStill ? 'on' : 'tuning', run: run + 1 }));
  };
  const settle = () => setTv((now) => (now.state === 'tuning' ? { ...now, state: 'on' } : now));
  // The timeline comes first. On a phone a company opens in its place, else beside it.
  const isPhone = useMaxWidth(980);
  const [isOpen, setIsOpen] = useState(false);
  const openRole = (id, roleId) => { settle(); setActiveRole((s) => ({ ...s, [id]: roleId })); };
  const openCompany = (id, roleId) => { settle(); if (roleId) openRole(id, roleId); setActive(id); setIsOpen(true); };
  const lastView = useRef('');
  const phoneView = isPhone && isOpen ? active : '';
  React.useLayoutEffect(() => {
    const before = lastView.current;
    lastView.current = phoneView;
    const folder = folderRef.current;
    if (!isPhone || !folder || before === phoneView) return;
    // Start at the top of the folder when it is above the screen, and keep the focus with the content.
    const root = document.querySelector('.os-root');
    const top = folder.getBoundingClientRect().top - 92;
    if (root && top < 0) root.scrollTop += top;
    const target = folder.querySelector(phoneView ? '.exp-back' : `[data-company="${CSS.escape(before)}"]`);
    if (target) target.focus({ preventScroll: true });
  }, [phoneView]);
  const hasEntries = EXPERIENCE.length > 0;
  const isOff = tv.state === 'off';
  // Another company or role brings a new screen or none, so watch that one if the TV has not come on yet.
  useEffect(() => {
    const screen = isOff && folderRef.current && folderRef.current.querySelector('.crt');
    if (!screen) return undefined;
    if (!window.IntersectionObserver) { setTv({ state: 'on', run: 0 }); return undefined; }
    const seen = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return;
      seen.disconnect();
      tune();
    }, { threshold: .6 });
    seen.observe(screen);
    return () => seen.disconnect();
  }, [hasEntries, isOff, active, activeRole, isPhone, isOpen, layout, showFullLogo]);
  const current = EXPERIENCE.find((x) => x.id === active) || EXPERIENCE[0];
  const { formatExperienceDateRange, presentSubRole, experienceView } = window.SHARED_SCHEMA;
  // Fetch every logo once the page itself has loaded, so that each is there before it is opened.
  useEffect(() => {
    const logos = new Set(EXPERIENCE.flatMap((e) => (e ? [e, ...(e.roles || [])] : [])).flatMap((x) => (x ? [x.logo, x.logoFull] : [])).filter(Boolean));
    const pictures = [];
    const fetchAll = () => logos.forEach((src) => { const img = new Image(); img.src = src; pictures.push(img); });
    if (document.readyState === 'complete') { fetchAll(); return undefined; }
    window.addEventListener('load', fetchAll, { once: true });
    return () => window.removeEventListener('load', fetchAll);
  }, [EXPERIENCE]);
  if (!hasEntries) return null;
  const view = experienceView(current, activeRole[current.id]);
  const { role } = view;
  const presentRole = presentSubRole(current);
  // The timeline has the short logo already, so there the TV starts with the full one; with the
  // folders it starts with the short one. A click changes to the other.
  const fullLogo = showFullLogo ? view.logoFull : '';
  const hasTv = isPhone || layout !== 'timeline' || !!fullLogo;
  const canSwap = !!(fullLogo && view.logo);
  const place = `${layout}/${current.id}`;
  const isFull = !!fullLogo && (!canSwap || (layout === 'timeline') !== (swapped === place));
  const onLogo = canSwap ? () => { setSwapped(swapped === place ? '' : place); tune(); } : layout === 'folders' ? tune : undefined;
  const following = EXPERIENCE[EXPERIENCE.indexOf(current) + 1];
  const isBesideTv = hasTv && !isPhone; // the description fills the space beside the TV
  const desc = current.desc && <div className="exp-detail__desc" data-comment-anchor="f7f62644aa-div-705-13">{current.desc}</div>;
  return (
    <section id="work" className="section">
      <div className="section__label" data-reveal data-reveal-type="left">/WORK.HISTORY</div>
      <h2 style={{
        fontFamily: "var(--font-display)", fontSize: 'clamp(32px, 3.4vw, 44px)',
        fontWeight: 400, letterSpacing: '-.02em', lineHeight: 1.15, margin: '8px 0 32px',
        textWrap: 'balance'
      }} data-reveal data-reveal-type="up" data-comment-anchor="d6ce5d953f-h2-443-7">
        {EXPERIENCE.length === 1 ? 'One role' : `${['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'][EXPERIENCE.length - 1] || EXPERIENCE.length} roles`},&nbsp;
        <em style={{ fontStyle: 'italic', color: 'var(--accent)' }}>one throughline</em>: automate the boring, ship the rest.
      </h2>

      <div className="exp-folder" ref={folderRef} data-reveal data-reveal-type="window">
        <div className="window__titlebar">
          <div className="window__lights"><span /><span /><span /></div>
          <div className="window__title">~/work/experience - {EXPERIENCE.length} {EXPERIENCE.length === 1 ? 'entry' : 'entries'}</div>
          <button type="button" className="window__tool" onClick={() => pickLayout(otherLayout)} title={`Show as ${otherLayout}`} aria-label={`Show as ${otherLayout}`}>
            <Icon name={isPhone ? `${otherLayout}-phone` : otherLayout} size={18} />
          </button>
        </div>
        <div className="exp-folder__body" data-layout={layout}>
          {layout === 'timeline'
            ? <CareerTimeline key={isPhone} entries={EXPERIENCE} isSidebar={!isPhone} active={current.id} view={view} isHidden={isPhone && isOpen} onOpen={openCompany} />
            : !(isPhone && isOpen) && <div className="exp-sidebar" role="group" aria-label="Companies">
              {EXPERIENCE.map((e) =>
                <button key={e.id} type="button" className="exp-tab" data-company={e.id} data-active={!isPhone && e.id === current.id} aria-pressed={isPhone ? undefined : e.id === current.id} onClick={() => openCompany(e.id)}>
                  <span className="exp-tab__name">{e.short || e.company}</span>
                  <span className="exp-tab__date">{formatExperienceDateRange(e)}</span>
                  {e.current && <span className="exp-dot" role="img" aria-label="Present company" />}
                </button>)}
            </div>}
          {(!isPhone || isOpen) && <div className="exp-detail" key={current.id}>
            <div className="exp-detail__top" data-bare={!hasTv || undefined}>
              <div className="exp-detail__head">
                <div className="exp-detail__path">
                  {isPhone && <button type="button" className="exp-back" aria-label="Back to all companies" onClick={() => setIsOpen(false)}><span aria-hidden="true" /></button>}
                  <span>{view.path.split('/').map((part, i) => <React.Fragment key={i}>{i > 0 && <>/<wbr /></>}{part}</React.Fragment>)}</span>
                </div>
                <h3 className="exp-detail__role">{view.title}</h3>
              </div>
              <div className="exp-detail__meta">
                {view.date && <span className="exp-detail__date">{view.date}</span>}
                {onLogo
                  ? <button type="button" className="exp-detail__company" onClick={onLogo} title={canSwap ? 'Show the other logo' : 'Replay the logo'}>{current.company}</button>
                  : <span className="exp-detail__company">{current.company}</span>}
              </div>
              {hasTv && <CrtLogo src={isFull ? fullLogo : view.logo} isWide={!!fullLogo} onClick={onLogo} name={view.logoName} channel={EXPERIENCE.indexOf(current) + 1} state={tv.state} run={tv.run} onTuned={settle} />}
              {isBesideTv && desc}
            </div>
            {!isBesideTv && desc}
            {isPhone && view.roles.length > 1 &&
              <RolePick roles={view.roles} current={role} present={presentRole} label={`Roles at ${current.company}`}
                onPick={(id) => openRole(current.id, id)} />
            }
            {!isPhone && view.roles.length > 0 &&
              <div className="exp-roles" role="group" aria-label={`Roles at ${current.company}`}>
                {view.roles.map((r) =>
                  <button key={r.id} type="button" className="exp-role-tab" data-active={r === role} aria-pressed={r === role}
                    onClick={() => openRole(current.id, r.id)}>
                    {r === presentRole && <span className="exp-dot" role="img" aria-label="Present role" />}
                    <span className="exp-role-tab__name">{r.name}</span>
                  </button>
                )}
              </div>
            }
            {view.bullets.length > 0 &&
              <ul className="exp-bullets">
                {view.bullets.map((b) => <li key={b}>{b}</li>)}
              </ul>
            }
            {current.clients &&
              <ul className="exp-clients">
                {current.clients.map((c) =>
                  <li key={c.name}>
                    <span className="exp-clients__name">{c.name}</span>
                    <span className="exp-clients__detail">{c.detail}</span>
                  </li>
                )}
              </ul>
            }
            {view.stack.length > 0 &&
              <div className="exp-detail__stack">
                {view.stack.map((s) => <span key={s} className="stack-chip">{s}</span>)}
              </div>
            }
            {isPhone && (following
              ? <button type="button" className="exp-next" onClick={() => openCompany(following.id)}>
                <span className="exp-next__label">next</span><span className="exp-next__name">{following.short || following.company}</span><span className="exp-next__arrow" aria-hidden="true" />
              </button>
              : <button type="button" className="exp-next exp-next--back" onClick={() => setIsOpen(false)}>
                <span className="exp-next__arrow" aria-hidden="true" /><span className="exp-next__name">Back to all companies</span>
              </button>)}
          </div>}
        </div>
      </div>

      <InfoCards />
    </section>);

}

/* =====================================================
   PROJECTS DESKTOP
   ===================================================== */

function FolderIcon({ project, onOpen }) {
  const handleClick = () => {
    if (project.directLink) {
      window.open(project.directLink, '_blank', 'noopener,noreferrer');
    } else {
      onOpen(project);
    }
  };
  return (
    <button className="folder-icon" data-project={project.id} onClick={handleClick} aria-label={'Open ' + project.title} title={project.title}>
      <div className="folder-icon__art">
        {/* The box has a fixed size (styles.css), so lazy images move nothing. */}
        <window.FolderPicture className="folder-icon__pic" src={project.image} />
        {project.directLink &&
          <span className="folder-icon__ext-badge" title="Opens external link">↗</span>
        }
      </div>
      <div className="folder-icon__label">{project.title}</div>
      <div className="folder-icon__type">{project.type}</div>
    </button>);

}

/* The large image of a project: always whole, on a blurred copy of itself.
   `onSize({ ratio, width })`: its shape and width in pixels, without blank edges. */
function ProjectArt({ src, alt, onSize }) {
  const [box, setBox] = useState(null);
  const [isPlain, setIsPlain] = useState(false); // the host does not allow reading the image
  const onLoad = (e) => {
    const img = e.currentTarget;
    const found = isPlain ? { x: 0, y: 0, w: 1, h: 1 } : window.imageBox(img);
    const width = img.naturalWidth * found.w;
    const ratio = width / (img.naturalHeight * found.h) || 1.6;
    setBox({ ...found, ratio });
    onSize({ ratio, width });
  };
  const crossOrigin = isPlain ? undefined : 'anonymous';
  return (
    <div className="project-modal__art" data-ready={!!box} data-comment-anchor="3dd5f705f5-div-805-11">
      {box && <img className="project-modal__fill" src={src} crossOrigin={crossOrigin} alt="" aria-hidden="true" />}
      <div className="project-modal__shot">
        <img key={isPlain} src={src} alt={alt} decoding="async" crossOrigin={crossOrigin}
          style={box ? window.imageBoxStyle(box) : undefined} onLoad={onLoad} onError={() => setIsPlain(true)} />
      </div>
    </div>
  );
}

/* `list`: the projects the arrows go through, in the order of the folders. */
function CopyLink({ id }) {
  const [state, setState] = useState('');
  useEffect(() => {
    if (!state) return undefined;
    const timer = setTimeout(() => setState(''), 1800);
    return () => clearTimeout(timer);
  }, [state]);
  const copy = async () => {
    const { origin, pathname } = window.location;
    try {
      await navigator.clipboard.writeText(origin + pathname + projectHash(id));
      setState('copied');
    } catch (e) { setState('not copied'); }
  };
  return (
    <button type="button" className="copy-link" onClick={copy} data-done={state === 'copied' || undefined} title="Copy a link to this project">
      <Icon name={state === 'copied' ? 'check' : 'link'} size={13} />
      <span aria-live="polite">{state || 'copy link'}</span>
    </button>
  );
}

function ProjectModal({ project, list = [], onOpen, onClose }) {
  const box = useRef(null);
  // After stepping through, the focus goes to the folder of the project shown last.
  useDialogFocus(box, () => document.querySelector(`.folder-icon[data-project="${CSS.escape(project.id)}"]`));
  const [loaded, setLoaded] = useState(null);
  const size = loaded && loaded.id === project.id ? loaded : null;
  const at = list.findIndex((p) => p.id === project.id);
  const hasSteps = at >= 0 && list.length > 1;
  const prev = hasSteps ? list[(at - 1 + list.length) % list.length] : null;
  const next = hasSteps ? list[(at + 1) % list.length] : null;
  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') return onClose();
      if (!hasSteps || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')) return;
      if (e.key === 'ArrowLeft') onOpen(prev);
      if (e.key === 'ArrowRight') onOpen(next);
    };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [onClose, onOpen, prev, next]);
  // Once this image is there, fetch the ones the arrows lead to.
  useEffect(() => {
    if (!size) return;
    [next, prev].filter(Boolean).forEach((p) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.src = p.gallery || p.image;
    });
  }, [size]);
  const isCode = ({ href }) => /^https?:\/\/(?:www\.)?github\.com\//i.test(href || '');
  // The site is the main link: it stands out and comes last, in the corner. Code stands out only on its own.
  const all = project.links || [];
  const links = [...all.filter(isCode), ...all.filter((l) => !isCode(l))];
  const known = window.projectLayout(project, size);
  // Until the next image is there, the window keeps the layout it has.
  const shown = useRef(null);
  if (known) shown.current = known;
  const layout = known || shown.current;
  return (
    <div className="project-modal-bg" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="project-modal window" role="dialog" aria-modal="true" aria-label={project.title} tabIndex={-1} ref={box}
        data-layout={layout || 'side'} data-waiting={!layout || undefined} style={{ '--art-ratio': size ? size.ratio : 1.6 }}>
        <div className="window__titlebar">
          <button className="modal-close" onClick={onClose} aria-label="Close" title="Close">
            <Icon name="close" size={16} />
          </button>
          <div className="window__lights">
            <span style={{ cursor: 'pointer' }} onClick={onClose} title="close" />
            <span /><span />
          </div>
          <div className="window__title">~/projects/{project.id}.{project.type.replace('.', '')}</div>
          <CopyLink key={project.id} id={project.id} />
        </div>
        <div className="project-modal__body" key={project.id}>
          <ProjectArt src={project.gallery || project.image} alt={project.title} onSize={(s) => setLoaded({ ...s, id: project.id })} />
          <div className="project-modal__info">
            <div className="project-modal__head">
              <div className="project-modal__cat">{project.cat}</div>
              <div className="project-modal__title">{project.title}</div>
            </div>
            <div className="project-modal__text">
              <div className="project-modal__desc">
                {project.result && <p className="project-modal__result">{project.result}</p>}
                {project.desc}
              </div>
              <div className="project-modal__tags">
                {(project.tags || []).map((t) => <span key={t} className="stack-chip">{t}</span>)}
              </div>
            </div>
          </div>
        </div>
        {(hasSteps || links.length > 0) &&
          <div className="project-modal__bar">
            {hasSteps &&
              <div className="project-modal__steps">
                <button onClick={() => onOpen(prev)} aria-label={`Previous project: ${prev.title}`} title={prev.title}><Icon name="arrow-left" size={16} /></button>
                <span aria-live="polite">{at + 1} of {list.length}</span>
                <button onClick={() => onOpen(next)} aria-label={`Next project: ${next.title}`} title={next.title}><Icon name="arrow-right" size={16} /></button>
              </div>
            }
            {links.length > 0 &&
              <div className="project-modal__buttons" data-comment-anchor="bb9fb0b309-div-929-13">
                {links.map((l, i) =>
                  <a key={i} href={window.SHARED_SCHEMA.webAddress(l.href)} target="_blank" rel="noreferrer" className={isCode(l) && !links.every(isCode) ? 'btn' : 'btn btn--primary'}
                    onClick={() => logEvent('link:click', { label: l.label, href: l.href, project: project.id })}>
                    {l.label} <BtnArrow />
                  </a>
                )}
              </div>
            }
          </div>
        }
      </div>
    </div>);

}

/* One row of skills to filter by. Several can be on: a project shows when it has any of them. */
function SkillPills({ options, chosen, onChange }) {
  const row = useRef(null);
  const [edge, setEdge] = useState({ start: true, end: true });
  useEffect(() => {
    const el = row.current;
    const measure = () => {
      const start = el.scrollLeft < 2;
      const end = el.scrollLeft + el.clientWidth > el.scrollWidth - 2;
      setEdge((was) => was.start === start && was.end === end ? was : { start, end });
    };
    measure();
    el.addEventListener('scroll', measure, { passive: true });
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => { el.removeEventListener('scroll', measure); watch.disconnect(); };
  }, [options.length]);
  const toggle = (icon) => onChange(chosen.includes(icon) ? chosen.filter((c) => c !== icon) : [...chosen, icon]);
  const scroll = (way) => row.current.scrollBy({ left: way * row.current.clientWidth * .7, behavior: 'smooth' });
  return (
    <div className="skill-pills" role="group" aria-label="Filter projects by expertise">
      <button type="button" className="skill-pill" aria-pressed={!chosen.length} onClick={() => onChange([])}>All</button>
      <div className="skill-pills__row" ref={row} data-start={edge.start} data-end={edge.end}>
        {options.map((o) =>
          <button type="button" key={o.icon} className="skill-pill" aria-pressed={chosen.includes(o.icon)}
            aria-label={`${o.title}, ${o.count} ${o.count === 1 ? 'project' : 'projects'}`} onClick={() => toggle(o.icon)}>
            <Icon name={o.icon} size={15} />{o.title}
          </button>
        )}
      </div>
      {!(edge.start && edge.end) &&
        <div className="skill-pills__arrows">
          <button type="button" onClick={() => scroll(-1)} disabled={edge.start} aria-label="Show earlier expertise"><Icon name="arrow-left" size={14} /></button>
          <button type="button" onClick={() => scroll(1)} disabled={edge.end} aria-label="Show more expertise"><Icon name="arrow-right" size={14} /></button>
        </div>
      }
    </div>);

}

/* Every project has its own address, #projects/<id>. */
const projectHash = (id) => '#projects/' + encodeURIComponent(id);
function projectIdInUrl() {
  const found = /^#projects\/([^/?#]+)$/.exec(window.location.hash);
  if (!found) return '';
  try { return decodeURIComponent(found[1]); } catch (e) { return ''; }
}

function ProjectsDesktop() {
  const PROJECTS = (useSiteContent().projects || []).filter((p) => !p.hidden);
  const EXPERTISE = useSiteContent().expertise || [];
  // An ID and not the project: a link can be to one that is only in the content still loading.
  const [openId, setOpenId] = useState(projectIdInUrl);
  const open = PROJECTS.find((p) => p.id === openId) || null;
  const cameByLink = useRef(!!openId);
  const [skills, setSkills] = useSkillFilter();

  const has = (p, icon) => Array.isArray(p.skills) && p.skills.includes(icon);
  // Only skills that lead to a project, in the order of the expertise cards.
  const options = EXPERTISE
    .map((e) => ({ icon: e.icon, title: e.title, count: PROJECTS.filter((p) => has(p, e.icon)).length }))
    .filter((o) => o.count > 0 || skills.includes(o.icon));
  const chosen = options.filter((o) => skills.includes(o.icon)).map((o) => o.icon);
  // The owner's picks stand above the rest. A filter shows one list.
  const picks = chosen.length ? [] : PROJECTS.filter((p) => p.featured);
  const filtered = chosen.length ? PROJECTS.filter((p) => chosen.some((icon) => has(p, icon))) : [...picks, ...PROJECTS.filter((p) => !p.featured)];
  const folder = (p, i) =>
    <div key={p.id} data-reveal data-reveal-type="scale" data-reveal-delay={Math.min(i, 5)}>
      <FolderIcon project={p} onOpen={openProject} />
    </div>;

  // Opening adds a step to the browser's history, so Back closes the window. The arrows do not.
  const openProject = (p) => {
    logEvent('project:open', { id: p.id, title: p.title });
    cameByLink.current = false;
    try {
      if (open) history.replaceState(history.state, '', projectHash(p.id));
      else history.pushState({ project: true }, '', projectHash(p.id));
    } catch (e) { /* the window opens all the same */ }
    setOpenId(p.id);
  };
  const closeProject = () => {
    cameByLink.current = false;
    setOpenId('');
    try {
      if (history.state && history.state.project) history.back();
      else history.replaceState(null, '', '#projects');
    } catch (e) { /* closed all the same */ }
  };
  useEffect(() => {
    const onMove = () => setOpenId(projectIdInUrl());
    window.addEventListener('popstate', onMove);
    return () => window.removeEventListener('popstate', onMove);
  }, []);
  useEffect(() => {
    if (!open || !cameByLink.current) return;
    cameByLink.current = false;
    logEvent('project:open', { id: open.id, title: open.title });
    // Closing the window then leaves the visitor among the projects.
    const root = document.querySelector('.os-root');
    const section = document.getElementById('projects');
    if (root && section) root.scrollTo({ top: root.scrollTop + section.getBoundingClientRect().top - root.getBoundingClientRect().top - 12, behavior: 'instant' });
  }, [open]);

  return (
    <section id="projects" className="section">
      <div className="section__label" data-reveal data-reveal-type="left">/PROJECTS.DIR</div>
      <h2 style={{
        fontFamily: "var(--font-display)", fontSize: 'clamp(32px, 4.4vw, 56px)',
        fontWeight: 400, letterSpacing: '-.02em', lineHeight: 1.1, margin: '8px 0 14px'
      }} data-reveal data-reveal-type="up" data-comment-anchor="a78875ae98-h2-622-7">
        Selected work. <em style={{ fontStyle: 'italic', color: 'var(--accent)' }}>Click</em> any folder to inspect.
      </h2>
      <div className="projects-tools" data-reveal data-reveal-type="up" data-reveal-delay="1">
        <p className="projects-tools__count" aria-live="polite">
          {chosen.length ? `${filtered.length} OF ${PROJECTS.length}` : PROJECTS.length} {PROJECTS.length === 1 ? 'ITEM' : 'ITEMS'} · SORTED BY RECENCY{chosen.length ? '' : ' · TOTAL 12.4 MB'}
        </p>
        {options.length > 1 && <SkillPills options={options} chosen={chosen} onChange={setSkills} />}
      </div>

      <div className="projects-desktop" data-reveal data-reveal-type="window" data-comment-anchor="a60579f3f5-div-430-7">
        {filtered.length === 0 ?
          <div className="projects-empty">{chosen.length ? 'No projects with this expertise yet.' : 'No projects to show yet.'}</div> :
          <>
            {picks.length > 0 &&
              <div className="projects-picks" data-many={picks.length > 4 || undefined} style={{ '--picks': Math.min(6, Math.max(4, picks.length)) }} role="group" aria-label="Featured projects">
                <div className="projects-picks__label" aria-hidden="true">★ featured</div>
                {picks.map(folder)}
              </div>
            }
            {filtered.slice(picks.length).map(folder)}
          </>}
      </div>

      {open && <ProjectModal project={open} list={filtered} onOpen={openProject} onClose={closeProject} />}
    </section>);

}

/* =====================================================
   CONTACT
   ===================================================== */

function ContactWindow() {
  const c = useSiteContent().contact || {};
  const email = c.email || '';
  const phone = c.phone || '';
  const socials = Array.isArray(c.socials) ? c.socials : SOCIALS;
  const telHref = phone ? 'tel:' + phone.replace(/[^+\d]/g, '') : '';
  return (
    <section id="contact" className="section">
      <div className="section__label" data-reveal data-reveal-type="left">/CONTACT.SH</div>
      <div className="window contact-window" data-reveal data-reveal-type="window">
        <div className="window__titlebar">
          <div className="window__lights"><span /><span /><span /></div>
          <div className="window__title">~/contact/new_message - compose</div>
          <div className="window__meta">to: amrit</div>
        </div>
        <div className="window__body">
          <div className="contact-grid">
            <div>
              <h2 data-reveal data-reveal-type="up" dangerouslySetInnerHTML={rt(c.heading)} />
              <p data-reveal data-reveal-type="up" data-reveal-delay="1" dangerouslySetInnerHTML={rt(c.intro)} />
            </div>
            <div className="contact-card" data-reveal data-reveal-type="up" data-reveal-delay="2">
              <div>
                <label>REACH ME AT</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
                  {email && <a href={'mailto:' + email}>{email}</a>}
                  {phone && <a href={telHref}>{phone}</a>}
                </div>
              </div>
              <div>
                <label>SOCIAL</label>
                <div className="links-row">
                  {socials.map((s, i) => (
                    <a key={s.label || i} href={window.SHARED_SCHEMA.webAddress(s.href)} target="_blank" rel="noreferrer"
                      onClick={() => logEvent('social:click', { label: s.label || s.icon, href: s.href })}>
                      <Icon name={s.icon} size={13} />
                      <span>{s.label}</span>
                    </a>
                  ))}
                </div>
              </div>
              {email && (
                <a href={'mailto:' + email} className="btn btn--primary contact-card__say-hello">
                  <span>Say hello via email.</span> <BtnArrow />
                </a>
              )}
            </div>
          </div>
        </div>
      </div>
    </section>);

}

/* =====================================================
   DOCK / FOOTER
   ===================================================== */

function Dock() {
  const goTop = () => {
    const root = document.querySelector('.os-root');
    if (root) root.scrollTo({ top: 0, behavior: 'smooth' });
  };
  return (
    <footer className="dock-wrap">
      <div className="dock-top">
        <div className="signal"><span className="dot" /> SESSION_ACTIVE</div>
        <button className="dock-go-top" onClick={goTop} title="Back to top">
          <Icon name="arrow-up" size={12} />
          <span>TOP</span>
        </button>
      </div>
      <div className="dock-rail">
        <div className="dock-copy"><span style={{ color: 'var(--accent)' }}>©</span> <span style={{ color: 'var(--accent)' }}>AMRIT DASH</span> <span style={{ color: 'var(--accent)' }}>{new Date().getFullYear()}</span></div>
        <div className="dock-built">BUILT WITH STACKS OF RED BULLS</div>
      </div>
    </footer>);

}

/* =====================================================
   APP ROOT
   ===================================================== */

const BOT_ICON_OPTIONS = [
  { value: 'robot', label: 'Robot' },
  { value: 'brain-computer', label: 'Brain + Computer' },
  { value: 'brain', label: 'Brain (original)' },
  { value: 'brain14', label: 'Brain Outline' },
  { value: 'intelligence', label: 'Intelligence' },
  { value: 'bot-ai', label: 'Bot AI' },
  { value: 'brain-pc2', label: 'Brain + Computer 2' },
  { value: 'brain-pc', label: 'Brain + Computer 3' },
];

const BOT_ICON_SRCS = {
  'brain-computer': 'assets/icons/brain-computer.svg',
  brain14: 'assets/icons/brain-14.svg',
  intelligence: 'https://www.svgrepo.com/download/173302/intelligence.svg',
  'bot-ai': 'https://www.svgrepo.com/download/416376/artificial-bot-intelligence.svg',
  'brain-pc2': 'https://www.svgrepo.com/download/416385/artificial-brain-computer-2.svg',
  'brain-pc': 'https://www.svgrepo.com/download/416386/artificial-brain-computer.svg',
};

function BotAvatarIcon({ icon, size = 24, iconColor = 'white' }) {
  if (icon === 'robot') return <span className="robot" data-color={iconColor}><RobotIcon size={size} /></span>;
  if (icon === 'brain' || !icon) return <Icon name="brain" size={size} />;
  const src = BOT_ICON_SRCS[icon];
  if (!src) return <Icon name="brain" size={size} />;
  if (iconColor === 'accent') {
    return (
      <span style={{
        display: 'block', width: size, height: size,
        WebkitMaskImage: `url(${src})`, maskImage: `url(${src})`,
        WebkitMaskSize: 'contain', maskSize: 'contain',
        WebkitMaskRepeat: 'no-repeat', maskRepeat: 'no-repeat',
        WebkitMaskPosition: 'center', maskPosition: 'center',
        backgroundColor: 'var(--accent)',
        filter: 'drop-shadow(0 0 6px var(--accent))',
      }} />
    );
  }
  return <img src={src} width={size} height={size} className="bot-avatar-img" alt=""
    loading="lazy" decoding="async" />;
}

/* TWEAK_DEFAULTS is the base for the host-editable Tweaks panel; it's merged
   with CONTENT.cosmetics (published from /admin.html → Appearance) so admin
   edits actually move the live site. */
const _COSMETICS_BASE = /*EDITMODE-BEGIN*/{
  "accent": "#c8e856",
  "accentTone": 50,
  "scanlines": true,
  "cursorStyle": "ring",
  "cursorColor": "#c8e856",
  "botIcon": "robot",
  "botIconColor": "accent",
  "botLook": "terminal",
  "workLayout": "timeline",
  "workFullLogo": false,
  "bootAnim": "click",
  "bootStyle": "terminal",
  "menuBarLight": "accent",
  "menuBarDark": "dark",
  "type": "default",
  "fontScale": 100,
  "headingFont": "match",
  "tracking": "normal",
  "bgPattern": "grid",
  "wallpaperBrightness": 50,
  "wallpaperIntensity": 50,
  "wallpaperAnimSpeed": 50,
  "wallpaperAnimPaused": false,
  "wallpaperRandomness": 40,
  "rainDirection": "down",
  "waveDirection": "up",
  "starSize": 50,
  "moonScale": 35,
  "cometDensity": 40,
  "cometDirection": "right-down",
  "particleSize": 45,
  "particleDensity": 35,
  "particleOpacity": 70,
  "particleDrift": "up",
  "numberFormat": "binary",
  "binaryFontSize": 50,
  "fluidSize": 50,
  "fluidMorphSpeed": 45,
  "honeycombStyle": "outline",
  "honeycombGlowDensity": 50,
  "cursorInteractStrength": 55,
  "cursorParticleDensity": 40,
  "cursorSweepRadius": 50,
  "cursorEffect": "none",
  "cursorEffectTrailStyle": "glow",
  "cursorEffectTrailLength": 50,
  "cursorEffectIntensity": 55,
  "cursorEffectRippleCount": 50,
  "cursorEffectRippleSpeed": 50,
  "cursorEffectCometDirection": "cursor",
  "cursorEffectCometIntensity": 50,
  "cursorEffectCometSpeed": 50,
  "cursorRingLag": 50,
  "uiGlassOpacity": 0,
  "wallpaperUseAccent": true,
  "wallpaperColor": "",
  "vignetteIntensity": 45,
  "vignetteDirection": "center",
  "glow": 100,
  "radius": "soft"
} /*EDITMODE-END*/;

window.applyWallpaperCosmetics = function applyWallpaperCosmetics(root, cos, tonedAccent) {
  const schema = window.SHARED_SCHEMA || {};
  if (schema.applyWallpaperVarsToRoot) {
    schema.applyWallpaperVarsToRoot(root, cos, tonedAccent);
  } else {
    const bright = typeof cos.wallpaperBrightness === 'number' ? cos.wallpaperBrightness : 50;
    const intense = typeof cos.wallpaperIntensity === 'number' ? cos.wallpaperIntensity : 50;
    const useAccent = cos.wallpaperUseAccent !== false;
    const wpColor = useAccent ? tonedAccent : (cos.wallpaperColor || tonedAccent);
    root.style.setProperty('--wallpaper-color', wpColor);
    root.style.setProperty('--wp-opacity', (0.12 + (bright / 100) * 0.88).toString());
    root.style.setProperty('--wp-size', Math.round(56 - (intense / 100) * 44) + 'px');
    root.style.setProperty('--wp-field-size', Math.round(480 - (intense / 100) * 360) + 'px');
  }
  if (schema.applyWallpaper2VarsToRoot) {
    schema.applyWallpaper2VarsToRoot(root, cos, tonedAccent);
  }
};

/* Canvas + CSS-anim wallpaper layer — cosmos, matrix rain, aurora, particles, morphgeo, waves. */
function hexToRgb(hex) {
  try {
    const m = (hex || '#c8e856').replace('#', '');
    const f = m.length === 3 ? m.split('').map((c) => c + c).join('') : m;
    return { r: parseInt(f.slice(0, 2), 16), g: parseInt(f.slice(2, 4), 16), b: parseInt(f.slice(4, 6), 16) };
  } catch (e) { return { r: 200, g: 232, b: 86 }; }
}

function AnimatedWallpaper({ pattern, color, accentColor, brightness, intensity, animSpeed, randomness, theme, cos, layerClass, layerZ }) {
  const canvasRef = useRef(null);
  const animRef = useRef(null);
  const propsRef = useRef({});
  const schema = window.SHARED_SCHEMA || {};
  const cosInput = cos || {
    bgPattern: pattern,
    wallpaperBrightness: brightness,
    wallpaperIntensity: intensity,
    wallpaperAnimSpeed: animSpeed,
    wallpaperRandomness: randomness,
  };
  const wp = schema.resolveWallpaperCosmetics
    ? schema.resolveWallpaperCosmetics(cosInput)
    : { opacity: 0.7, starCount: 40, cometInterval: 8, columnCount: 30, speedSec: 20, speedMult: 1, particleCount: 20, rand: 0, cometIntervalVar: 0 };
  const canvasPatterns = schema.CANVAS_WALLPAPERS || ['cosmos', 'matrixrain'];
  const cssPatterns = schema.CSS_ANIM_WALLPAPERS || ['aurora', 'waves'];
  const isCanvas = canvasPatterns.includes(pattern);
  const isCssAnim = cssPatterns.includes(pattern);
  const active = isCanvas || isCssAnim;

  const rgb = hexToRgb(color);
  const accentRgb = hexToRgb(accentColor || color);
  const alpha = wp.opacity || 0.7;
  propsRef.current = {
    pattern, brightness, intensity, animSpeed, randomness, theme, rgb, accentRgb, alpha, wp,
    animPaused: !!(cosInput && cosInput.wallpaperAnimPaused),
    speedMult: wp.speedMult || 1,
    rand: wp.rand || 0,
  };

  useEffect(() => {
    if (!isCanvas) return undefined;
    let cancelled = false;
    let teardown = null;

    const boot = () => {
      if (cancelled) return;
      const canvas = canvasRef.current;
      if (!canvas) {
        requestAnimationFrame(boot);
        return;
      }

    const getProps = () => propsRef.current;
    const ctx = canvas.getContext('2d');
    const chaosLerp = schema.chaosLerp || ((det, chaos, r) => det + (chaos - det) * (r / 100));
    const mixRand = schema.mixRandomness || ((base, spread, r) => base + (Math.random() - 0.5) * 2 * spread * (r / 100));
    let w = 0; let h = 0;
    let stars = [];
    let columns = [];
    let comets = [];
    let lastComet = 0;
    const glyphs = 'アイウエオカキクケコ0123456789ABCDEF<>{}[]';
    const binaryGlyphSets = ['01', '01234567', '0123456789', '0123456789ABCDEF'];
    const speedMult = () => getProps().speedMult || 1;
    const randAmt = () => getProps().rand || 0;
    const randPct = () => randAmt() * 100;
    const intenseNorm = () => {
      const v = getProps().intensity;
      return (v == null ? 50 : v) / 100;
    };
    const ink = () => {
      const p = getProps();
      const base = (p.wp && schema.resolveWallpaperCanvasInk)
        ? schema.resolveWallpaperCanvasInk(p.theme, p.rgb, p.intensity, p.pattern)
        : { r: p.rgb.r, g: p.rgb.g, b: p.rgb.b, hi: [255, 255, 255], flash: 0.12, alphaBoost: 1 };
      const acc = p.accentRgb || p.rgb;
      base.hi = [
        Math.min(255, Math.round((acc.r + 255) * 0.55)),
        Math.min(255, Math.round((acc.g + 255) * 0.52)),
        Math.min(255, Math.round((acc.b + 255) * 0.58)),
      ];
      return base;
    };
    const vary = (base, spread) => mixRand(base, base * spread, randPct());
    const baseColSpeed = () => {
      const r = randAmt();
      const det = 1.2 + intenseNorm() * 2.2;
      const chaos = 0.4 + Math.random() * 5.8;
      return vary(chaosLerp(det, chaos, randPct()), 0.35);
    };
    const baseTwSpd = () => vary(0.015 + Math.random() * 0.03, 0.5);
    const pickBinaryGlyphs = () => {
      const r = randAmt();
      const base = getProps().wp.numberGlyphs || '01';
      if (r >= 0.98) return binaryGlyphSets[Math.floor(Math.random() * binaryGlyphSets.length)];
      if (r > 0.35 && Math.random() < r * 0.65) {
        return binaryGlyphSets[Math.floor(Math.random() * binaryGlyphSets.length)];
      }
      return base;
    };
    const rainDropVelocity = () => {
      const p = getProps();
      const detVx = p.wp.rainVecX != null ? p.wp.rainVecX : 0;
      const detVy = p.wp.rainVecY != null ? p.wp.rainVecY : 1;
      const r = randAmt();
      if (r >= 0.98) {
        const angle = (Math.random() - 0.5) * Math.PI * 0.9;
        return { vx: Math.sin(angle) * 0.85, vy: Math.abs(Math.cos(angle)) + 0.2 };
      }
      if ((p.wp.rainDirection || 'down') === 'down') {
        const vxVar = (Math.random() - 0.5) * (0.22 + randPct() * 0.38);
        const chaosVx = (Math.random() - 0.5) * 1.4;
        return {
          vx: vary(chaosLerp(vxVar, chaosVx, randPct()), 0.35),
          vy: 1,
        };
      }
      const chaosAngle = (Math.random() - 0.5) * Math.PI * 0.55;
      const chaosVx = detVx + Math.sin(chaosAngle) * 0.35;
      const chaosVy = Math.max(0.35, detVy + (Math.random() - 0.5) * 0.18);
      const cLen = Math.hypot(chaosVx, chaosVy) || 1;
      return {
        vx: vary(chaosLerp(detVx, chaosVx / cLen, randPct()), 0.35),
        vy: Math.max(0.35, vary(chaosLerp(detVy, chaosVy / cLen, randPct()), 0.25)),
      };
    };
    const cometVelocity = () => {
      const p = getProps();
      const r = randAmt();
      const detVx = (p.wp.cometVecX != null ? p.wp.cometVecX : 1) * 4.5;
      const detVy = (p.wp.cometVecY != null ? p.wp.cometVecY : 0.35) * 4.5;
      if (r >= 0.98) {
        const angle = Math.random() * Math.PI * 2;
        const spd = 3.2 + Math.random() * 4.2;
        return { vx: Math.cos(angle) * spd, vy: Math.sin(angle) * spd };
      }
      const chaosAngle = Math.random() * Math.PI * 2;
      const chaosSpd = 2.5 + Math.random() * 3.8;
      const chaosVx = Math.cos(chaosAngle) * chaosSpd;
      const chaosVy = Math.sin(chaosAngle) * chaosSpd;
      return {
        vx: vary(chaosLerp(detVx, chaosVx, randPct()), 0.35),
        vy: vary(chaosLerp(detVy, chaosVy, randPct()), 0.3),
      };
    };

    const seedStars = () => {
      stars = [];
      const p = getProps();
      const n = p.wp.starCount || 40;
      const scale = p.wp.starScale || 1;
      for (let i = 0; i < n; i++) {
        stars.push({
          x: Math.random() * w,
          y: Math.random() * h,
          r: (1.2 + Math.random() * (2.8 + randAmt() * 1.6)) * scale,
          tw: Math.random() * Math.PI * 2,
          twSpd: baseTwSpd(),
          bright: 0.35 + Math.random() * (0.65 + randAmt() * 0.25),
          respawn: Math.random() * 6000,
        });
      }
    };

    const seedColumns = () => {
      columns = [];
      const cols = getProps().wp.columnCount || 30;
      const gap = w / cols;
      for (let i = 0; i < cols; i++) {
        const stagger = chaosLerp(0.28, 0.85, randPct());
        columns.push({
          x: i * gap + gap * 0.5 + (Math.random() - 0.5) * gap * stagger * 0.45,
          y: Math.random() * (h * (1.1 + stagger * 0.55)) - h * (0.12 + stagger * 0.42),
          speed: baseColSpeed(),
          len: 8 + Math.floor(Math.random() * (14 + randAmt() * 14)),
          chars: Array.from({ length: 24 }, () => glyphs[Math.floor(Math.random() * glyphs.length)]),
          swapAt: Math.random() * chaosLerp(120, 18, randPct()),
        });
      }
    };

    let rainDrops = [];
    let binaryRows = [];
    let nebulaBlobs = [];
    let circuitPaths = [];
    let circuitPulses = [];
    let circuitCell = 44;
    let circuitPads = [];
    let floatParticles = [];
    let morphBlobs = [];
    let morphTick = 0;
    let fluidCoreTick = 0;
    let fluidCoreRot = 0;
    let honeyCells = [];
    let honeyGlowNow = 0;
    let snowFlakes = [];
    let ripples = [];
    let fireflies = [];
    let lastRippleSpawn = 0;
    let pointer = { x: 0, y: 0, px: 0, py: 0, down: false, speed: 0, active: false, lastMoveAt: 0 };
    const RIPPLE_POOL_MOVE_THRESHOLD = 0.75;
    const RIPPLE_POOL_SETTLE_MS = 50;
    let reducedMotion = false;
    let lastLightning = 0;
    let lastFrame = 0;
    let nextStrikeGap = null;
    let lightningFlash = 0;
    let boltFade = 0;
    let lightningBolts = [];

    const resetRainDrop = (d) => {
      const vx = d.vx != null ? d.vx : 0;
      const margin = d.len + Math.random() * 40 * (1 + randAmt());
      d.y = -margin;
      if (vx < -0.12) d.x = w * (0.25 + Math.random() * 0.85);
      else if (vx > 0.12) d.x = Math.random() * w * 0.85;
      else d.x = Math.random() * w;
      if (randAmt() > 0.08) {
        d.speed = vary(3.5 + Math.random() * (6 + intenseNorm() * 4), 0.45);
        if (randAmt() > 0.25) {
          const vel = rainDropVelocity();
          d.vx = vel.vx;
          d.vy = vel.vy;
        }
      }
    };

    const seedRain = () => {
      rainDrops = [];
      const n = getProps().wp.rainDropCount || 120;
      for (let i = 0; i < n; i++) {
        const vel = rainDropVelocity();
        rainDrops.push({
          x: Math.random() * w,
          y: Math.random() * h,
          len: 6 + Math.random() * (14 + intenseNorm() * 12),
          speed: vary(3.5 + Math.random() * (6 + intenseNorm() * 4), 0.45),
          w: 0.5 + Math.random() * (0.9 + intenseNorm() * 0.6),
          vx: vel.vx,
          vy: vel.vy,
        });
      }
    };

    const seedBinary = () => {
      binaryRows = [];
      const p = getProps();
      const rows = p.wp.binaryRowCount || 20;
      const rowH = h / rows;
      const glyphs = p.wp.numberGlyphs || '01';
      for (let i = 0; i < rows; i++) {
        const rowGlyphs = pickBinaryGlyphs();
        binaryRows.push({
          y: i * rowH + rowH * 0.5,
          x: Math.random() * w * (1 + randAmt() * 0.35),
          speed: vary(chaosLerp(1.8 + intenseNorm() * 1.6, 0.5 + Math.random() * 4.2, randPct()), 0.4),
          len: 24 + Math.floor(Math.random() * (40 + intenseNorm() * 24)),
          chars: Array.from({ length: 64 }, () => rowGlyphs[Math.floor(Math.random() * rowGlyphs.length)]),
        });
      }
    };

    const seedNebula = () => {
      nebulaBlobs = [];
      const n = getProps().wp.nebulaBlobCount || 4;
      for (let i = 0; i < n; i++) {
        nebulaBlobs.push({
          x: Math.random() * w,
          y: Math.random() * h,
          r: Math.min(w, h) * (0.16 + Math.random() * (0.24 + intenseNorm() * 0.12)),
          phase: Math.random() * Math.PI * 2,
          driftX: (Math.random() - 0.5) * (0.35 + randAmt() * 0.55),
          driftY: (Math.random() - 0.5) * (0.22 + randAmt() * 0.35),
        });
      }
    };

    const circuitGridPt = (gx, gy, cell, ox, oy) => ({ x: ox + gx * cell, y: oy + gy * cell });

    const buildCircuitPath = (gx0, gy0, gx1, gy1, cell, ox, oy, allowDiag) => {
      const pts = [circuitGridPt(gx0, gy0, cell, ox, oy)];
      let gx = gx0;
      let gy = gy0;
      let guard = 0;
      while ((gx !== gx1 || gy !== gy1) && guard++ < 64) {
        const dx = gx1 - gx;
        const dy = gy1 - gy;
        const moves = [];
        if (dx !== 0) moves.push({ gx: gx + Math.sign(dx), gy });
        if (dy !== 0) moves.push({ gx, gy: gy + Math.sign(dy) });
        if (allowDiag && dx !== 0 && dy !== 0 && Math.abs(dx) === Math.abs(dy)) {
          moves.push({ gx: gx + Math.sign(dx), gy: gy + Math.sign(dy) });
        }
        const pick = moves[Math.floor(Math.random() * moves.length)];
        if (!pick) break;
        gx = pick.gx;
        gy = pick.gy;
        const last = pts[pts.length - 1];
        const next = circuitGridPt(gx, gy, cell, ox, oy);
        if (Math.hypot(next.x - last.x, next.y - last.y) < 0.5) break;
        pts.push(next);
      }
      return pts;
    };

    const measureCircuitPath = (pts) => {
      const segs = [];
      let total = 0;
      for (let i = 1; i < pts.length; i++) {
        const len = Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
        segs.push({ a: pts[i - 1], b: pts[i], len, start: total });
        total += len;
      }
      return { segs, totalLen: total };
    };

    const seedCircuits = () => {
      circuitPaths = [];
      circuitPulses = [];
      circuitPads = [];
      const p = getProps();
      circuitCell = p.wp.circuitCellSize || Math.max(28, Math.round(52 - intenseNorm() * 22));
      const cell = circuitCell;
      const cols = Math.max(4, Math.ceil(w / cell) + 1);
      const rows = Math.max(4, Math.ceil(h / cell) + 1);
      const ox = (w - (cols - 1) * cell) * 0.5;
      const oy = (h - (rows - 1) * cell) * 0.5;
      const pathCount = p.wp.circuitPathCount || Math.round(10 + intenseNorm() * 32);
      const padSet = new Set();

      for (let i = 0; i < pathCount; i++) {
        const gx0 = Math.floor(Math.random() * cols);
        const gy0 = Math.floor(Math.random() * rows);
        const gx1 = Math.floor(Math.random() * cols);
        const gy1 = Math.floor(Math.random() * rows);
        const allowDiag = Math.random() < 0.55 + randAmt() * 0.35;
        const pts = buildCircuitPath(gx0, gy0, gx1, gy1, cell, ox, oy, allowDiag);
        if (pts.length < 2) continue;
        const measured = measureCircuitPath(pts);
        if (measured.totalLen < cell * 0.8) continue;
        circuitPaths.push({ points: pts, ...measured });
        pts.forEach((pt) => {
          const key = Math.round(pt.x) + ',' + Math.round(pt.y);
          if (!padSet.has(key)) {
            padSet.add(key);
            circuitPads.push({ x: pt.x, y: pt.y, r: 2.2 + Math.random() * 1.4 });
          }
        });
      }

      circuitPaths.forEach((path, idx) => {
        const pulseN = Math.random() < 0.55 + intenseNorm() * 0.35 ? 1 : 2;
        for (let j = 0; j < pulseN; j++) {
          circuitPulses.push({
            pathIdx: idx,
            t: Math.random(),
            speed: vary(0.0018 + Math.random() * 0.0038, 0.45) * speedMult(),
            tailFrac: 0.07 + Math.random() * 0.11,
            phase: Math.random() * Math.PI * 2,
          });
        }
      });
    };

    const circuitPointAtDist = (path, dist) => {
      const d = Math.max(0, Math.min(path.totalLen, dist));
      for (let i = 0; i < path.segs.length; i++) {
        const seg = path.segs[i];
        if (d <= seg.start + seg.len || i === path.segs.length - 1) {
          const local = Math.max(0, Math.min(seg.len, d - seg.start));
          const ratio = seg.len > 0 ? local / seg.len : 0;
          return {
            x: seg.a.x + (seg.b.x - seg.a.x) * ratio,
            y: seg.a.y + (seg.b.y - seg.a.y) * ratio,
          };
        }
      }
      const last = path.points[path.points.length - 1];
      return { x: last.x, y: last.y };
    };

    const circuitPointsBetween = (path, distStart, distEnd) => {
      if (path.totalLen <= 0 || distEnd <= distStart) return [];
      const a = Math.max(0, distStart);
      const b = Math.min(path.totalLen, distEnd);
      const pts = [circuitPointAtDist(path, a)];
      path.segs.forEach((seg) => {
        const segEnd = seg.start + seg.len;
        if (segEnd > a + 0.5 && segEnd <= b + 0.5) {
          pts.push({ x: seg.b.x, y: seg.b.y });
        }
      });
      const endPt = circuitPointAtDist(path, b);
      const last = pts[pts.length - 1];
      if (Math.hypot(endPt.x - last.x, endPt.y - last.y) > 0.5) pts.push(endPt);
      return pts;
    };

    const drawCircuitLayer = (colors, aBase) => {
      const traceA = aBase * (0.16 + intenseNorm() * 0.22);
      const padA = aBase * (0.28 + intenseNorm() * 0.18);
      ctx.save();
      ctx.setTransform(1, 0, -0.32, 0.86, w * 0.14, h * 0.06);
      ctx.lineJoin = 'miter';
      ctx.lineCap = 'square';
      circuitPaths.forEach((path) => {
        ctx.beginPath();
        path.points.forEach((pt, i) => { if (i === 0) ctx.moveTo(pt.x, pt.y); else ctx.lineTo(pt.x, pt.y); });
        ctx.strokeStyle = `rgba(${colors.r},${colors.g},${colors.b},${traceA})`;
        ctx.lineWidth = 1.1;
        ctx.stroke();
      });
      circuitPads.forEach((pad) => {
        ctx.beginPath();
        ctx.arc(pad.x, pad.y, pad.r, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(${colors.r},${colors.g},${colors.b},${padA})`;
        ctx.lineWidth = 1;
        ctx.stroke();
      });
      circuitPulses.forEach((pulse) => {
        const path = circuitPaths[pulse.pathIdx];
        if (!path || path.totalLen <= 0) return;
        pulse.t += pulse.speed * (1 + Math.sin(pulse.phase + performance.now() * 0.0004) * randAmt() * 0.08);
        const headDist = ((pulse.t % 1) + 1) % 1 * path.totalLen;
        const tailDist = Math.max(0, headDist - pulse.tailFrac * path.totalLen);
        const pts = circuitPointsBetween(path, tailDist, headDist);
        if (pts.length < 2) return;
        const head = pts[pts.length - 1];
        ctx.lineWidth = 2.2;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.shadowColor = `rgba(${colors.r},${colors.g},${colors.b},0.95)`;
        ctx.shadowBlur = 10 + intenseNorm() * 14;
        for (let i = 0; i < pts.length - 1; i++) {
          const frac = (i + 1) / (pts.length - 1);
          const segA = aBase * (0.08 + frac * 0.92);
          ctx.strokeStyle = `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${segA})`;
          ctx.beginPath();
          ctx.moveTo(pts[i].x, pts[i].y);
          ctx.lineTo(pts[i + 1].x, pts[i + 1].y);
          ctx.stroke();
        }
        ctx.shadowBlur = 0;
        ctx.beginPath();
        ctx.fillStyle = `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${aBase * 0.95})`;
        ctx.arc(head.x, head.y, 2.4, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.restore();
      const vig = ctx.createRadialGradient(w * 0.5, h * 0.48, Math.min(w, h) * 0.18, w * 0.5, h * 0.48, Math.max(w, h) * 0.72);
      vig.addColorStop(0, 'rgba(0,0,0,0)');
      vig.addColorStop(0.72, 'rgba(0,0,0,0.08)');
      vig.addColorStop(1, 'rgba(0,0,0,0.42)');
      ctx.fillStyle = vig;
      ctx.fillRect(0, 0, w, h);
    };

    const hash2 = (i, j) => {
      const x = Math.sin(i * 127.1 + j * 311.7) * 43758.5453;
      return x - Math.floor(x);
    };

    const seedFloatParticles = () => {
      floatParticles = [];
      const p = getProps();
      const density = (p.wp.particleDensity != null ? p.wp.particleDensity : 35) / 100;
      const count = p.wp.particleCount || Math.min(90, Math.round(8 + Math.pow(density, 1.35) * 72));
      const sizeScale = p.wp.particleSizeScale || 1;
      const opNorm = p.wp.particleOpacityNorm != null ? p.wp.particleOpacityNorm : 0.7;
      const driftX = p.wp.particleDriftX != null ? p.wp.particleDriftX : 0;
      const driftY = p.wp.particleDriftY != null ? p.wp.particleDriftY : -1;
      const baseSpd = 0.14 + intenseNorm() * 0.32;
      for (let i = 0; i < count; i++) {
        const h1 = hash2(i, 1);
        const h2 = hash2(i, 2);
        const h3 = hash2(i, 3);
        const h4 = hash2(i, 4);
        const h5 = hash2(i, 5);
        const x = ((i * 0.6180339887 + h1 * 0.37) % 1) * w;
        const y = ((i * 0.3819660112 + h2 * 0.53) % 1) * h;
        const angleChaos = (Math.random() - 0.5) * Math.PI * 2;
        const detAngle = Math.atan2(driftY, driftX || -0.001);
        const angle = chaosLerp(detAngle, angleChaos, randPct());
        const spd = vary(baseSpd * (0.42 + h3 * 0.95), 0.55);
        floatParticles.push({
          x,
          y,
          vx: Math.cos(angle) * spd,
          vy: Math.sin(angle) * spd,
          r: (1.1 + h4 * 2.6) * sizeScale,
          alpha: (0.32 + h5 * 0.58) * opNorm,
          tw: h1 * Math.PI * 2,
          twSpd: 0.007 + h2 * 0.022,
        });
      }
    };

    const drawFloatParticles = (colors, aBase, sm) => {
      floatParticles.forEach((pt) => {
        pt.x += pt.vx * sm;
        pt.y += pt.vy * sm;
        if (pt.x < -pt.r) pt.x += w + pt.r * 2;
        if (pt.x > w + pt.r) pt.x -= w + pt.r * 2;
        if (pt.y < -pt.r) pt.y += h + pt.r * 2;
        if (pt.y > h + pt.r) pt.y -= h + pt.r * 2;
        pt.tw += pt.twSpd * sm;
        const flick = 0.7 + Math.sin(pt.tw) * 0.3;
        const a = aBase * pt.alpha * flick;
        ctx.beginPath();
        ctx.fillStyle = `rgba(${colors.r},${colors.g},${colors.b},${a})`;
        ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
        ctx.fill();
        if (pt.r > 1.8) {
          ctx.beginPath();
          ctx.fillStyle = `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${a * 0.2})`;
          ctx.arc(pt.x, pt.y, pt.r * 2.3, 0, Math.PI * 2);
          ctx.fill();
        }
      });
    };

    const seedMorphGeo = () => {
      morphBlobs = [];
      morphTick = 0;
      const n = Math.round(3 + intenseNorm() * 1.5);
      const minDim = Math.min(w, h);
      const rAmt = randAmt();
      for (let i = 0; i < n; i++) {
        morphBlobs.push({
          hx: w * (0.2 + hash2(i, 3) * 0.6),
          hy: h * (0.18 + hash2(i, 11) * 0.64),
          r: minDim * (0.22 + hash2(i, 19) * (0.14 + intenseNorm() * 0.1)),
          phase: hash2(i, 7) * Math.PI * 2,
          freqX: 0.28 + hash2(i, 13) * 0.42 + rAmt * 0.18,
          freqY: 0.22 + hash2(i, 17) * 0.38 + rAmt * 0.15,
          ampX: minDim * (0.06 + hash2(i, 23) * 0.08 + intenseNorm() * 0.04),
          ampY: minDim * (0.05 + hash2(i, 29) * 0.07 + intenseNorm() * 0.035),
          pulsePhase: hash2(i, 31) * Math.PI * 2,
          pulseRate: 0.4 + hash2(i, 37) * 0.35,
        });
      }
    };

    const fluidRadiusAt = (theta, t, morphRate, baseR, intense, rAmt) => {
      const m = t * morphRate;
      const lobe1 = 0.11 + intense * 0.07 + rAmt * 0.05;
      const lobe2 = 0.08 + intense * 0.05 + rAmt * 0.035;
      const lobe3 = 0.055 + intense * 0.04 + rAmt * 0.02;
      const flow = 0.045 * Math.sin(m * 0.65 + theta * 2.2);
      return baseR * (1
        + lobe1 * Math.sin(3 * theta + m)
        + lobe2 * Math.sin(5 * theta - m * 1.18)
        + lobe3 * Math.cos(2 * theta + m * 0.92)
        + flow);
    };

    const traceFluidBlob = (t, morphRate, scale, intense, rAmt) => {
      const steps = 160;
      const baseR = scale;
      ctx.beginPath();
      for (let i = 0; i <= steps; i++) {
        const theta = (i / steps) * Math.PI * 2;
        const r = fluidRadiusAt(theta, t, morphRate, baseR, intense, rAmt);
        const x = Math.cos(theta) * r;
        const y = Math.sin(theta) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    };

    const seedFluidCore = () => {
      fluidCoreTick = 0;
      fluidCoreRot = 0;
    };

    const drawFluidCore = (colors, aBase, sm) => {
      const p = getProps();
      const morphMult = (p.wp.fluidMorphMult != null ? p.wp.fluidMorphMult : 0.6) * (reducedMotion ? 0.1 : 1);
      const rotMult = reducedMotion ? 0.08 : 1;
      fluidCoreTick += 0.014 * morphMult * sm;
      fluidCoreRot += 0.0028 * rotMult * sm;
      const cx = w * 0.5;
      const cy = h * 0.5;
      const minDim = Math.min(w, h);
      const baseR = minDim * (p.wp.fluidScale != null ? p.wp.fluidScale : 0.28);
      const intense = intenseNorm();
      const rAmt = randAmt();
      const light = p.theme === 'light';
      const t = fluidCoreTick;
      const morphRate = morphMult;
      const gx = baseR * 0.1 * Math.sin(t * 0.55);
      const gy = -baseR * 0.08 * Math.cos(t * 0.48);

      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(fluidCoreRot);
      ctx.globalCompositeOperation = light ? 'multiply' : 'screen';

      traceFluidBlob(t, morphRate, baseR * 1.42, intense, rAmt);
      const haloGrd = ctx.createRadialGradient(0, 0, baseR * 0.15, 0, 0, baseR * 1.55);
      haloGrd.addColorStop(0, `rgba(${colors.r},${colors.g},${colors.b},${aBase * (light ? 0.1 : 0.16)})`);
      haloGrd.addColorStop(0.55, `rgba(${colors.r},${colors.g},${colors.b},${aBase * (light ? 0.05 : 0.08)})`);
      haloGrd.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = haloGrd;
      ctx.shadowColor = `rgba(${colors.r},${colors.g},${colors.b},${light ? 0.3 : 0.5})`;
      ctx.shadowBlur = baseR * 0.22 * (1 + intense * 0.45);
      ctx.fill();

      traceFluidBlob(t, morphRate, baseR, intense, rAmt);
      const bodyGrd = ctx.createRadialGradient(gx, gy, 0, gx * 0.35, gy * 0.35, baseR * 1.08);
      bodyGrd.addColorStop(0, `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${aBase * (light ? 0.58 : 0.52)})`);
      bodyGrd.addColorStop(0.32, `rgba(${colors.r},${colors.g},${colors.b},${aBase * (light ? 0.4 : 0.34)})`);
      bodyGrd.addColorStop(0.68, `rgba(${colors.r},${colors.g},${colors.b},${aBase * (light ? 0.16 : 0.14)})`);
      bodyGrd.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = bodyGrd;
      ctx.shadowBlur = baseR * 0.14 * (1 + intense * 0.35);
      ctx.fill();

      ctx.shadowBlur = 0;
      traceFluidBlob(t + 0.35, morphRate * 1.15, baseR * 0.52, intense, rAmt * 0.45);
      const innerGrd = ctx.createRadialGradient(
        gx * 0.6, gy * 0.6, 0,
        gx * 0.25, gy * 0.25, baseR * 0.58,
      );
      innerGrd.addColorStop(0, `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${aBase * (light ? 0.42 : 0.36)})`);
      innerGrd.addColorStop(0.5, `rgba(${colors.r},${colors.g},${colors.b},${aBase * (light ? 0.18 : 0.14)})`);
      innerGrd.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = innerGrd;
      ctx.fill();

      ctx.restore();
    };

    const drawMorphGeo = (colors, aBase, sm) => {
      const motion = reducedMotion ? sm * 0.12 : sm;
      morphTick += 0.016 * motion;
      const t = morphTick;
      const light = getProps().theme === 'light';
      const rAmt = randAmt();

      ctx.save();
      ctx.globalCompositeOperation = light ? 'multiply' : 'screen';
      morphBlobs.forEach((b) => {
        const wobble = 1 + Math.sin(t * b.pulseRate + b.pulsePhase) * (0.08 + rAmt * 0.06);
        const x = b.hx + Math.sin(t * b.freqX + b.phase) * b.ampX + Math.cos(t * b.freqY * 0.62 + b.phase) * b.ampX * 0.35;
        const y = b.hy + Math.cos(t * b.freqY + b.phase * 1.1) * b.ampY + Math.sin(t * b.freqX * 0.78 + b.phase) * b.ampY * 0.4;
        const rad = b.r * wobble;
        const coreA = aBase * (light ? 0.42 + intenseNorm() * 0.28 : 0.38 + intenseNorm() * 0.24);
        const midA = aBase * (light ? 0.22 + intenseNorm() * 0.16 : 0.16 + intenseNorm() * 0.12);
        const edgeA = aBase * (light ? 0.08 + intenseNorm() * 0.06 : 0.05 + intenseNorm() * 0.04);
        const grd = ctx.createRadialGradient(x, y, 0, x, y, rad);
        grd.addColorStop(0, `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${coreA})`);
        grd.addColorStop(0.38, `rgba(${colors.r},${colors.g},${colors.b},${midA})`);
        grd.addColorStop(0.72, `rgba(${colors.r},${colors.g},${colors.b},${edgeA})`);
        grd.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grd;
        ctx.beginPath();
        ctx.arc(x, y, rad, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.restore();
    };

    const flatTopHexCorners = (cx, cy, r) => {
      const hw = Math.sqrt(3) * r;
      return [
        [cx, cy - r],
        [cx + hw / 2, cy - r / 2],
        [cx + hw / 2, cy + r / 2],
        [cx, cy + r],
        [cx - hw / 2, cy + r / 2],
        [cx - hw / 2, cy - r / 2],
      ];
    };

    const seedHoneycombGlow = () => {
      honeyCells = [];
      const p = getProps();
      const rowH = p.wp.size || 36;
      const r = rowH / 1.5;
      const colW = Math.sqrt(3) * r;
      const rowPitch = rowH;
      const cols = Math.ceil(w / colW) + 3;
      const rows = Math.ceil(h / rowPitch) + 3;
      for (let row = -1; row < rows; row++) {
        for (let col = -1; col < cols; col++) {
          const cx = col * colW + (row % 2 ? colW / 2 : 0) + colW / 2;
          const cy = row * rowPitch + r;
          const h0 = hash2(col, row);
          const h1 = hash2(col + 7, row + 11);
          const h2 = hash2(col + 19, row + 3);
          honeyCells.push({
            col,
            row,
            cx,
            cy,
            r,
            phase: h0 * Math.PI * 2,
            cycle: 2.2 + h1 * (5.8 + randAmt() * 4.2),
            sparkle: h2,
          });
        }
      }
    };

    const honeycombCellGlow = (cell, t, rAmt, now) => {
      const wave = Math.sin(t * ((Math.PI * 2) / cell.cycle) + cell.phase);
      let glow = Math.max(0, wave);
      glow = glow * glow;
      if (rAmt > 0.25 && hash2(cell.col + Math.floor(now / 420), cell.row + Math.floor(now / 680)) < rAmt * cell.sparkle * 0.14) {
        glow = Math.max(glow, 0.28 + cell.sparkle * 0.42);
      }
      return glow;
    };

    const drawHoneycombGlow = (colors, aBase, sm, now) => {
      honeyGlowNow = now;
      const intense = intenseNorm();
      const rAmt = randAmt();
      const t = (now / 1000) * (getProps().speedMult || 1);
      const rowStroke = aBase * (0.2 + intense * 0.16);
      const density = getProps().wp.honeycombGlowDensity != null ? getProps().wp.honeycombGlowDensity : 50;
      const maxFrac = 0.06 + (density / 100) * 0.44;
      const maxGlowCells = Math.max(1, Math.floor(honeyCells.length * maxFrac));
      const ranked = honeyCells.map((cell) => ({ cell, glow: honeycombCellGlow(cell, t, rAmt, now) }));
      ranked.sort((a, b) => b.glow - a.glow);
      const glowByCell = new Map();
      let lit = 0;
      ranked.forEach(({ cell, glow }) => {
        if (glow > 0.04 && lit < maxGlowCells) {
          glowByCell.set(cell, glow);
          lit += 1;
        } else {
          glowByCell.set(cell, 0);
        }
      });

      ctx.save();
      ctx.lineWidth = 0.85;
      ctx.lineJoin = 'round';
      honeyCells.forEach((cell) => {
        const corners = flatTopHexCorners(cell.cx, cell.cy, cell.r);
        const glow = glowByCell.get(cell) || 0;

        ctx.beginPath();
        corners.forEach((pt, i) => { if (i === 0) ctx.moveTo(pt[0], pt[1]); else ctx.lineTo(pt[0], pt[1]); });
        ctx.closePath();

        if (glow > 0.04) {
          const ga = aBase * glow * (0.42 + intense * 0.38);
          ctx.fillStyle = `rgba(${colors.r},${colors.g},${colors.b},${ga * 0.5})`;
          ctx.fill();
          ctx.shadowColor = `rgba(${colors.r},${colors.g},${colors.b},${ga * 0.85})`;
          ctx.shadowBlur = 6 + glow * 18;
          ctx.strokeStyle = `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${ga})`;
        } else {
          ctx.shadowBlur = 0;
          ctx.strokeStyle = `rgba(${colors.r},${colors.g},${colors.b},${rowStroke})`;
        }
        ctx.stroke();
        ctx.shadowBlur = 0;
      });
      ctx.restore();
    };

    const cursorStrength = () => {
      const p = getProps();
      const base = p.wp.cursorInteractNorm != null ? p.wp.cursorInteractNorm : 0.55;
      return reducedMotion ? base * 0.35 : base;
    };

    const targetSnowCount = () => {
      const p = getProps();
      const density = ((p.wp.cursorParticleDensity != null ? p.wp.cursorParticleDensity : 40) / 100) * 0.55
        + ((p.intensity == null ? 50 : p.intensity) / 100) * 0.45;
      return Math.max(12, Math.round(24 + density * 196));
    };

    const spawnSnowFlake = (fromTop) => ({
      x: Math.random() * w,
      y: fromTop ? -4 - Math.random() * 36 : Math.random() * h,
      r: 1 + Math.random() * 2.4,
      vy: 0.35 + Math.random() * 0.85,
      vx: (Math.random() - 0.5) * 0.35,
      settled: false,
      settleAge: 0,
      life: 0.55 + Math.random() * 0.45,
    });

    const respawnSnowFlake = (flake) => {
      flake.x = Math.random() * w;
      flake.y = -4 - Math.random() * 28;
      flake.settled = false;
      flake.settleAge = 0;
      flake.life = 0.55 + Math.random() * 0.45;
      flake.vy = 0.35 + Math.random() * 0.85;
      flake.vx = (Math.random() - 0.5) * 0.35;
    };

    const seedSnowInteractive = () => {
      snowFlakes = [];
      const n = targetSnowCount();
      for (let i = 0; i < n; i++) snowFlakes.push(spawnSnowFlake(i < n * 0.35));
    };

    const seedRipplePool = () => {
      ripples = [];
      lastRippleSpawn = 0;
    };

    const seedFireflies = () => {
      fireflies = [];
      const p = getProps();
      const density = ((p.wp.cursorParticleDensity != null ? p.wp.cursorParticleDensity : 40) / 100) * 0.5
        + intenseNorm() * 0.5;
      const n = Math.max(10, Math.round(16 + density * 64));
      for (let i = 0; i < n; i++) {
        fireflies.push({
          x: Math.random() * w,
          y: Math.random() * h,
          vx: (Math.random() - 0.5) * 0.22,
          vy: (Math.random() - 0.5) * 0.18,
          r: 1.2 + Math.random() * 2.4,
          tw: Math.random() * Math.PI * 2,
          twSpd: 0.012 + Math.random() * 0.02,
        });
      }
    };

    const drawSnowInteractive = (colors, aBase, sm) => {
      const p = getProps();
      const floor = h - 8;
      const strength = cursorStrength();
      const sweepBase = p.wp.cursorSweepPx || 48;
      const sweep = sweepBase * (0.65 + strength * 0.85 + Math.min(2.2, pointer.speed * 0.08));
      const target = targetSnowCount();

      snowFlakes.forEach((flake) => {
        if (!flake.settled) {
          flake.y += flake.vy * sm * (reducedMotion ? 0.35 : 1);
          flake.x += flake.vx * sm;
          if (flake.y >= floor - flake.r) {
            flake.y = floor - flake.r;
            flake.settled = true;
            flake.settleAge = 0;
          }
        } else {
          flake.settleAge = (flake.settleAge || 0) + sm;
          if (flake.settleAge > 90 + Math.random() * 120) respawnSnowFlake(flake);
        }
        if (pointer.active) {
          const dx = flake.x - pointer.x;
          const dy = flake.y - pointer.y;
          const dist = Math.hypot(dx, dy);
          if (dist < sweep) {
            const push = (1 - dist / sweep) * strength * (0.35 + pointer.speed * 0.04);
            flake.x += (dx / (dist || 1)) * push * 12 * sm;
            flake.y += (dy / (dist || 1)) * push * 8 * sm;
            if (push > 0.25) {
              flake.settled = false;
              flake.settleAge = 0;
              flake.life -= push * 0.08;
            }
          }
        }
        if (flake.life <= 0 || flake.y > h + 24 || flake.x < -40 || flake.x > w + 40) {
          respawnSnowFlake(flake);
        }
        const a = aBase * flake.life * 0.85;
        ctx.beginPath();
        ctx.fillStyle = `rgba(${colors.r},${colors.g},${colors.b},${a})`;
        ctx.arc(flake.x, flake.y, flake.r, 0, Math.PI * 2);
        ctx.fill();
      });

      while (snowFlakes.length < target) snowFlakes.push(spawnSnowFlake(true));
      while (snowFlakes.length > target + 24) snowFlakes.shift();
    };

    const drawRipplePool = (colors, aBase, sm, now) => {
      const strength = cursorStrength();
      const gridA = aBase * (0.06 + intenseNorm() * 0.08);
      ctx.save();
      ctx.strokeStyle = `rgba(${colors.r},${colors.g},${colors.b},${gridA})`;
      ctx.lineWidth = 0.6;
      const step = 28 + intenseNorm() * 18;
      for (let y = step * 0.5; y < h; y += step) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(w, y);
        ctx.stroke();
      }
      ctx.restore();

      const ripplePoolMoving = pointer.active && !reducedMotion
        && (now - (pointer.lastMoveAt || 0)) < RIPPLE_POOL_SETTLE_MS;
      if (ripplePoolMoving && now - lastRippleSpawn > 120 - strength * 55) {
        lastRippleSpawn = now;
        ripples.push({
          x: pointer.x,
          y: pointer.y,
          r: 4,
          maxR: 48 + strength * 72 + pointer.speed * 0.35,
          life: 1,
        });
      }

      ripples = ripples.filter((rp) => {
        rp.r += (1.8 + strength * 1.4) * sm;
        rp.life -= 0.012 * sm;
        if (rp.life <= 0 || rp.r > rp.maxR) return false;
        const a = aBase * rp.life * (0.35 + strength * 0.35);
        ctx.beginPath();
        ctx.strokeStyle = `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${a})`;
        ctx.lineWidth = 1.2 + (1 - rp.r / rp.maxR) * 1.6;
        ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
        ctx.stroke();
        if (rp.r > 8) {
          ctx.beginPath();
          ctx.strokeStyle = `rgba(${colors.r},${colors.g},${colors.b},${a * 0.45})`;
          ctx.lineWidth = 0.8;
          ctx.arc(rp.x, rp.y, rp.r * 0.62, 0, Math.PI * 2);
          ctx.stroke();
        }
        return true;
      });
    };

    const drawFireflies = (colors, aBase, sm) => {
      const strength = cursorStrength();
      const fleeR = 72 + strength * 88;
      fireflies.forEach((fly) => {
        fly.tw += fly.twSpd * sm;
        fly.x += fly.vx * sm;
        fly.y += fly.vy * sm;
        if (pointer.active) {
          const dx = fly.x - pointer.x;
          const dy = fly.y - pointer.y;
          const dist = Math.hypot(dx, dy);
          if (dist < fleeR) {
            const push = (1 - dist / fleeR) * strength * 0.85;
            fly.vx += (dx / (dist || 1)) * push * 0.55;
            fly.vy += (dy / (dist || 1)) * push * 0.55;
          }
        }
        fly.vx *= 0.992;
        fly.vy *= 0.992;
        if (fly.x < -12) fly.x = w + 8;
        if (fly.x > w + 12) fly.x = -8;
        if (fly.y < -12) fly.y = h + 8;
        if (fly.y > h + 12) fly.y = -8;
        const flick = 0.45 + Math.sin(fly.tw) * 0.55;
        const a = aBase * flick * 0.8;
        const grd = ctx.createRadialGradient(fly.x, fly.y, 0, fly.x, fly.y, fly.r * 3.2);
        grd.addColorStop(0, `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${a})`);
        grd.addColorStop(0.35, `rgba(${colors.r},${colors.g},${colors.b},${a * 0.55})`);
        grd.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grd;
        ctx.beginPath();
        ctx.arc(fly.x, fly.y, fly.r * (0.8 + flick * 0.35), 0, Math.PI * 2);
        ctx.fill();
      });
    };

    const reseed = () => {
      const pat = getProps().pattern;
      if (pat === 'cosmos') seedStars();
      else if (pat === 'matrixrain') seedColumns();
      else if (pat === 'rain' || pat === 'thunderstorm') seedRain();
      else if (pat === 'binarystream') seedBinary();
      else if (pat === 'nebula') seedNebula();
      else if (pat === 'circuits') seedCircuits();
      else if (pat === 'particles') seedFloatParticles();
      else if (pat === 'morphgeo') seedMorphGeo();
      else if (pat === 'fluidcore') seedFluidCore();
      else if (pat === 'honeycombGlow') seedHoneycombGlow();
      else if (pat === 'snowinteractive') seedSnowInteractive();
      else if (pat === 'ripplepool') seedRipplePool();
      else if (pat === 'fireflies') seedFireflies();
    };

    let seedSignature = '';
    const syncSeed = () => {
      const p = getProps();
      const sig = [
        p.pattern, p.randomness, p.wp.starCount, p.wp.starScale, p.wp.columnCount, p.wp.rainDropCount, p.wp.rainVecX, p.wp.rainVecY,
        p.wp.binaryRowCount, p.wp.numberFormat, p.wp.binaryFontPx, p.wp.nebulaBlobCount,
        p.wp.circuitPathCount, p.wp.circuitCellSize,
        p.wp.cometDirection, p.wp.cometDensity, p.wp.rainDirection,
        p.wp.particleCount, p.wp.particleSize, p.wp.particleOpacity, p.wp.particleDrift,
        p.wp.cursorSnowCount, p.wp.cursorParticleDensity, p.wp.cursorSweepPx,
      ].join('|');
      if (sig === seedSignature) return;
      seedSignature = sig;
      comets = [];
      reseed();
    };

    const measure = () => {
      const parent = canvas.parentElement;
      w = window.innerWidth || (parent && parent.clientWidth) || 800;
      h = window.innerHeight || (parent && parent.clientHeight) || 600;
      if (w < 2) w = window.innerWidth || 800;
      if (h < 2) h = window.innerHeight || 600;
      canvas.width = w;
      canvas.height = h;
      reseed();
    };

    const computeStrikeGap = () => {
      const baseMs = Math.max(240, ((getProps().wp.lightningInterval || 4) * 1000) / speedMult());
      const spread = chaosLerp(0.35, 0.95, randPct());
      return baseMs * (1 + (Math.random() - 0.5) * 2 * spread);
    };

    const lightningStrikeCount = () => getProps().wp.lightningStrikeCount || 1;
    const lightningBranchDepth = () => getProps().wp.lightningBranchDepth || 1;
    const lightningBranchChance = () => getProps().wp.lightningBranchChance != null ? getProps().wp.lightningBranchChance : 0.12;
    const lightningMaxBranches = () => getProps().wp.lightningMaxBranches || 2;

    const spawnLightningBranches = (startX, startY, depth, maxDepth, branchBudget, drift) => {
      const paths = [];
      const main = [{ x: startX, y: startY }];
      let px = startX;
      let py = startY;
      const jag = 18 + randAmt() * 24 + intenseNorm() * 18;
      const stepY = 12 + Math.random() * (28 + randAmt() * 22);
      const endY = startY + (h - startY) * (0.32 + Math.random() * (0.48 + randAmt() * 0.14));
      const branchProb = lightningBranchChance() * (0.55 + depth * 0.22);
      let branchesLeft = branchBudget;

      while (py < endY) {
        px += drift + (Math.random() - 0.5) * jag;
        py += stepY * (0.75 + Math.random() * 0.55);
        main.push({ x: px, y: py });

        if (depth < maxDepth && branchesLeft > 0 && Math.random() < branchProb) {
          branchesLeft -= 1;
          const childDrift = (Math.random() - 0.5) * jag * (1.2 + intenseNorm() * 0.8);
          const childBudget = Math.max(1, Math.ceil(branchesLeft * (0.35 + Math.random() * 0.45)));
          paths.push(...spawnLightningBranches(px, py, depth + 1, maxDepth, childBudget, childDrift));
        }
        if (py > h * 0.92) break;
      }
      paths.unshift({ points: main, depth });
      return paths;
    };

    const spawnLightningBoltAt = (sx) => spawnLightningBranches(
      sx,
      0,
      0,
      lightningBranchDepth(),
      lightningMaxBranches(),
      0,
    );

    const spawnLightningStrike = () => {
      const count = lightningStrikeCount();
      const bolts = [];
      const usedX = [];
      for (let i = 0; i < count; i++) {
        let sx;
        let tries = 0;
        const edgePad = chaosLerp(0.04, 0.02, randPct());
        const minGap = w * chaosLerp(0.08, 0.04, randPct());
        do {
          sx = w * (edgePad + Math.random() * (1 - 2 * edgePad));
          tries += 1;
        } while (tries < 8 && usedX.some((ux) => Math.abs(ux - sx) < minGap));
        usedX.push(sx);
        bolts.push(spawnLightningBoltAt(sx));
      }
      return bolts;
    };

    const drawLightningBranch = (branch, colors, aBase, alphaScale, maxDepth) => {
      const points = branch.points;
      const depth = branch.depth;
      if (!points || points.length < 2 || alphaScale <= 0) return;
      const depthScale = 1 - (depth / (maxDepth + 1)) * 0.42;
      const coreW = (2 + intenseNorm() * 2.4) * depthScale;
      const glowW = (5 + intenseNorm() * 5) * depthScale;
      const coreAlpha = (0.82 + intenseNorm() * 0.16) * depthScale;
      const glowAlpha = (0.45 + intenseNorm() * 0.32) * depthScale;
      ctx.beginPath();
      points.forEach((p, i) => { if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y); });
      ctx.strokeStyle = `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${coreAlpha})`;
      ctx.lineWidth = coreW;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.shadowColor = `rgba(${colors.r},${colors.g},${colors.b},0.95)`;
      ctx.shadowBlur = (16 + intenseNorm() * 20) * depthScale;
      ctx.stroke();
      ctx.strokeStyle = `rgba(${colors.r},${colors.g},${colors.b},${glowAlpha})`;
      ctx.lineWidth = glowW;
      ctx.shadowBlur = (32 + intenseNorm() * 26) * depthScale;
      ctx.stroke();
    };

    const drawLightningBolts = (colors, aBase, alphaScale) => {
      if (!lightningBolts.length || alphaScale <= 0) return;
      const maxDepth = lightningBranchDepth();
      ctx.save();
      ctx.globalAlpha = aBase * alphaScale;
      lightningBolts.forEach((bolt) => {
        bolt.forEach((branch) => drawLightningBranch(branch, colors, aBase, alphaScale, maxDepth));
      });
      ctx.restore();
    };

    measure();
    pointer.x = w * 0.5;
    pointer.y = h * 0.35;
    pointer.px = pointer.x;
    pointer.py = pointer.y;
    try {
      reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (e) { reducedMotion = false; }
    const onPtrMove = (e) => {
      const speed = Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y);
      pointer.speed = speed;
      pointer.px = pointer.x;
      pointer.py = pointer.y;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
      if (speed > RIPPLE_POOL_MOVE_THRESHOLD) pointer.lastMoveAt = performance.now();
    };
    const onPtrDown = (e) => { pointer.down = true; onPtrMove(e); };
    const onPtrUp = () => { pointer.down = false; };
    window.addEventListener('pointermove', onPtrMove, { passive: true });
    window.addEventListener('pointerdown', onPtrDown, { passive: true });
    window.addEventListener('pointerup', onPtrUp, { passive: true });
    window.addEventListener('pointercancel', onPtrUp, { passive: true });
    let nextCometGap = (getProps().wp.cometInterval || 8) * 1000;
    lastComet = performance.now() - nextCometGap * 0.7;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro && canvas.parentElement) ro.observe(canvas.parentElement);
    window.addEventListener('resize', measure);

    const drawMoon = () => {
      const p = getProps();
      const brightNorm = (p.wp.bright != null ? p.wp.bright : (p.brightness == null ? 50 : p.brightness)) / 100;
      const mx = w * 0.78;
      const my = h * 0.13;
      const mr = Math.min(w, h) * 0.098 * (p.wp.moonScaleMult != null ? p.wp.moonScaleMult : 1);
      const moonAlpha = p.alpha * (0.5 + brightNorm * 0.5);

      ctx.save();
      ctx.globalAlpha = moonAlpha * 0.38;
      const halo = ctx.createRadialGradient(mx, my, mr * 0.55, mx, my, mr * 2.4);
      halo.addColorStop(0, 'rgba(230,235,245,0.55)');
      halo.addColorStop(0.45, 'rgba(190,200,220,0.12)');
      halo.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = halo;
      ctx.beginPath();
      ctx.arc(mx, my, mr * 2.4, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalAlpha = moonAlpha;
      ctx.fillStyle = 'rgba(236,240,248,0.94)';
      ctx.beginPath();
      ctx.arc(mx, my, mr, 0, Math.PI * 2);
      ctx.fill();

      const craters = [
        { dx: -0.22, dy: -0.12, r: 0.11 },
        { dx: 0.16, dy: 0.2, r: 0.075 },
        { dx: 0.04, dy: -0.26, r: 0.055 },
        { dx: -0.12, dy: 0.22, r: 0.045 },
      ];
      ctx.globalAlpha = moonAlpha * 0.28;
      craters.forEach((c) => {
        ctx.fillStyle = 'rgba(150,160,180,0.55)';
        ctx.beginPath();
        ctx.arc(mx + c.dx * mr, my + c.dy * mr, c.r * mr, 0, Math.PI * 2);
        ctx.fill();
      });

      ctx.globalAlpha = moonAlpha * 0.42;
      const lit = ctx.createLinearGradient(mx - mr, my - mr * 0.2, mx + mr * 0.35, my + mr * 0.15);
      lit.addColorStop(0, 'rgba(255,255,255,0.32)');
      lit.addColorStop(0.5, 'rgba(255,255,255,0.06)');
      lit.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = lit;
      ctx.beginPath();
      ctx.arc(mx, my, mr, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    };

    const cometSpawnPos = (dir) => {
      const r = randAmt();
      switch (dir) {
        case 'left-down':
          return {
            x: w * (0.45 + Math.random() * (0.55 + r * 0.12)),
            y: Math.random() * h * (0.3 + r * 0.15),
          };
        case 'right':
          return {
            x: -20 - Math.random() * w * 0.12,
            y: Math.random() * h,
          };
        case 'left':
          return {
            x: w + 20 + Math.random() * w * 0.12,
            y: Math.random() * h,
          };
        case 'up-right':
          return {
            x: Math.random() * w * (0.5 + r * 0.2),
            y: h * (0.55 + Math.random() * (0.4 + r * 0.1)),
          };
        case 'right-down':
        default:
          return {
            x: Math.random() * w * (0.5 + r * 0.2),
            y: Math.random() * h * (0.3 + r * 0.15),
          };
      }
    };

    const cometOffScreen = (c) => {
      const m = 120;
      if (c.vx > 0.05 && c.x > w + m) return true;
      if (c.vx < -0.05 && c.x < -m) return true;
      if (c.vy > 0.05 && c.y > h + m) return true;
      if (c.vy < -0.05 && c.y < -m) return true;
      return false;
    };

    const spawnComet = (now) => {
      if (now - lastComet < nextCometGap) return;
      lastComet = now;
      const iv = (getProps().wp.cometInterval || 8) * 1000;
      const varAmt = getProps().wp.cometIntervalVar || randAmt() * 0.55;
      nextCometGap = iv * (1 + (Math.random() - 0.5) * 2 * varAmt);
      const p = getProps();
      const r = randAmt();
      const dir = p.wp.cometDirection || 'right-down';
      const pos = r >= 0.98
        ? { x: Math.random() * w, y: Math.random() * h * 0.85 }
        : cometSpawnPos(dir);
      const vel = cometVelocity();
      comets.push({
        x: pos.x,
        y: pos.y,
        vx: vel.vx,
        vy: vel.vy,
        life: 1,
      });
    };

    const frame = (now) => {
      if (cancelled) return;
      if (document.hidden) {
        animRef.current = requestAnimationFrame(frame);
        return;
      }
      syncSeed();
      const p = getProps();
      const activePattern = p.pattern;
      const colors = ink();
      const aBase = Math.min(1, p.alpha * colors.alphaBoost);
      const sm = speedMult();
      ctx.clearRect(0, 0, w, h);
      if (activePattern === 'cosmos') {
        drawMoon();
        stars.forEach((s) => {
          s.tw += s.twSpd * sm;
          if (randAmt() > 0.05) {
            s.respawn -= 16;
            if (s.respawn <= 0) {
              s.x = Math.random() * w;
              s.y = Math.random() * h;
              s.twSpd = baseTwSpd();
              s.respawn = 4000 + Math.random() * 8000 * (1 - randAmt() * 0.35);
            }
          }
          const flicker = 0.55 + Math.sin(s.tw + s.r) * 0.45;
          const a = aBase * s.bright * flicker;
          ctx.beginPath();
          ctx.fillStyle = `rgba(${colors.r},${colors.g},${colors.b},${a})`;
          ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
          ctx.fill();
          if (s.r > 2.2) {
            ctx.beginPath();
            ctx.fillStyle = `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${a * 0.25})`;
            ctx.arc(s.x, s.y, s.r * 2.2, 0, Math.PI * 2);
            ctx.fill();
          }
        });
        spawnComet(now);
        comets = comets.filter((c) => {
          c.x += c.vx * sm;
          c.y += c.vy * sm;
          c.life -= 0.012 * sm;
          if (c.life <= 0 || cometOffScreen(c)) return false;
          const len = 60 + (p.intensity == null ? 50 : p.intensity);
          const spd = Math.hypot(c.vx, c.vy) || 1;
          const tailX = c.x - (c.vx / spd) * len;
          const tailY = c.y - (c.vy / spd) * len;
          const grd = ctx.createLinearGradient(c.x, c.y, tailX, tailY);
          grd.addColorStop(0, `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${aBase * c.life * 0.9})`);
          grd.addColorStop(0.4, `rgba(${colors.r},${colors.g},${colors.b},${aBase * c.life * 0.5})`);
          grd.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.strokeStyle = grd;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(c.x, c.y);
          ctx.lineTo(tailX, tailY);
          ctx.stroke();
          return true;
        });
      } else if (activePattern === 'matrixrain') {
        ctx.font = '14px "JetBrains Mono", monospace';
        columns.forEach((col) => {
          col.y += col.speed * sm;
          if (randAmt() > 0.05) {
            col.swapAt -= 1;
            if (col.swapAt <= 0) {
              const idx = Math.floor(Math.random() * col.chars.length);
              col.chars[idx] = glyphs[Math.floor(Math.random() * glyphs.length)];
              col.swapAt = 8 + Math.random() * (40 - randAmt() * 20);
            }
          }
          if (col.y - col.len * 16 > h) {
            col.y = Math.random() * -200 * (1 + randAmt() * 0.5);
            col.speed = baseColSpeed();
          }
          for (let j = 0; j < col.len; j++) {
            const cy = col.y - j * 16;
            if (cy < -20 || cy > h + 20) continue;
            const fade = j === 0 ? 1 : Math.max(0.08, 1 - j / col.len);
            ctx.fillStyle = j === 0
              ? `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${aBase * fade})`
              : `rgba(${colors.r},${colors.g},${colors.b},${aBase * fade * 0.75})`;
            const ch = col.chars[(Math.floor(col.y / 16) + j) % col.chars.length];
            ctx.fillText(ch, col.x, cy);
          }
        });
      } else if (activePattern === 'rain') {
        ctx.lineCap = 'round';
        const wp = getProps().wp;
        const fallbackVx = wp.rainVecX != null ? wp.rainVecX : 0;
        const fallbackVy = wp.rainVecY != null ? wp.rainVecY : 1;
        rainDrops.forEach((d) => {
          const vx = d.vx != null ? d.vx : fallbackVx;
          const vy = d.vy != null ? d.vy : fallbackVy;
          d.x += vx * d.speed * sm;
          d.y += vy * d.speed * sm;
          const m = d.len + 20;
          const offBottom = d.y > h + m;
          const offLeft = d.x < -m && vx < 0;
          const offRight = d.x > w + m && vx > 0;
          if (offBottom || offLeft || offRight) resetRainDrop(d);
          ctx.strokeStyle = `rgba(${colors.r},${colors.g},${colors.b},${aBase * (0.55 + intenseNorm() * 0.35)})`;
          ctx.lineWidth = d.w;
          ctx.beginPath();
          ctx.moveTo(d.x, d.y);
          ctx.lineTo(d.x + vx * d.len, d.y + vy * d.len);
          ctx.stroke();
        });
      } else if (activePattern === 'binarystream') {
        const fontPx = getProps().wp.binaryFontPx || 13;
        ctx.font = fontPx + 'px "JetBrains Mono", monospace';
        const charW = Math.max(7, Math.round(fontPx * 0.62));
        binaryRows.forEach((row) => {
          row.x += row.speed * sm;
          if (row.x > w + row.len * charW) row.x = -row.len * charW;
          for (let j = 0; j < row.len; j++) {
            const cx = row.x + j * charW;
            if (cx < -10 || cx > w + 10) continue;
            const fade = 0.25 + (j / row.len) * 0.75;
            ctx.fillStyle = j === row.len - 1
              ? `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${aBase * fade * 0.9})`
              : `rgba(${colors.r},${colors.g},${colors.b},${aBase * fade * 0.65})`;
            ctx.fillText(row.chars[j % row.chars.length], cx, row.y);
          }
        });
      } else if (activePattern === 'nebula') {
        const lightNebula = p.theme === 'light';
        nebulaBlobs.forEach((b) => {
          b.phase += (0.004 + randAmt() * 0.006) * sm;
          b.x += b.driftX * sm;
          b.y += b.driftY * sm;
          if (b.x < -b.r) b.x = w + b.r * 0.5;
          if (b.x > w + b.r) b.x = -b.r * 0.5;
          if (b.y < -b.r) b.y = h + b.r * 0.5;
          if (b.y > h + b.r) b.y = -b.r * 0.5;
          const pulse = 0.72 + Math.sin(b.phase) * (0.28 + randAmt() * 0.12);
          const rad = b.r * pulse;
          const coreA = aBase * (lightNebula ? 0.56 + intenseNorm() * 0.34 : 0.46 + intenseNorm() * 0.3);
          const midA = aBase * (lightNebula ? 0.3 + intenseNorm() * 0.22 : 0.2 + intenseNorm() * 0.16);
          const edgeA = aBase * (lightNebula ? 0.12 + intenseNorm() * 0.1 : 0.07 + intenseNorm() * 0.06);
          const grd = ctx.createRadialGradient(b.x, b.y, 0, b.x, b.y, rad);
          grd.addColorStop(0, `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${coreA})`);
          grd.addColorStop(0.34, `rgba(${colors.r},${colors.g},${colors.b},${midA})`);
          grd.addColorStop(0.72, `rgba(${colors.r},${colors.g},${colors.b},${edgeA})`);
          grd.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.fillStyle = grd;
          ctx.beginPath();
          ctx.arc(b.x, b.y, rad, 0, Math.PI * 2);
          ctx.fill();
        });
      } else if (activePattern === 'thunderstorm') {
        const dt = lastFrame ? Math.min(48, now - lastFrame) : 16;
        lastFrame = now;

        const stormAlpha = aBase * (0.1 + intenseNorm() * 0.14);
        const stormGrd = ctx.createLinearGradient(0, 0, 0, h);
        stormGrd.addColorStop(0, `rgba(${colors.r},${colors.g},${colors.b},${stormAlpha * 0.42})`);
        stormGrd.addColorStop(0.35, `rgba(${colors.r},${colors.g},${colors.b},${stormAlpha * 0.12})`);
        stormGrd.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = stormGrd;
        ctx.fillRect(0, 0, w, h);

        ctx.lineCap = 'round';
        const wp = getProps().wp;
        const fallbackVx = wp.rainVecX != null ? wp.rainVecX : 0;
        const fallbackVy = wp.rainVecY != null ? wp.rainVecY : 1;
        rainDrops.forEach((d) => {
          const vx = d.vx != null ? d.vx : fallbackVx;
          const vy = d.vy != null ? d.vy : fallbackVy;
          d.x += vx * d.speed * sm;
          d.y += vy * d.speed * sm;
          const m = d.len + 20;
          const offBottom = d.y > h + m;
          const offLeft = d.x < -m && vx < 0;
          const offRight = d.x > w + m && vx > 0;
          if (offBottom || offLeft || offRight) resetRainDrop(d);
          ctx.strokeStyle = `rgba(${colors.r},${colors.g},${colors.b},${aBase * (0.55 + intenseNorm() * 0.35)})`;
          ctx.lineWidth = d.w;
          ctx.beginPath();
          ctx.moveTo(d.x, d.y);
          ctx.lineTo(d.x + vx * d.len, d.y + vy * d.len);
          ctx.stroke();
        });

        if (lightningFlash > 0) lightningFlash = Math.max(0, lightningFlash - dt / 340);
        if (boltFade > 0) boltFade = Math.max(0, boltFade - dt / 520);

        if (nextStrikeGap == null) nextStrikeGap = computeStrikeGap();
        const overdue = now - lastLightning > nextStrikeGap * 1.8;
        const strikeChance = Math.min(0.88, chaosLerp(0.1 + intenseNorm() * 0.38, 0.72, randPct()));
        if (now - lastLightning > nextStrikeGap && (Math.random() < strikeChance || overdue)) {
          lastLightning = now;
          nextStrikeGap = computeStrikeGap();
          const flashBoost = 0.75 + lightningStrikeCount() * 0.08;
          lightningFlash = Math.min(1, flashBoost);
          boltFade = 1;
          lightningBolts = spawnLightningStrike();
        }

        if (lightningFlash > 0) {
          ctx.save();
          const flashAlpha = colors.flash * lightningFlash * aBase * (0.85 + intenseNorm() * 0.35);
          ctx.fillStyle = `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${flashAlpha})`;
          ctx.fillRect(0, 0, w, h);
          drawLightningBolts(colors, aBase, lightningFlash);
          ctx.restore();
        } else if (boltFade > 0) {
          drawLightningBolts(colors, aBase, boltFade * 0.55);
        }
      } else if (activePattern === 'lightning') {
        const dt = lastFrame ? Math.min(48, now - lastFrame) : 16;
        lastFrame = now;

        const stormAlpha = aBase * (0.1 + intenseNorm() * 0.14);
        const stormGrd = ctx.createLinearGradient(0, 0, 0, h);
        stormGrd.addColorStop(0, `rgba(${colors.r},${colors.g},${colors.b},${stormAlpha * 0.42})`);
        stormGrd.addColorStop(0.35, `rgba(${colors.r},${colors.g},${colors.b},${stormAlpha * 0.12})`);
        stormGrd.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = stormGrd;
        ctx.fillRect(0, 0, w, h);

        if (lightningFlash > 0) lightningFlash = Math.max(0, lightningFlash - dt / 340);
        if (boltFade > 0) boltFade = Math.max(0, boltFade - dt / 520);

        if (nextStrikeGap == null) nextStrikeGap = computeStrikeGap();
        const overdue = now - lastLightning > nextStrikeGap * 1.8;
        const strikeChance = Math.min(0.88, chaosLerp(0.1 + intenseNorm() * 0.38, 0.72, randPct()));
        if (now - lastLightning > nextStrikeGap && (Math.random() < strikeChance || overdue)) {
          lastLightning = now;
          nextStrikeGap = computeStrikeGap();
          const flashBoost = 0.75 + lightningStrikeCount() * 0.08;
          lightningFlash = Math.min(1, flashBoost);
          boltFade = 1;
          lightningBolts = spawnLightningStrike();
        }

        if (lightningFlash > 0) {
          ctx.save();
          const flashAlpha = colors.flash * lightningFlash * aBase * (0.85 + intenseNorm() * 0.35);
          ctx.fillStyle = `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${flashAlpha})`;
          ctx.fillRect(0, 0, w, h);
          drawLightningBolts(colors, aBase, lightningFlash);
          ctx.restore();
        } else if (boltFade > 0) {
          drawLightningBolts(colors, aBase, boltFade * 0.55);
        }
      } else if (activePattern === 'circuits') {
        drawCircuitLayer(colors, aBase);
      } else if (activePattern === 'particles') {
        drawFloatParticles(colors, aBase, sm);
      } else if (activePattern === 'morphgeo') {
        drawMorphGeo(colors, aBase, sm);
      } else if (activePattern === 'fluidcore') {
        drawFluidCore(colors, aBase, sm);
      } else if (activePattern === 'honeycombGlow') {
        drawHoneycombGlow(colors, aBase, sm, now);
      } else if (activePattern === 'snowinteractive') {
        drawSnowInteractive(colors, aBase, sm);
      } else if (activePattern === 'ripplepool') {
        drawRipplePool(colors, aBase, sm, now);
      } else if (activePattern === 'fireflies') {
        drawFireflies(colors, aBase, sm);
      }
      if (!getProps().animPaused) {
        animRef.current = requestAnimationFrame(frame);
      }
    };
    frame(0);
    teardown = () => {
      window.removeEventListener('resize', measure);
      window.removeEventListener('pointermove', onPtrMove);
      window.removeEventListener('pointerdown', onPtrDown);
      window.removeEventListener('pointerup', onPtrUp);
      window.removeEventListener('pointercancel', onPtrUp);
      if (ro) ro.disconnect();
      if (animRef.current) cancelAnimationFrame(animRef.current);
    };
    };

    boot();
    return () => {
      cancelled = true;
      if (teardown) teardown();
    };
  }, [pattern, isCanvas, cos && cos.wallpaperAnimPaused]);

  const animPaused = !!(cos && cos.wallpaperAnimPaused);
  const animLayerKey = isCssAnim
    ? pattern + '-d' + wp.animDur + '-s' + wp.speedSec + '-r' + (randomness == null ? 40 : randomness)
      + (animPaused ? '-paused' : '')
      + (pattern === 'waves'
        ? '-w' + (wp.waveDirection || 'up') + wp.waveDriftX + wp.waveDriftY + wp.waveTileX + wp.waveTileY
        : '')
    : pattern;

  const canvasOpacity = (theme === 'light' && (pattern === 'nebula' || pattern === 'rain' || pattern === 'thunderstorm' || pattern === 'matrixrain'))
    ? Math.min(1, alpha * (pattern === 'rain' || pattern === 'thunderstorm' ? 1.08 : pattern === 'matrixrain' ? 1.06 : 1.1))
    : alpha;

  if (!active) return null;

  return (
    <>
      {isCanvas && (
        <canvas
          ref={canvasRef}
          className={'wp-canvas' + (layerClass ? ' ' + layerClass : '')}
          aria-hidden="true"
          data-theme={theme || 'dark'}
          data-wallpaper={pattern}
          style={{ opacity: canvasOpacity, zIndex: layerZ == null ? 0 : layerZ }}
        />
      )}
      {isCssAnim && (
        <div
          key={animLayerKey}
          className={'wp-anim wp-anim--' + pattern + (layerClass ? ' ' + layerClass : '')}
          aria-hidden="true"
          data-theme={theme || 'dark'}
          data-anim-paused={animPaused ? 'true' : undefined}
          style={{
            zIndex: layerZ == null ? 0 : layerZ,
            '--wp-opacity': String(alpha),
            '--wp-intense': String((intensity == null ? 50 : intensity) / 100),
            '--wp-anim-dur': wp.animDur,
            '--wp-speed': String(wp.speedSec),
            '--wp-rand': String(wp.rand),
            '--wp-rand-delay': wp.randDelay,
            '--wp-rand-dur': wp.randDurScale,
            '--wp-rand-dur-a': wp.randDurA || wp.randDurScale,
            '--wp-rand-dur-b': wp.randDurB || wp.randDurScale,
            '--wp-rand-phase-a': (wp.randPhaseA || '0') + 'deg',
            '--wp-rand-phase-b': (wp.randPhaseB || '0') + 'deg',
            '--wp-wave-dx': String(wp.waveDriftX == null ? 0 : wp.waveDriftX),
            '--wp-wave-dy': String(wp.waveDriftY == null ? -1 : wp.waveDriftY),
            '--wp-wave-tile-x': (wp.waveTileX || wp.size * 2.5) + 'px',
            '--wp-wave-tile-y': (wp.waveTileY || wp.size * 1.25) + 'px',
            animationPlayState: animPaused ? 'paused' : undefined,
          }}
        />
      )}
    </>
  );
}
const TWEAK_DEFAULTS = (() => {
  const c = (CONTENT && CONTENT.cosmetics) || {};
  return {
    accent: typeof c.accent === 'string' ? c.accent : _COSMETICS_BASE.accent,
    accentTone: typeof c.accentTone === 'number' ? c.accentTone : _COSMETICS_BASE.accentTone,
    scanlines: c.scanlines == null ? _COSMETICS_BASE.scanlines : !!c.scanlines,
    cursorStyle: typeof c.cursorStyle === 'string' ? c.cursorStyle : _COSMETICS_BASE.cursorStyle,
    cursorColor: typeof c.cursorColor === 'string' ? c.cursorColor : _COSMETICS_BASE.cursorColor,
    botIcon: typeof c.botIcon === 'string' ? c.botIcon : _COSMETICS_BASE.botIcon,
    botIconColor: typeof c.botIconColor === 'string' ? c.botIconColor : _COSMETICS_BASE.botIconColor,
    botLook: typeof c.botLook === 'string' ? c.botLook : _COSMETICS_BASE.botLook,
    workFullLogo: c.workFullLogo == null ? _COSMETICS_BASE.workFullLogo : !!c.workFullLogo,
    workLayout: typeof c.workLayout === 'string' ? c.workLayout : _COSMETICS_BASE.workLayout,
    bootAnim: typeof c.bootAnim === 'string' ? c.bootAnim : _COSMETICS_BASE.bootAnim,
    bootStyle: typeof c.bootStyle === 'string' ? c.bootStyle : _COSMETICS_BASE.bootStyle,
    menuBarLight: typeof c.menuBarLight === 'string' ? c.menuBarLight : _COSMETICS_BASE.menuBarLight,
    menuBarDark: typeof c.menuBarDark === 'string' ? c.menuBarDark : _COSMETICS_BASE.menuBarDark,
    type: typeof c.type === 'string' ? c.type : _COSMETICS_BASE.type,
    fontScale: typeof c.fontScale === 'number' ? c.fontScale : _COSMETICS_BASE.fontScale,
    headingFont: typeof c.headingFont === 'string' ? c.headingFont : _COSMETICS_BASE.headingFont,
    tracking: typeof c.tracking === 'string' ? c.tracking : _COSMETICS_BASE.tracking,
    bgPattern: typeof c.bgPattern === 'string' ? c.bgPattern : _COSMETICS_BASE.bgPattern,
    wallpaperBrightness: typeof c.wallpaperBrightness === 'number' ? c.wallpaperBrightness : _COSMETICS_BASE.wallpaperBrightness,
    wallpaperIntensity: typeof c.wallpaperIntensity === 'number' ? c.wallpaperIntensity : _COSMETICS_BASE.wallpaperIntensity,
    wallpaperAnimSpeed: typeof c.wallpaperAnimSpeed === 'number' ? c.wallpaperAnimSpeed : _COSMETICS_BASE.wallpaperAnimSpeed,
    wallpaperAnimPaused: c.wallpaperAnimPaused == null ? _COSMETICS_BASE.wallpaperAnimPaused : !!c.wallpaperAnimPaused,
    wallpaperRandomness: typeof c.wallpaperRandomness === 'number' ? c.wallpaperRandomness : _COSMETICS_BASE.wallpaperRandomness,
    rainDirection: typeof c.rainDirection === 'string' ? c.rainDirection : _COSMETICS_BASE.rainDirection,
    waveDirection: typeof c.waveDirection === 'string' ? c.waveDirection : _COSMETICS_BASE.waveDirection,
    starSize: typeof c.starSize === 'number' ? c.starSize : _COSMETICS_BASE.starSize,
    moonScale: typeof c.moonScale === 'number' ? c.moonScale : _COSMETICS_BASE.moonScale,
    cometDensity: typeof c.cometDensity === 'number' ? c.cometDensity : _COSMETICS_BASE.cometDensity,
    cometDirection: typeof c.cometDirection === 'string' ? c.cometDirection : _COSMETICS_BASE.cometDirection,
    particleSize: typeof c.particleSize === 'number' ? c.particleSize : _COSMETICS_BASE.particleSize,
    particleDensity: typeof c.particleDensity === 'number' ? c.particleDensity : _COSMETICS_BASE.particleDensity,
    particleOpacity: typeof c.particleOpacity === 'number' ? c.particleOpacity : _COSMETICS_BASE.particleOpacity,
    particleDrift: typeof c.particleDrift === 'string' ? c.particleDrift : _COSMETICS_BASE.particleDrift,
    numberFormat: typeof c.numberFormat === 'string' ? c.numberFormat : _COSMETICS_BASE.numberFormat,
    binaryFontSize: typeof c.binaryFontSize === 'number' ? c.binaryFontSize : _COSMETICS_BASE.binaryFontSize,
    fluidSize: typeof c.fluidSize === 'number' ? c.fluidSize : _COSMETICS_BASE.fluidSize,
    fluidMorphSpeed: typeof c.fluidMorphSpeed === 'number' ? c.fluidMorphSpeed : _COSMETICS_BASE.fluidMorphSpeed,
    honeycombStyle: typeof c.honeycombStyle === 'string' ? c.honeycombStyle : _COSMETICS_BASE.honeycombStyle,
    honeycombGlowDensity: typeof c.honeycombGlowDensity === 'number' ? c.honeycombGlowDensity : _COSMETICS_BASE.honeycombGlowDensity,
    cursorInteractStrength: typeof c.cursorInteractStrength === 'number' ? c.cursorInteractStrength : _COSMETICS_BASE.cursorInteractStrength,
    cursorTrailLength: typeof c.cursorTrailLength === 'number' ? c.cursorTrailLength : _COSMETICS_BASE.cursorTrailLength,
    cursorParticleDensity: typeof c.cursorParticleDensity === 'number' ? c.cursorParticleDensity : _COSMETICS_BASE.cursorParticleDensity,
    cursorSweepRadius: typeof c.cursorSweepRadius === 'number' ? c.cursorSweepRadius : _COSMETICS_BASE.cursorSweepRadius,
    cursorEffect: typeof c.cursorEffect === 'string' ? c.cursorEffect : _COSMETICS_BASE.cursorEffect,
    cursorEffectTrailStyle: typeof c.cursorEffectTrailStyle === 'string' ? c.cursorEffectTrailStyle : _COSMETICS_BASE.cursorEffectTrailStyle,
    cursorEffectTrailLength: typeof c.cursorEffectTrailLength === 'number' ? c.cursorEffectTrailLength : _COSMETICS_BASE.cursorEffectTrailLength,
    cursorEffectIntensity: typeof c.cursorEffectIntensity === 'number' ? c.cursorEffectIntensity : _COSMETICS_BASE.cursorEffectIntensity,
    cursorEffectRippleCount: typeof c.cursorEffectRippleCount === 'number' ? c.cursorEffectRippleCount : _COSMETICS_BASE.cursorEffectRippleCount,
    cursorEffectRippleSpeed: typeof c.cursorEffectRippleSpeed === 'number' ? c.cursorEffectRippleSpeed : _COSMETICS_BASE.cursorEffectRippleSpeed,
    cursorEffectCometDirection: typeof c.cursorEffectCometDirection === 'string' ? c.cursorEffectCometDirection : _COSMETICS_BASE.cursorEffectCometDirection,
    cursorEffectCometIntensity: typeof c.cursorEffectCometIntensity === 'number' ? c.cursorEffectCometIntensity : _COSMETICS_BASE.cursorEffectCometIntensity,
    cursorEffectCometSpeed: typeof c.cursorEffectCometSpeed === 'number' ? c.cursorEffectCometSpeed : _COSMETICS_BASE.cursorEffectCometSpeed,
    cursorRingLag: typeof c.cursorRingLag === 'number' ? c.cursorRingLag : _COSMETICS_BASE.cursorRingLag,
    uiGlassOpacity: typeof c.uiGlassOpacity === 'number' ? c.uiGlassOpacity : _COSMETICS_BASE.uiGlassOpacity,
    wallpaperUseAccent: c.wallpaperUseAccent == null ? _COSMETICS_BASE.wallpaperUseAccent : !!c.wallpaperUseAccent,
    wallpaperColor: typeof c.wallpaperColor === 'string' ? c.wallpaperColor : _COSMETICS_BASE.wallpaperColor,
    vignetteIntensity: typeof c.vignetteIntensity === 'number' ? c.vignetteIntensity : _COSMETICS_BASE.vignetteIntensity,
    vignetteDirection: typeof c.vignetteDirection === 'string' ? c.vignetteDirection : _COSMETICS_BASE.vignetteDirection,
    glow: typeof c.glow === 'number' ? c.glow : _COSMETICS_BASE.glow,
    radius: typeof c.radius === 'string' ? c.radius : _COSMETICS_BASE.radius,
  };
})();

const _SCHEMA = (typeof window !== 'undefined' && window.SHARED_SCHEMA) || {};
const ACCENT_OPTIONS = ["#c8e856", "#33ff66", "#ff7a3d", "#7a9eff", "#ffd25a", "#e85c89", "#9d7cff"];
const CURSOR_COLOR_OPTIONS = ["#ffffff", "#c8e856", "#33ff66", "#ff7a3d", "#7a9eff", "#ffd25a", "#ff4466"];
const TYPE_OPTIONS = _SCHEMA.FONT_TYPES || ['default', 'editorial', 'pixel', 'modern', 'mono', 'slab', 'rounded', 'retro'];
const HEADING_FONT_OPTIONS = _SCHEMA.HEADING_FONTS || ['match', 'serif', 'editorial', 'grotesk', 'mono', 'pixel', 'slab', 'rounded', 'retro', 'display'];
const TRACKING_OPTIONS = ['tight', 'normal', 'wide'];
const BG_PATTERN_OPTIONS = (_SCHEMA.BG_PATTERNS || ['grid', 'dots', 'diagonal', 'crosshatch', '3dgrid', 'honeycomb', 'padgrid', 'circuits', 'waves', 'brick', 'noise', 'aurora', 'cosmos', 'matrixrain', 'particles', 'none']).map((v) => {
  const meta = (_SCHEMA.BG_PATTERN_META || {})[v];
  const tag = meta && meta.cursorReactive ? ' ✦ interactive' : (meta && meta.animated ? ' ✦' : '');
  const label = meta ? meta.label + tag : v;
  return { value: v, label };
});
const VIGNETTE_DIRECTION_OPTIONS = (_SCHEMA.VIGNETTE_DIRECTIONS || ['none', 'center', 'all', 'top', 'bottom', 'left', 'right', 'horizontal', 'vertical', 'top-left', 'top-right', 'bottom-left', 'bottom-right']).map((v) => ({ value: v, label: v === 'none' ? 'None' : v.split('-').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ') }));
const CURSOR_STYLE_OPTIONS = _SCHEMA.CURSOR_STYLES || ['ring', 'pixel', 'dot', 'cross', 'halo', 'outline', 'bold', 'diamond', 'trail', 'square', 'beam'];
const RADIUS_OPTIONS = ['sharp', 'soft', 'round'];

function App() {
  // Splash on every normal page load: the whole boot on the first visit and after three days away, else only the wordmark.
  // Admin live-preview (?adminpreview) skips splash by default; ?showboot=1 plays the whole
  // boot and ?showboot=short the wordmark.
  const [booted, setBooted] = useState(() => {
    try {
      const params = new URLSearchParams(location.search);
      const isPreview = params.has('adminpreview');
      return isPreview && !['1', 'short'].includes(params.get('showboot'));
    } catch (e) { return false; }
  });
  const [isShortBoot, setIsShortBoot] = useState(() => {
    try {
      if (IS_ADMIN_PREVIEW) return new URLSearchParams(location.search).get('showboot') === 'short';
      return window.SHARED_SCHEMA.isShortBoot(localStorage.getItem('amritos.boot'));
    } catch (e) { return false; }
  });
  // Live content: starts from the synchronous snapshot, then streams from
  // Firestore content/published so edits published in the admin appear here
  // without a refresh.
  const [liveContent, setLiveContent] = useState(CONTENT);
  useEffect(() => {
    const unsub = window.subscribeContent ? window.subscribeContent((c) => setLiveContent(c)) : null;
    return () => { if (typeof unsub === 'function') unsub(); };
  }, []);
  // Expose the custom-icon library so the standalone Icon() resolver can render
  // uploaded SVGs, and keep it fresh as live content streams in (admin preview).
  useEffect(() => { window.__SKILL_ICONS = (liveContent && liveContent.icons) || []; }, [liveContent]);

  // Preview iframe always reflects the published "Default mode"; real visitors
  // keep a choice only once they've explicitly toggled (amritos.theme.explicit),
  // otherwise they land on the published default. This is what makes the admin's
  // Default-mode switch actually move the live site + preview.
  const isPreview = (() => { try { return new URLSearchParams(location.search).has('adminpreview'); } catch (e) { return false; } })();
  const [theme, setTheme] = useState(() => {
    const cosm = ((CONTENT && CONTENT.cosmetics && CONTENT.cosmetics.theme) === 'light') ? 'light' : 'dark';
    if (isPreview) return cosm;
    const explicit = localStorage.getItem('amritos.theme.explicit') === '1';
    const stored = localStorage.getItem('amritos.theme');
    if (explicit && stored) return stored === 'light' ? 'light' : 'dark';
    return cosm;
  });
  // Visitor-initiated toggle: records an explicit preference so it sticks across
  // future default changes (preview ignores the flag so the admin always sees the default).
  const chooseTheme = useCallback((next) => {
    try { localStorage.setItem('amritos.theme.explicit', '1'); } catch (e) { }
    setTheme(next);
  }, []);
  const [t, setTweak] = window.useTweaks(TWEAK_DEFAULTS);
  const active = useActiveSection(['intro', 'about', 'expertise', 'work', 'projects', 'contact']);
  useReveal();

  // Appearance follows the live snapshot: push cosmetic fields into tweak state so
  // CustomCursor/bot icon re-render; DOM vars are also synced via applyCosmeticsToRoot.
  const liveCos = liveContent && liveContent.cosmetics;
  const liveCosKey = liveCos ? JSON.stringify(liveCos) : '';
  const resolveLiveCos = (raw) => (_SCHEMA.resolveEffectiveCosmetics ? _SCHEMA.resolveEffectiveCosmetics(raw) : raw);
  const effectiveLiveCos = liveCos ? resolveLiveCos(liveCos) : null;
  const uiCos = effectiveLiveCos || t;
  useEffect(() => {
    if (!liveCos) return;
    const merged = resolveLiveCos(liveCos);
    const next = {};
    ['accent', 'accentTone', 'scanlines', 'cursorStyle', 'cursorColor', 'botIcon', 'botIconColor', 'botLook', 'workLayout', 'workFullLogo', 'bootAnim', 'bootStyle', 'menuBarLight', 'menuBarDark', 'type', 'fontScale',
      'headingFont', 'tracking', 'bgPattern', 'wallpaperBrightness', 'wallpaperIntensity', 'wallpaperAnimSpeed', 'wallpaperAnimPaused', 'wallpaperRandomness',
      'rainDirection', 'waveDirection', 'starSize', 'moonScale', 'cometDensity', 'cometDirection',
      'particleSize', 'particleDensity', 'particleOpacity', 'particleDrift', 'numberFormat', 'binaryFontSize',
      'fluidSize', 'fluidMorphSpeed',
      'honeycombStyle', 'honeycombGlowDensity', 'cursorInteractStrength', 'cursorTrailLength', 'cursorParticleDensity', 'cursorSweepRadius',
      'cursorEffect', 'cursorEffectTrailStyle', 'cursorEffectTrailLength', 'cursorEffectIntensity',
      'cursorEffectRippleCount', 'cursorEffectRippleSpeed',
      'cursorEffectCometDirection', 'cursorEffectCometIntensity', 'cursorEffectCometSpeed',
      'cursorRingLag', 'uiGlassOpacity',
      'wallpaperUseAccent', 'wallpaperColor', 'vignetteIntensity', 'vignetteDirection', 'glow', 'radius',
      'wallpaper2'].forEach((k) => {
        if (merged[k] !== undefined) next[k] = merged[k];
      });
    setTweak(next);
    if (merged.theme) {
      const explicit = localStorage.getItem('amritos.theme.explicit') === '1';
      if (isPreview || !explicit) setTheme(merged.theme === 'light' ? 'light' : 'dark');
    }
  }, [liveCosKey, isPreview]);

  // Log a page view on every load (skip the admin's live-preview iframe so
  // editing doesn't inflate counts). Tracked regardless of geo — the event
  // always carries a timestamp; location is best-effort on top.
  // Also warm the bot proxy now so the first chat reply isn't a cold start.
  useEffect(() => {
    let preview = false;
    try { preview = new URLSearchParams(location.search).has('adminpreview'); } catch (e) { }
    if (!preview) {
      logEvent('view');
      try { if (window.FUNCTIONS_BASE) fetch(window.FUNCTIONS_BASE + '/warmup', { mode: 'cors' }).catch(() => { }); } catch (e) { }
    }
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('amritos.theme', theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.boot = booted ? 'done' : 'active';
    return () => { delete document.documentElement.dataset.boot; };
  }, [booted]);

  // Reveal observer arms at DOMContentLoaded — before boot finishes and sections
  // mount. Tell it when scrollable content is on-screen so IO + safety nets run.
  useEffect(() => {
    if (!booted) return;
    try { window.dispatchEvent(new CustomEvent('amritos:content-ready')); } catch (e) { }
  }, [booted]);

  // (The fixed menubar is now full-width — the scroll container .os-root sits
  // below it, so no scrollbar-width compensation is needed.)

  // Prefer live snapshot (preview postMessage + published onSnapshot) over tweak
  // state — tweak sync runs one frame later and would briefly revert wallpaper/vignette.
  const applyCosmeticsKey = effectiveLiveCos ? liveCosKey : JSON.stringify(t);
  useEffect(() => {
    if (!window.applyCosmeticsToRoot) return;
    window.applyCosmeticsToRoot(uiCos, { theme, forceTheme: isPreview });
  }, [applyCosmeticsKey, theme, isPreview, uiCos]);

  const handleBootDone = useCallback(() => {
    setBooted(true);
    if (!IS_ADMIN_PREVIEW) { try { localStorage.setItem('amritos.boot', String(Date.now())); } catch (e) { /* storage off */ } }
  }, []);
  // In the admin preview, another splash animation or style plays as soon as it is chosen.
  const { bootAnim, bootStyle } = uiCos;
  useNeonFrames(uiCos.botLook);
  const splash = `${bootAnim} ${bootStyle}`;
  const lastSplash = useRef(splash);
  useEffect(() => {
    if (lastSplash.current === splash) return;
    lastSplash.current = splash;
    if (!isPreview) return;
    setIsShortBoot(true);
    setBooted(false);
  }, [splash, isPreview]);

  // The Big Bang at the end of the timeline: one flash, then everything starts again, boot
  // included, and the page returns to the work history.
  const [bang, setBang] = useState(null);
  const isRestart = useRef(false);
  useEffect(() => {
    let timers = [];
    const onBang = (e) => {
      setBang(e.detail);
      timers = [
        setTimeout(() => { isRestart.current = true; setIsShortBoot(false); setBooted(false); }, 900),
        setTimeout(() => setBang(null), 2100),
      ];
    };
    window.addEventListener('amritos:big-bang', onBang);
    return () => { window.removeEventListener('amritos:big-bang', onBang); timers.forEach(clearTimeout); };
  }, []);
  useEffect(() => {
    if (!booted || !isRestart.current) return undefined;
    isRestart.current = false;
    const t = setTimeout(() => scrollToSection('work'), 900);
    return () => clearTimeout(t);
  }, [booted]);

  const navActive = active === 'expertise' ? 'about' : active;
  const inIntro = active === 'intro';
  const isMobile = useMaxWidth(980);
  const [botPanelOpen, setBotPanelOpen] = useState(false);
  const botPanelInputRef = useRef(null);
  const useHeroBot = isMobile || inIntro;

  useEffect(() => {
    if (botPanelOpen && useHeroBot) setBotPanelOpen(false);
  }, [botPanelOpen, useHeroBot]);

  const focusBotInput = useCallback((inPanel) => {
    setTimeout(() => {
      const sel = inPanel ? '.bot-popout .console__input input' : '.hero__bot .console__input input';
      const inp = document.querySelector(sel);
      if (inp) inp.focus();
    }, inPanel ? 80 : 520);
  }, []);

  const handleBotClick = useCallback(() => {
    if (useHeroBot) {
      setBotPanelOpen(false);
      scrollHeroBotIntoView(true);
    } else if (botPanelOpen) {
      setBotPanelOpen(false);
    } else {
      setBotPanelOpen(true);
      focusBotInput(true);
    }
  }, [useHeroBot, botPanelOpen, focusBotInput]);

  // CV: pick the theme-matching variant so the file mirrors the page they came from.
  // Sources from content.media so admin uploads replace the link without code changes.
  const media = (liveContent && liveContent.media) || {};
  const cvVariant = theme === 'dark' ? 'dark' : 'light';
  const cvMedia = cvVariant === 'dark' ? media.cvDark : media.cvLight;
  const cvUrl = (cvMedia && cvMedia.url)
    || (theme === 'dark' ? 'assets/Amrit Dash - CV 2025 (Dark).pdf' : 'assets/Amrit Dash - CV 2025.pdf');
  const cvFileName = (cvMedia && cvMedia.name) || 'Amrit-Dash-CV.pdf';


  const { TweaksPanel, TweakSection, TweakColor, TweakToggle, TweakRadio, TweakSelect, TweakSlider } = window;

  const wpCos = uiCos;
  const tonedAccent = window.toneAccent ? window.toneAccent(wpCos.accent, wpCos.accentTone) : wpCos.accent;
  const wpTint = wpCos.wallpaperUseAccent !== false
    ? tonedAccent
    : (wpCos.wallpaperColor || wpCos.accent);
  const wpMeta = (_SCHEMA.BG_PATTERN_META || {})[wpCos.bgPattern || 'grid'] || {};
  const w2Layer = _SCHEMA.resolveWallpaper2Layer ? _SCHEMA.resolveWallpaper2Layer(wpCos, tonedAccent) : null;
  const w2Meta = w2Layer ? ((_SCHEMA.BG_PATTERN_META || {})[w2Layer.pattern] || {}) : {};
  const heavyWallpaperAnim = (!!wpMeta.animated && !uiCos.wallpaperAnimPaused)
    || (!!w2Layer && !!w2Meta.animated && !w2Layer.cos.wallpaperAnimPaused);
  const w2Tint = w2Layer
    ? (w2Layer.cos.wallpaperUseAccent !== false ? tonedAccent : (w2Layer.cos.wallpaperColor || tonedAccent))
    : null;
  const w2Static = !!(w2Layer && w2Layer.static);

  return (
    <ContentCtx.Provider value={liveContent}>
      {!booted && <BootSequence onDone={handleBootDone} anim={bootAnim} look={bootStyle} isShort={isShortBoot} />}
      {bang && <div className="big-bang" aria-hidden="true" style={{ '--x': `${bang.x}px`, '--y': `${bang.y}px` }} />}
      <AnimatedWallpaper
        pattern={wpCos.bgPattern || 'grid'}
        color={wpTint}
        accentColor={tonedAccent}
        brightness={wpCos.wallpaperBrightness == null ? 50 : wpCos.wallpaperBrightness}
        intensity={wpCos.wallpaperIntensity == null ? 50 : wpCos.wallpaperIntensity}
        animSpeed={wpCos.wallpaperAnimSpeed == null ? 50 : wpCos.wallpaperAnimSpeed}
        randomness={wpCos.wallpaperRandomness == null ? 40 : wpCos.wallpaperRandomness}
        theme={theme}
        cos={wpCos}
      />
      {w2Static && <div className="wp-static-2" aria-hidden="true" data-bg2={w2Layer.pattern} />}
      {w2Layer && w2Layer.animated && (
        <AnimatedWallpaper
          pattern={w2Layer.pattern}
          color={w2Tint}
          accentColor={tonedAccent}
          brightness={w2Layer.cos.wallpaperBrightness == null ? 50 : w2Layer.cos.wallpaperBrightness}
          intensity={w2Layer.cos.wallpaperIntensity == null ? 50 : w2Layer.cos.wallpaperIntensity}
          animSpeed={w2Layer.cos.wallpaperAnimSpeed == null ? 50 : w2Layer.cos.wallpaperAnimSpeed}
          randomness={w2Layer.cos.wallpaperRandomness == null ? 40 : w2Layer.cos.wallpaperRandomness}
          theme={theme}
          cos={w2Layer.cos}
          layerClass="wp-layer-2"
          layerZ={1}
        />
      )}
      {booted &&
      <BotSessionProvider>
      <div className="os-root" data-comment-anchor="e902a98e34-div-780-7">
        <MenuBar
          theme={theme}
          active={navActive}
          onToggleTheme={() => chooseTheme(theme === 'dark' ? 'light' : 'dark')}
          onBotClick={handleBotClick}
          botPanelOpen={botPanelOpen && !useHeroBot}
          onBotPanelClose={() => setBotPanelOpen(false)}
          botIcon={uiCos.botIcon}
          botIconColor={uiCos.botIconColor}
          botLook={uiCos.botLook}
          botPanelInputRef={botPanelInputRef} />

        <Hero botIcon={uiCos.botIcon} botIconColor={uiCos.botIconColor} botLook={uiCos.botLook} />
        <AboutWindow cvUrl={cvUrl} cvVariant={cvVariant} cvFileName={cvFileName} />
        <ExpertiseWindow />
        <ExperienceFolder layout={uiCos.workLayout} showFullLogo={uiCos.workFullLogo} />
        <ProjectsDesktop />
        <ContactWindow />
        <Dock />
      </div>
      </BotSessionProvider>}
      {TweaksPanel &&
        <TweaksPanel title="amrit.os tweaks">
          <TweakSection label="Theme" />
          <TweakRadio label="Mode" value={theme} options={['dark', 'light']}
            onChange={(v) => setTheme(v)} />
          <TweakColor label="Accent (swatch)" value={t.accent} options={ACCENT_OPTIONS}
            onChange={(v) => setTweak('accent', v)} />
          <TweakColor label="Accent (custom)" value={t.accent}
            onChange={(v) => setTweak('accent', v)} />
          <TweakSlider label="Accent brightness" value={t.accentTone == null ? 50 : t.accentTone} min={0} max={100} step={5} unit=""
            onChange={(v) => setTweak('accentTone', v)} />
          <TweakSection label="Typography" />
          <TweakSelect label="Font set" value={t.type} options={TYPE_OPTIONS}
            onChange={(v) => setTweak('type', v)} />
          <TweakSelect label="Heading font" value={t.headingFont || 'match'} options={HEADING_FONT_OPTIONS}
            onChange={(v) => setTweak('headingFont', v)} />
          <TweakRadio label="Tracking" value={t.tracking || 'normal'} options={TRACKING_OPTIONS}
            onChange={(v) => setTweak('tracking', v)} />
          <TweakSlider label="Font size" value={t.fontScale} min={85} max={120} step={5} unit="%"
            onChange={(v) => setTweak('fontScale', v)} />
          <TweakSection label="Background" />
          <TweakSelect label="Wallpaper" value={t.bgPattern || 'grid'} options={BG_PATTERN_OPTIONS}
            onChange={(v) => setTweak('bgPattern', v)} />
          <TweakSlider label="Wallpaper brightness" value={t.wallpaperBrightness == null ? 50 : t.wallpaperBrightness} min={0} max={100} step={5} unit=""
            onChange={(v) => setTweak('wallpaperBrightness', v)} />
          <TweakSlider label="Wallpaper intensity" value={t.wallpaperIntensity == null ? 50 : t.wallpaperIntensity} min={0} max={100} step={5} unit=""
            onChange={(v) => setTweak('wallpaperIntensity', v)} />
          {!!((_SCHEMA.BG_PATTERN_META || {})[t.bgPattern || 'grid'] || {}).animated && (
            <>
              <TweakSlider label="Animation speed" value={t.wallpaperAnimSpeed == null ? 50 : t.wallpaperAnimSpeed} min={0} max={100} step={5} unit=""
                onChange={(v) => setTweak('wallpaperAnimSpeed', v)} />
              <TweakToggle label="Freeze animation" value={!!t.wallpaperAnimPaused}
                onChange={(v) => setTweak('wallpaperAnimPaused', v)} />
              <TweakSlider label="Randomness" value={t.wallpaperRandomness == null ? 40 : t.wallpaperRandomness} min={0} max={100} step={5} unit=""
                onChange={(v) => setTweak('wallpaperRandomness', v)} />
            </>
          )}
          <TweakSlider label="Vignette intensity" value={t.vignetteIntensity == null ? 45 : t.vignetteIntensity} min={0} max={100} step={5} unit=""
            onChange={(v) => setTweak('vignetteIntensity', v)} />
          <TweakSelect label="Vignette direction" value={t.vignetteDirection || 'center'} options={VIGNETTE_DIRECTION_OPTIONS}
            onChange={(v) => setTweak('vignetteDirection', v)} />
          <TweakSection label="Bot Icon" />
          <TweakSelect label="Icon style" value={t.botIcon || 'brain'}
            options={BOT_ICON_OPTIONS.map(o => o.value)}
            onChange={(v) => setTweak('botIcon', v)} />
          <TweakRadio label="Icon color" value={t.botIconColor || 'white'}
            options={['white', 'accent']}
            onChange={(v) => setTweak('botIconColor', v)} />
          <TweakSection label="Effects" />
          <TweakSlider label="Accent glow" value={t.glow == null ? 100 : t.glow} min={0} max={160} step={10} unit="%"
            onChange={(v) => setTweak('glow', v)} />
          <TweakRadio label="Corners" value={t.radius || 'soft'} options={RADIUS_OPTIONS}
            onChange={(v) => setTweak('radius', v)} />
          <TweakToggle label="CRT scanlines" value={t.scanlines}
            onChange={(v) => setTweak('scanlines', v)} />
          <TweakSelect label="Cursor type" value={t.cursorStyle || 'ring'}
            options={CURSOR_STYLE_OPTIONS}
            onChange={(v) => setTweak('cursorStyle', v)} />
          <TweakColor label="Cursor color" value={t.cursorColor || t.accent}
            options={CURSOR_COLOR_OPTIONS}
            onChange={(v) => setTweak('cursorColor', v)} />
        </TweaksPanel>
      }
      {booted && (
        <>
          <CursorEffects
            cos={uiCos}
            theme={theme}
            accentColor={tonedAccent}
            cursorColor={uiCos.cursorColor || tonedAccent}
            paused={!!uiCos.wallpaperAnimPaused}
          />
          <CustomCursor
            cursorStyle={uiCos.cursorStyle || 'ring'}
            cursorRingLag={uiCos.cursorRingLag}
            heavyAnim={heavyWallpaperAnim || (uiCos.cursorEffect && uiCos.cursorEffect !== 'none')}
          />
        </>
      )}
    </ContentCtx.Provider>);
}

/* =====================================================
   CURSOR EFFECTS (global overlay — independent of wallpaper)
   ===================================================== */

function CursorEffects({ cos, theme, accentColor, cursorColor, paused }) {
  const canvasRef = useRef(null);
  const animRef = useRef(null);
  const propsRef = useRef({});
  const effect = (cos && cos.cursorEffect) || 'none';

  const rgb = hexToRgb(cursorColor || accentColor || '#c8e856');
  const accentRgb = hexToRgb(accentColor || cursorColor || '#c8e856');
  propsRef.current = {
    effect,
    trailStyle: cos.cursorEffectTrailStyle || 'glow',
    trailLength: cos.cursorEffectTrailLength == null ? 50 : cos.cursorEffectTrailLength,
    intensity: cos.cursorEffectIntensity == null ? 55 : cos.cursorEffectIntensity,
    rippleCount: cos.cursorEffectRippleCount == null ? 50 : cos.cursorEffectRippleCount,
    rippleSpeed: cos.cursorEffectRippleSpeed == null ? 50 : cos.cursorEffectRippleSpeed,
    cometDir: cos.cursorEffectCometDirection || 'cursor',
    cometIntensity: cos.cursorEffectCometIntensity == null ? 50 : cos.cursorEffectCometIntensity,
    cometSpeed: cos.cursorEffectCometSpeed == null ? 50 : cos.cursorEffectCometSpeed,
    theme,
    rgb,
    accentRgb,
    paused: !!paused,
  };

  useEffect(() => {
    if (effect === 'none') return undefined;
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const ctx = canvas.getContext('2d');
    if (!ctx) return undefined;

    let w = 0;
    let h = 0;
    let cancelled = false;
    let reducedMotion = false;
    let pointer = { x: 0, y: 0, px: 0, py: 0, down: false, speed: 0, active: false, lastMoveAt: 0 };
    let trailPts = [];
    let comets = [];
    let ripples = [];
    let sparks = [];
    let lastSpark = 0;

    const getProps = () => propsRef.current;
    const intense = () => (getProps().intensity != null ? getProps().intensity : 55) / 100;
    const rippleBurstCount = () => {
      const raw = getProps().rippleCount != null ? getProps().rippleCount : 50;
      return Math.max(1, Math.min(8, Math.round(1 + (raw / 100) * 7)));
    };
    const rippleExpandRate = () => {
      const raw = getProps().rippleSpeed != null ? getProps().rippleSpeed : 50;
      return 0.35 + (raw / 100) * 3.65;
    };
    const spawnRippleBurst = () => {
      const int = intense();
      const count = rippleBurstCount();
      const now = performance.now();
      const baseSpeed = rippleExpandRate();
      const staggerMs = count > 1 ? 48 + (100 - (getProps().rippleSpeed != null ? getProps().rippleSpeed : 50)) * 0.55 : 0;
      for (let i = 0; i < count; i++) {
        const mix = count > 1 ? i / (count - 1) : 0.5;
        const sizeScale = 0.42 + Math.random() * 0.38 + mix * 0.45 * int;
        const maxR = (16 + int * 78) * sizeScale;
        const speedVar = baseSpeed * (0.62 + Math.random() * 0.48 + mix * 0.22);
        ripples.push({
          x: pointer.x + (Math.random() - 0.5) * 6,
          y: pointer.y + (Math.random() - 0.5) * 6,
          r: 1,
          maxR,
          opacity: 0.32 + int * 0.52 + Math.random() * 0.14,
          born: now + i * staggerMs,
          speed: speedVar,
          sizeScale,
        });
      }
    };
    const ink = () => {
      const p = getProps();
      return {
        r: p.rgb.r, g: p.rgb.g, b: p.rgb.b,
        hi: [
          Math.min(255, Math.round((p.accentRgb.r + 255) * 0.55)),
          Math.min(255, Math.round((p.accentRgb.g + 255) * 0.52)),
          Math.min(255, Math.round((p.accentRgb.b + 255) * 0.58)),
        ],
      };
    };

    const measure = () => {
      w = window.innerWidth || 800;
      h = window.innerHeight || 600;
      canvas.width = w;
      canvas.height = h;
    };

    const cometVelocity = (dir) => {
      const p = getProps();
      const spd = 2 + (p.cometSpeed / 100) * 5 + (p.cometIntensity / 100) * 2;
      switch (dir) {
        case 'up': return { vx: (Math.random() - 0.5) * 0.4, vy: -spd };
        case 'down': return { vx: (Math.random() - 0.5) * 0.4, vy: spd };
        case 'random': {
          const a = Math.random() * Math.PI * 2;
          return { vx: Math.cos(a) * spd, vy: Math.sin(a) * spd };
        }
        case 'cursor':
        default: {
          const vx = pointer.x - pointer.px;
          const vy = pointer.y - pointer.py;
          const len = Math.hypot(vx, vy) || 1;
          return { vx: (vx / len) * spd, vy: (vy / len) * spd };
        }
      }
    };

    const spawnComet = () => {
      const p = getProps();
      const vel = cometVelocity(p.cometDir);
      const tail = 28 + (p.cometIntensity / 100) * 72 + (p.trailLength / 100) * 24;
      comets.push({
        x: pointer.x,
        y: pointer.y,
        vx: vel.vx,
        vy: vel.vy,
        life: 1,
        len: tail,
      });
    };

    const onPtrMove = (e) => {
      pointer.speed = Math.hypot(e.clientX - pointer.x, e.clientY - pointer.y);
      pointer.px = pointer.x;
      pointer.py = pointer.y;
      pointer.x = e.clientX;
      pointer.y = e.clientY;
      pointer.active = true;
    };
    const onPtrDown = (e) => {
      pointer.down = true;
      onPtrMove(e);
      const eff = getProps().effect;
      if (!reducedMotion && !getProps().paused) {
        if (eff === 'comet') spawnComet();
        if (eff === 'ripple') spawnRippleBurst();
        if (eff === 'spark') {
          for (let i = 0; i < 6 + Math.floor(intense() * 8); i++) {
            const a = Math.random() * Math.PI * 2;
            const spd = 1.5 + Math.random() * 3.5;
            sparks.push({
              x: pointer.x, y: pointer.y,
              vx: Math.cos(a) * spd, vy: Math.sin(a) * spd,
              life: 1, r: 1 + Math.random() * 2,
            });
          }
        }
      }
    };
    const onPtrUp = () => { pointer.down = false; };

    try {
      reducedMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (e) { reducedMotion = false; }

    const isTouch = window.matchMedia && window.matchMedia('(hover: none), (pointer: coarse)').matches;
    if (isTouch) return undefined;

    measure();
    pointer.x = w * 0.5;
    pointer.y = h * 0.35;
    pointer.px = pointer.x;
    pointer.py = pointer.y;
    window.addEventListener('pointermove', onPtrMove, { passive: true });
    window.addEventListener('pointerdown', onPtrDown, { passive: true });
    window.addEventListener('pointerup', onPtrUp, { passive: true });
    window.addEventListener('pointercancel', onPtrUp, { passive: true });
    window.addEventListener('resize', measure);

    const frame = () => {
      if (cancelled) return;
      const p = getProps();
      if (document.hidden || p.paused || reducedMotion) {
        ctx.clearRect(0, 0, w, h);
        animRef.current = requestAnimationFrame(frame);
        return;
      }
      const colors = ink();
      const sm = 1;
      const aBase = 0.55 + (p.intensity / 100) * 0.4;
      ctx.clearRect(0, 0, w, h);

      if (p.effect === 'trail' && pointer.active) {
        const maxPts = Math.round(6 + (p.trailLength / 100) * 42);
        const dist = Math.hypot(pointer.x - pointer.px, pointer.y - pointer.py);
        if (dist > 1.2 || pointer.down) {
          trailPts.push({ x: pointer.x, y: pointer.y, life: 1 });
        }
        while (trailPts.length > maxPts) trailPts.shift();
        trailPts.forEach((pt) => { pt.life -= 0.016 * sm * (1.05 - (p.intensity / 100) * 0.2); });
        trailPts = trailPts.filter((pt) => pt.life > 0);

        if (p.trailStyle === 'line' || p.trailStyle === 'dotted') {
          ctx.save();
          ctx.lineCap = 'round';
          ctx.lineJoin = 'round';
          for (let i = 1; i < trailPts.length; i++) {
            const pt = trailPts[i];
            const prev = trailPts[i - 1];
            const t = pt.life * i / trailPts.length;
            const a = aBase * t * 0.75;
            if (p.trailStyle === 'dotted') {
              ctx.fillStyle = `rgba(${colors.r},${colors.g},${colors.b},${a})`;
              ctx.beginPath();
              ctx.arc(pt.x, pt.y, 1.8 + (p.intensity / 100) * 2.2, 0, Math.PI * 2);
              ctx.fill();
            } else {
              ctx.strokeStyle = `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${a})`;
              ctx.lineWidth = 1.5 + (p.intensity / 100) * 2.5;
              ctx.beginPath();
              ctx.moveTo(prev.x, prev.y);
              ctx.lineTo(pt.x, pt.y);
              ctx.stroke();
            }
          }
          ctx.restore();
        } else if (p.trailStyle === 'particles') {
          trailPts.forEach((pt, i) => {
            const t = pt.life * (i + 1) / trailPts.length;
            const a = aBase * t * 0.7;
            const drift = (i % 3 - 1) * 0.4;
            ctx.fillStyle = `rgba(${colors.r},${colors.g},${colors.b},${a})`;
            ctx.beginPath();
            ctx.arc(pt.x + drift, pt.y - drift * 0.6, 1.2 + t * 2, 0, Math.PI * 2);
            ctx.fill();
          });
        } else {
          ctx.save();
          ctx.globalCompositeOperation = p.theme === 'light' ? 'multiply' : 'screen';
          trailPts.forEach((pt, i) => {
            const t = pt.life * (i + 1) / trailPts.length;
            const a = aBase * t * 0.75;
            const rad = 4 + (p.intensity / 100) * 12;
            const grd = ctx.createRadialGradient(pt.x, pt.y, 0, pt.x, pt.y, rad * 1.6);
            grd.addColorStop(0, `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${a * 0.85})`);
            grd.addColorStop(0.5, `rgba(${colors.r},${colors.g},${colors.b},${a * 0.5})`);
            grd.addColorStop(1, 'rgba(0,0,0,0)');
            ctx.fillStyle = grd;
            ctx.beginPath();
            ctx.arc(pt.x, pt.y, rad * (0.5 + t * 0.5), 0, Math.PI * 2);
            ctx.fill();
          });
          ctx.restore();
        }
      }

      if (p.effect === 'comet') {
        if (pointer.down && pointer.active && !reducedMotion && pointer.speed > 0.5) {
          if (Math.random() < 0.08 + (p.cometIntensity / 100) * 0.18) spawnComet();
        }
        comets = comets.filter((c) => {
          c.x += c.vx * sm * (0.8 + p.cometSpeed / 100);
          c.y += c.vy * sm * (0.8 + p.cometSpeed / 100);
          c.life -= 0.014 * sm;
          if (c.life <= 0 || c.x < -80 || c.x > w + 80 || c.y < -80 || c.y > h + 80) return false;
          const spd = Math.hypot(c.vx, c.vy) || 1;
          const tailX = c.x - (c.vx / spd) * c.len;
          const tailY = c.y - (c.vy / spd) * c.len;
          const grd = ctx.createLinearGradient(c.x, c.y, tailX, tailY);
          grd.addColorStop(0, `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${aBase * c.life * 0.95})`);
          grd.addColorStop(0.4, `rgba(${colors.r},${colors.g},${colors.b},${aBase * c.life * 0.5})`);
          grd.addColorStop(1, 'rgba(0,0,0,0)');
          ctx.strokeStyle = grd;
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(c.x, c.y);
          ctx.lineTo(tailX, tailY);
          ctx.stroke();
          return true;
        });
      }

      if (p.effect === 'ripple') {
        const now = performance.now();
        ripples = ripples.filter((rp) => {
          if (now < rp.born) return true;
          rp.r += (rp.speed || 1) * sm;
          const progress = rp.r / rp.maxR;
          if (progress >= 1) return false;
          const fadeCurve = 1 - progress * progress;
          const vis = (rp.opacity != null ? rp.opacity : 0.55) * fadeCurve;
          if (vis < 0.015) return false;
          const a = aBase * vis;
          ctx.beginPath();
          ctx.strokeStyle = `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${a})`;
          ctx.lineWidth = (0.75 + intense() * 0.65) * (rp.sizeScale || 1);
          ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
          ctx.stroke();
          return true;
        });
      }

      if (p.effect === 'spark') {
        const now = performance.now();
        if (pointer.down && now - lastSpark > 90) {
          lastSpark = now;
          for (let i = 0; i < 4; i++) {
            const a = Math.random() * Math.PI * 2;
            sparks.push({
              x: pointer.x, y: pointer.y,
              vx: Math.cos(a) * (1.5 + Math.random() * 2),
              vy: Math.sin(a) * (1.5 + Math.random() * 2),
              life: 1, r: 1 + Math.random() * 1.5,
            });
          }
        }
        sparks = sparks.filter((s) => {
          s.x += s.vx * sm;
          s.y += s.vy * sm;
          s.life -= 0.028 * sm;
          if (s.life <= 0) return false;
          ctx.fillStyle = `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${aBase * s.life})`;
          ctx.beginPath();
          ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
          ctx.fill();
          return true;
        });
      }

      if (p.effect === 'glow' && pointer.active) {
        const rad = 18 + (p.intensity / 100) * 42;
        const grd = ctx.createRadialGradient(pointer.x, pointer.y, 0, pointer.x, pointer.y, rad);
        grd.addColorStop(0, `rgba(${colors.hi[0]},${colors.hi[1]},${colors.hi[2]},${aBase * 0.35})`);
        grd.addColorStop(0.45, `rgba(${colors.r},${colors.g},${colors.b},${aBase * 0.18})`);
        grd.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = grd;
        ctx.beginPath();
        ctx.arc(pointer.x, pointer.y, rad, 0, Math.PI * 2);
        ctx.fill();
      }

      animRef.current = requestAnimationFrame(frame);
    };

    frame();
    return () => {
      cancelled = true;
      window.removeEventListener('pointermove', onPtrMove);
      window.removeEventListener('pointerdown', onPtrDown);
      window.removeEventListener('pointerup', onPtrUp);
      window.removeEventListener('pointercancel', onPtrUp);
      window.removeEventListener('resize', measure);
      if (animRef.current) cancelAnimationFrame(animRef.current);
    };
  }, [effect, cos && cos.cursorEffectTrailStyle, cos && cos.cursorEffectTrailLength, cos && cos.cursorEffectIntensity,
    cos && cos.cursorEffectRippleCount, cos && cos.cursorEffectRippleSpeed,
    cos && cos.cursorEffectCometDirection, cos && cos.cursorEffectCometIntensity, cos && cos.cursorEffectCometSpeed,
    theme, cursorColor, accentColor, paused]);

  if (effect === 'none') return null;
  const isTouch = typeof window !== 'undefined' && window.matchMedia &&
    window.matchMedia('(hover: none), (pointer: coarse)').matches;
  if (isTouch) return null;

  return (
    <canvas
      ref={canvasRef}
      className="cursor-fx-canvas"
      aria-hidden="true"
      data-cursor-effect={effect}
    />
  );
}

/* =====================================================
   CUSTOM CURSOR
   ===================================================== */

function ringLagToLerp(lag) {
  const t = Math.max(0, Math.min(100, typeof lag === 'number' ? lag : 50)) / 100;
  return 0.55 - t * 0.50;
}

function CustomCursor({ cursorStyle, cursorRingLag, heavyAnim }) {
  const primaryRef = useRef(null);
  const trailRef = useRef(null);
  const heavyRef = useRef(!!heavyAnim);
  const lagRef = useRef(cursorRingLag);
  heavyRef.current = !!heavyAnim;
  lagRef.current = cursorRingLag;
  // No custom cursor on touch / no-hover devices — it would sit frozen and jump
  // on tap. Native cursor is restored via CSS for these devices too.
  const isTouch = typeof window !== 'undefined' && window.matchMedia &&
    window.matchMedia('(hover: none), (pointer: coarse)').matches;

  useEffect(() => {
    if (isTouch) return;
    const primary = primaryRef.current;
    const trail = trailRef.current;
    if (!primary) return;

    let mx = -200; let my = -200;
    let tx = -200; let ty = -200;
    let raf = 0;
    let hidden = false;
    const hasTrail = !!trail;
    const spin = cursorStyle === 'diamond' ? ' rotate(45deg)' : '';
    const offset = cursorStyle === 'pixel' ? 0 : 0;

    const placePrimary = () => {
      primary.style.transform = `translate3d(${mx + offset}px, ${my + offset}px, 0)${spin}`;
    };

    const onMove = (e) => {
      mx = e.clientX;
      my = e.clientY;
      placePrimary();
    };

    const onEnter = () => { if (trail) trail.classList.add('cursor-ring--active'); };
    const onLeave = () => { if (trail) trail.classList.remove('cursor-ring--active'); };
    const SEL = 'a, button, [role="button"], input, textarea, .folder-icon';
    const hoverEls = Array.from(document.querySelectorAll(SEL));
    hoverEls.forEach((el) => {
      el.addEventListener('mouseenter', onEnter);
      el.addEventListener('mouseleave', onLeave);
    });

    const onVis = () => { hidden = document.hidden; };
    document.addEventListener('visibilitychange', onVis);

    const animateTrail = () => {
      if (!hidden && trail) {
        let lerp = ringLagToLerp(lagRef.current);
        if (heavyRef.current) lerp = Math.min(0.65, lerp * 1.35);
        tx += (mx - tx) * lerp;
        ty += (my - ty) * lerp;
        trail.style.transform = `translate3d(${tx}px, ${ty}px, 0)`;
      }
      raf = requestAnimationFrame(animateTrail);
    };

    document.addEventListener('pointermove', onMove, { passive: true });
    if (hasTrail) {
      tx = mx;
      ty = my;
      raf = requestAnimationFrame(animateTrail);
    } else {
      placePrimary();
    }

    return () => {
      document.removeEventListener('pointermove', onMove);
      document.removeEventListener('visibilitychange', onVis);
      hoverEls.forEach((el) => {
        el.removeEventListener('mouseenter', onEnter);
        el.removeEventListener('mouseleave', onLeave);
      });
      cancelAnimationFrame(raf);
    };
  }, [cursorStyle, cursorRingLag, isTouch]);

  if (isTouch) return null;

  if (cursorStyle === 'ring') {
    return (
      <>
        <div className="cursor-dot" ref={primaryRef} />
        <div className="cursor-ring" ref={trailRef} />
      </>);
  }

  if (cursorStyle === 'pixel') {
    return (
      <div className="cursor-pixel" ref={primaryRef}>
        <svg width="22" height="22" viewBox="0 0 22 22" style={{ display: 'block', marginLeft: '-2px', marginTop: '-2px' }}>
          <path d="M2 2 L2 15 L6.5 11.5 L9.5 18 L13 16.5 L10 10.5 L15.5 10.5 Z"
            fill="currentColor" stroke="currentColor" strokeWidth="0.6" strokeLinejoin="round" />
        </svg>
      </div>);
  }

  if (cursorStyle === 'dot') {
    return <div className="cursor-bigdot" ref={primaryRef} />;
  }

  if (cursorStyle === 'cross') {
    return (
      <div className="cursor-cross" ref={primaryRef}>
        <span className="cursor-cross-dot" />
      </div>);
  }

  if (cursorStyle === 'halo') {
    return <div className="cursor-halo" ref={primaryRef} />;
  }

  if (cursorStyle === 'outline') {
    return <div className="cursor-outline" ref={primaryRef} />;
  }

  if (cursorStyle === 'bold') {
    return <div className="cursor-bold" ref={primaryRef} />;
  }

  if (cursorStyle === 'diamond') {
    return <div className="cursor-diamond" ref={primaryRef} />;
  }

  if (cursorStyle === 'square') {
    return <div className="cursor-square" ref={primaryRef} />;
  }

  if (cursorStyle === 'beam') {
    return <div className="cursor-beam" ref={primaryRef} />;
  }

  if (cursorStyle === 'trail') {
    return (
      <>
        <div className="cursor-trail" ref={primaryRef} />
        <div className="cursor-trail cursor-trail__ghost" ref={trailRef} />
      </>);
  }

  // fallback — ring
  return (
    <>
      <div className="cursor-dot" ref={primaryRef} />
      <div className="cursor-ring" ref={trailRef} />
    </>);
}

ReactDOM.createRoot(document.getElementById('root')).render(<App />);