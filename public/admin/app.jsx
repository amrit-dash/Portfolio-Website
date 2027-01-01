/* global React, ReactDOM */
/* =====================================================
   amrit.os ADMIN — app shell
   Login · sidebar · routing · overview/analytics ·
   live-preview drawer · publish · sync & deploy
   ===================================================== */
const { useState: useAState, useEffect: useAEffect, useRef: useARef, useMemo: useAMemo } = React;

// The single Google account allowed into the console. Mirrors OWNER_EMAIL in
// functions/index.js and the isOwner() checks in firestore.rules / storage.rules.
const OWNER_EMAIL = 'amrit.dash60@gmail.com';

/* ---------- Login (Firebase Auth, Google, owner-only) ---------- */
function Login({ onGoogle, error, busy }) {
  return (
    <div className="login">
      <div className="login__crt">
        <div className="login__bar">
          <div className="login__lights"><span /><span /><span /></div>
          <span style={{ flex: 1, textAlign: 'center' }}>~/system/admin — authenticate</span>
          <span style={{ opacity: .5 }}>secure</span>
        </div>
        <form className="login__body" onSubmit={(e) => e.preventDefault()}>
          <pre className="login__ascii">{`  ▄▀█ █▀▄ █▀▄▀█ █ █▄░█
  █▀█ █▄▀ █░▀░█ █ █░▀█   . os`}</pre>
          <div className="login__head"><b>RESTRICTED</b> — amrit.os control panel</div>
          <div className="login__lead">Not linked from the site. Sign in with the owner Google account.<span className="login__cursor" /></div>
          <button className="login__btn" type="button" onClick={onGoogle} disabled={busy}>
            {busy ? 'AUTHENTICATING…' : 'SIGN IN WITH GOOGLE →'}
          </button>
          {error && <div className="login__err">✕ {error}</div>}
          <div className="login__hint">access restricted to <b style={{ color: 'var(--accent)' }}>{OWNER_EMAIL}</b> · Firebase Auth</div>
        </form>
      </div>
    </div>
  );
}

/* ---------- Overview / analytics ---------- */
function Stat({ icon, label, num, delta, down }) {
  const { AdminIcon } = window.ADMIN_UI;
  return (
    <div className="stat">
      <span className="stat__ico"><AdminIcon name={icon} size={20} /></span>
      <div className="stat__lbl">{label}</div>
      <div className="stat__num">{num}</div>
      {delta && <div className={'stat__delta' + (down ? ' down' : '')}>{down ? '▼' : '▲'} {delta}</div>}
    </div>
  );
}

// Where the draft differs from the live site; each name opens its editor.
function ChangedSections({ changes, go }) {
  if (!changes.length) return null;
  return (
    <div className="draft-changes">
      <span>Changed:</span>
      {changes.map(({ label, route }) => <button key={route} type="button" className="draft-changes__item" onClick={() => go(route)}>{label}</button>)}
    </div>
  );
}

function Overview({ content, analytics, draftChanges, hasUnpublishedEdits, showSyncFromLive, onPublish, onPreview, onDiscard, onSyncFromPublished, onResetAnalytics, go, canPublish, publishing }) {
  const { PageHead, Panel, Btn, AdminIcon } = window.ADMIN_UI;
  const hasData = (analytics.totalEvents || 0) > 0;
  const max = Math.max(1, ...analytics.history);
  const maxProj = Math.max(1, ...analytics.topProjects.map((p) => p.opens));
  return (
    <div>
      <PageHead eyebrow="/DASHBOARD" title="Overview">Live snapshot of the portfolio — stats, traffic and recent activity update in real time from the live site.</PageHead>

      {showSyncFromLive && (
        <div className="callout callout--actions" style={{ borderLeftColor: 'var(--warn)' }}>
          <AdminIcon name="sync" size={16} />
          <div className="callout__body"><b>Draft differs from the live site.</b> Your editing draft may be missing content that visitors see (for example a timeline entry). Sync from the live published snapshot to match what is on the site.</div>
          <div className="callout__actions">
            <Btn sm kind="danger" icon="sync" onClick={onSyncFromPublished}>Sync draft from live site</Btn>
          </div>
        </div>
      )}

      {hasUnpublishedEdits && (
        <div className="callout callout--actions" style={{ borderLeftColor: 'var(--warn)' }}>
          <AdminIcon name="info" size={16} />
          <div className="callout__body"><b>You have unpublished changes.</b> They're saved to your draft but not live yet. Preview, then publish to push them to the site.<ChangedSections changes={draftChanges} go={go} /></div>
          <div className="callout__actions">
            <Btn sm kind="ghost" icon="reset" onClick={onDiscard}>Discard</Btn>
            <Btn sm icon="eye" onClick={onPreview}>Preview</Btn>
            <Btn sm kind="primary" icon="publish" onClick={onPublish} disabled={!canPublish}>{publishing ? 'Publishing…' : 'Publish'}</Btn>
          </div>
        </div>
      )}

      {!hasData && (
        <div className="callout">
          <AdminIcon name="info" size={16} />
          <div style={{ flex: 1 }}>No visits counted yet. Page views, CV downloads, project opens and bot chats on the live site show up here.</div>
        </div>
      )}

      <div className="stats">
        <Stat icon="eye" label="PAGE VIEWS" num={analytics.pageViews.toLocaleString()} />
        <Stat icon="download" label="CV DOWNLOADS" num={analytics.cvDownloads.toLocaleString()} />
        <Stat icon="chat" label="BOT CHATS" num={analytics.botChats.toLocaleString()} />
        <Stat icon="projects" label="PROJECT OPENS" num={analytics.projectOpens.toLocaleString()} />
      </div>

      <div className="grid2">
        <Panel title="Traffic" sub="live · last 14 days">
          {hasData ? (
            <div className="spark">
              {analytics.history.map((v, i) => <div key={i} className="bar" style={{ height: Math.max(2, v / max * 100) + '%' }} title={v + ' views'} />)}
            </div>
          ) : (
            <p className="helptext" style={{ margin: 0 }}>Waiting for visits. Reload the live site to seed a data point.</p>
          )}
        </Panel>
        <Panel title="Most-opened projects" sub="live">
          {analytics.topProjects.length === 0 ? (
            <p className="helptext" style={{ margin: 0 }}>No project opens yet.</p>
          ) : (
            <div className="bars">
              {analytics.topProjects.map((p, i) => (
                <div className="barrow" key={i}>
                  <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.name}</span>
                  <span className="track"><span className="fill" style={{ width: (p.opens / maxProj * 100) + '%' }} /></span>
                  <span className="v">{p.opens}</span>
                </div>
              ))}
            </div>
          )}
        </Panel>
      </div>

      <div className="grid2">
        <Panel title="Recent activity" sub="live · latest 5" actions={<Btn sm kind="ghost" onClick={() => go('analytics')}>View all →</Btn>}>
          {analytics.activity.length === 0 ? (
            <p className="helptext" style={{ margin: 0 }}>No activity captured yet.</p>
          ) : (
            <ul className="activity">
              {analytics.activity.slice(0, 5).map((a, i) => (
                <li key={i}><span className="when">{a.when}</span><span className="dot" /><span>{a.what}</span><span className="who">{a.who}</span></li>
              ))}
            </ul>
          )}
        </Panel>
        <Panel title="Content summary" sub="live draft">
          <div className="bars">
            {[['expertise', 'Expertise modules', 'expertise'], ['work', 'Work entries', 'experience'], ['projects', 'Projects', 'projects'], ['contact', 'Social links', 'contact.socials'], ['bot', 'Bot Q&A pairs', 'bot.qa']].map(([icon, label, path]) => {
              const arr = path.split('.').reduce((o, k) => (o && k !== '__proto__' && k !== 'constructor' && k !== 'prototype' ? Reflect.get(o, k) : null), content);
              const n = Array.isArray(arr) ? arr.length : 0;
              const route = Reflect.get({ expertise: 'expertise', experience: 'work', projects: 'projects', 'contact.socials': 'contact', 'bot.qa': 'bot' }, path);
              return (
                <div className="barrow" key={path} style={{ gridTemplateColumns: '24px 1fr 70px' }}>
                  <AdminIcon name={icon} size={16} />
                  <span>{label}</span>
                  <Btn sm kind="ghost" onClick={() => go(route)}>{n} →</Btn>
                </div>
              );
            })}
          </div>
        </Panel>
      </div>
    </div>
  );
}

/* ---------- Analytics (dedicated page) ---------- */
const ACT_FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'view', label: 'Views' },
  { value: 'project:open', label: 'Projects' },
  { value: 'cv:download', label: 'CV' },
  { value: 'bot:chat', label: 'Bot' },
  { value: 'social:click', label: 'Social' },
  { value: 'link:click', label: 'Links' },
  { value: 'cta:click', label: 'CTA' },
];

/* Every visitor has a number. Their browser keeps it, so a visitor who clears it counts as new. */
function GuestsPanel({ guests }) {
  const { Panel } = window.ADMIN_UI;
  const { total, returning, visits, rows } = guests;
  const plural = (n, word) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;
  return (
    <Panel title="Guests" sub={total ? `${plural(total, 'guest')} · ${returning.toLocaleString()} came back · ${plural(visits, 'visit')}` : 'live'}>
      {rows.length === 0 ? <p className="helptext" style={{ margin: 0 }}>No guests yet. Each new visitor gets the next number.</p> : (
        <div className="guests">
          <div className="guests__row guests__row--head"><span>Guest</span><span>From</span><span>Visits</span><span>Bot chats</span><span>Last seen</span></div>
          {rows.map((g) => (
            <div className="guests__row" key={g.number}>
              <b>guest{g.number}</b>
              <span className="guests__from">{g.where}{g.source && <small> via {g.source}</small>}</span>
              <span><i>Visits </i>{g.visits}</span>
              <span><i>Bot chats </i>{g.chats}</span>
              <span>{g.when}</span>
            </div>
          ))}
        </div>
      )}
    </Panel>
  );
}

function AnalyticsPage({ analytics, onReset }) {
  const { PageHead, Panel, Btn, AdminIcon, Segmented } = window.ADMIN_UI;
  const a = analytics;
  const daily = a.daily || [];
  const [actFilter, setActFilter] = useAState('all');

  // Aggregate map-style breakdowns across the loaded day-buckets.
  const agg = (field) => {
    const out = {};
    if (field === '__proto__' || field === 'constructor' || field === 'prototype') return [];
    daily.forEach((d) => {
      const m = Reflect.get(d, field) || {};
      for (const k in m) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        Reflect.set(out, k, (Reflect.get(out, k) || 0) + Reflect.get(m, k));
      }
    });
    return Object.entries(out).sort((x, y) => y[1] - x[1]);
  };
  // Aggregate a label off the recent event feed (region/city aren't in daily buckets).
  const aggEvents = (key) => {
    const out = {};
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') return [];
    a.activity.forEach((e) => {
      const v = Reflect.get(e, key);
      if (v && typeof v === 'string' && v !== '__proto__' && v !== 'constructor' && v !== 'prototype') {
        Reflect.set(out, v, (Reflect.get(out, v) || 0) + 1);
      }
    });
    return Object.entries(out).sort((x, y) => y[1] - x[1]);
  };
  const bySource = agg('bySource');
  const byCountry = agg('byCountry');
  const bySocial = agg('bySocial');
  const byCity = aggEvents('city');
  const byRegion = aggEvents('region');
  const eventMix = [
    ['Page views', a.pageViews], ['Project opens', a.projectOpens], ['CV downloads', a.cvDownloads],
    ['Bot chats', a.botChats], ['Social clicks', a.socialClicks || 0], ['Link clicks', a.linkClicks || 0],
    ['CTA clicks', a.ctaClicks || 0],
  ].filter((r) => r[1] > 0).sort((x, y) => y[1] - x[1]);
  const maxHist = Math.max(1, ...a.history);
  const hasData = (a.totalEvents || 0) > 0;

  const filteredActivity = actFilter === 'all' ? a.activity : a.activity.filter((e) => e.type === actFilter);

  // Infinite scroll: pull the next 20-event page when the feed nears its bottom.
  // Reads happen only on scroll, never as one upfront 150-doc listener.
  const onActivityScroll = (e) => {
    const el = e.currentTarget;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 90) a.loadMoreEvents && a.loadMoreEvents();
  };

  // Fresh feed on every visit — drop scroll-appended pages; the live head listener
  // (useAnalytics) keeps the top current while signed in.
  useAEffect(() => {
    if (a.resetActivityPagination) a.resetActivityPagination();
  }, []);

  const Bars = ({ rows, label, empty, sub }) => {
    const max = Math.max(1, ...rows.map((r) => r[1]));
    return (
      <Panel title={label} sub={sub}>
        {rows.length === 0 ? <p className="helptext" style={{ margin: 0 }}>{empty}</p> : (
          <div className="bars">
            {rows.slice(0, 8).map(([name, n]) => (
              <div className="barrow" key={name}>
                <span style={{ whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{name}</span>
                <span className="track"><span className="fill" style={{ width: (n / max * 100) + '%' }} /></span>
                <span className="v">{n}</span>
              </div>
            ))}
          </div>
        )}
      </Panel>
    );
  };

  return (
    <div className="page--analytics">
      <PageHead eyebrow="/ANALYTICS" title="Analytics" actions={hasData ? <Btn sm kind="ghost" icon="trash" onClick={onReset}>Clear all</Btn> : null}>
        Real visitor activity captured from the live site — last 30 days. Counts update in real time as events come in.
      </PageHead>

      {!hasData && (
        <div className="callout"><AdminIcon name="info" size={16} /><div>No analytics captured yet. Open the <a href="index.html" target="_blank" rel="noreferrer" style={{ color: 'var(--accent)' }}>live portfolio</a> and interact — views, project opens, CV downloads, bot chats, social/link/CTA clicks all flow in here.</div></div>
      )}

      <div className="stats">
        <Stat icon="eye" label="PAGE VIEWS" num={a.pageViews.toLocaleString()} />
        <Stat icon="projects" label="PROJECT OPENS" num={a.projectOpens.toLocaleString()} />
        <Stat icon="download" label="CV DOWNLOADS" num={a.cvDownloads.toLocaleString()} />
        <Stat icon="chat" label="BOT CHATS" num={a.botChats.toLocaleString()} />
        <Stat icon="contact" label="SOCIAL CLICKS" num={(a.socialClicks || 0).toLocaleString()} />
        <Stat icon="link" label="LINK CLICKS" num={(a.linkClicks || 0).toLocaleString()} />
        <Stat icon="hero" label="CTA CLICKS" num={(a.ctaClicks || 0).toLocaleString()} />
        <Stat icon="overview" label="TOTAL EVENTS" num={(a.totalEvents || 0).toLocaleString()} />
      </div>

      <GuestsPanel guests={a.guests} />

      <Panel title="Traffic" sub="page views · last 14 days">
        {hasData ? (
          <div className="spark">
            {a.history.map((v, i) => <div key={i} className="bar" style={{ height: Math.max(2, v / maxHist * 100) + '%' }} title={v + ' views'} />)}
          </div>
        ) : <p className="helptext" style={{ margin: 0 }}>Waiting for visits.</p>}
      </Panel>

      <div className="grid2">
        <Bars rows={eventMix} label="Engagement mix" sub="by event type" empty="No events yet." />
        <Bars rows={a.topProjects.map((p) => [p.name, p.opens])} label="Most-opened projects" empty="No project opens yet." />
      </div>
      <div className="grid2">
        <Bars rows={bySource} label="Traffic sources" empty="No referrers captured yet." />
        <Bars rows={bySocial} label="Social link clicks" empty="No social clicks yet." />
      </div>
      <div className="grid2">
        <Bars rows={byCountry} label="By country" empty="No location data yet." />
        <Bars rows={byCity} label="By city" sub="recent visitors" empty="No city data yet." />
      </div>
      {byRegion.length > 0 && (
        <Bars rows={byRegion} label="By region" sub="recent visitors" empty="No region data yet." />
      )}

      <Panel
        className="panel--activity"
        title="Recent activity"
        sub={filteredActivity.length + (actFilter === 'all' ? ' loaded' : ' matching') + (a.eventsDone ? '' : ' · scroll for more') + ' · live'}
        actions={
          <div className="panel__actions">
            <Segmented value={actFilter} options={ACT_FILTERS} onChange={(v) => setActFilter(v)} />
            <Btn sm kind="ghost" icon="reset" onClick={() => a.refreshEvents && a.refreshEvents()} title="Reload latest events"><span className="btn__label">Refresh</span></Btn>
          </div>
        }>
        {filteredActivity.length === 0 ? <p className="helptext" style={{ margin: 0 }}>{a.eventsLoading ? 'Loading…' : 'No matching activity.'}</p> : (
          <>
            <ul className="activity activity--scroll" onScroll={onActivityScroll}>
              {filteredActivity.map((ev, i) => (
                <li key={i}><span className="when">{ev.when}</span><span className="dot" /><span>{ev.what}</span><span className="who">{ev.who}</span></li>
              ))}
            </ul>
            <div className="activity__foot helptext">
              {a.eventsLoading ? 'Loading more…' : a.eventsDone ? 'All caught up.' : 'Scroll for more…'}
            </div>
          </>
        )}
      </Panel>

      <Panel title="Function logs" sub="agent + bot + functions · newest first, live">
        <p className="helptext" style={{ marginTop: 0, marginBottom: 12 }}>
          Read-only feed from Cloud Logging — every function's successes, errors and notifications, newest first. Cached locally for instant reopen; scroll for older lines.
        </p>
        {window.ADMIN_LOGS && window.ADMIN_LOGS.LogsView
          ? <window.ADMIN_LOGS.LogsView source="all" height={420} />
          : <p className="helptext" style={{ margin: 0 }}>Logs view unavailable.</p>}
      </Panel>
    </div>
  );
}

/* ---------- Sync & deploy ---------- */
function formatHistoryTime(ts) {
  const iso = window.ADMIN_STORE.fsTsToIso(ts);
  return iso ? new Date(iso).toLocaleString() : '—';
}

/* Opens every link of the draft from the server and lists the ones that lead nowhere. */
function LinkCheck({ go }) {
  const { Panel, Btn } = window.ADMIN_UI;
  const [state, setState] = React.useState({}); // { busy, checked, broken, problem }
  const run = async () => {
    setState({ busy: true });
    let answer;
    try { answer = await window.ADMIN_STORE.Store.automation('checkLinks', {}); } catch (e) { answer = null; }
    setState(answer && !answer.error ? answer : { problem: (answer && answer.message) || 'The server did not answer. Try again.' });
  };
  const { busy, checked, broken, problem } = state;
  return (
    <Panel title="Links" sub="projects, contact, cards" actions={<Btn sm icon="search" onClick={run} disabled={busy}>{busy ? 'Checking…' : 'Check links'}</Btn>}>
      <p className="helptext" style={{ margin: 0 }} role={problem ? 'alert' : 'status'} data-tone={problem ? 'error' : undefined}>
        {problem || (busy ? 'Opening every link. This can take half a minute.'
          : !broken ? 'Opens every link in your draft and lists the ones that lead nowhere.'
          : broken.length ? `${broken.length} of ${checked} links need a look.` : `All ${checked} links work.`)}
      </p>
      {broken && broken.length > 0 && (
        <ul className="linkcheck">
          {broken.map((l, i) => (
            <li key={i}>
              <span><b>{l.where}</b> · {l.label}<small>{l.problem}</small><small className="mono">{l.href}</small></span>
              <Btn sm kind="ghost" onClick={() => go(l.route)}>Open</Btn>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

function SyncPage({
  publishedAt, draftArchive, publishedVersions, onPublish, onSyncFromPublished,
  onPreview, onRevertVersion, onRevertDraft, canPublish, publishing, revertingVersionId,
  revertingDraft, showSyncFromLive, draftChanges, go,
}) {
  const { PageHead, Panel, Btn } = window.ADMIN_UI;
  const projectId = (window.FIREBASE_CONFIG && window.FIREBASE_CONFIG.projectId) || 'amrit-dash-portfolio';
  const consoleHref = (path) => `https://console.firebase.google.com/project/${projectId}/${path}`;
  const draftSavedAt = draftArchive && draftArchive.updatedAt
    ? formatHistoryTime(draftArchive.updatedAt)
    : '—';
  const canRevertDraft = !!(draftArchive && draftArchive.content);
  const canSync = showSyncFromLive;

  const handleRevertVersion = (version) => {
    if (!version || version.isCurrent || !onRevertVersion) return;
    const when = formatHistoryTime(version.publishedAt);
    if (!confirm(`Deploy the snapshot from ${when}? The live site will switch to this version.`)) return;
    onRevertVersion(version.id);
  };

  const handleRevertDraft = () => {
    if (!canRevertDraft || !onRevertDraft) return;
    if (!confirm('Restore your draft from the snapshot saved before the last publish or deploy revert? Current draft edits will be replaced.')) return;
    onRevertDraft();
  };

  return (
    <div className="canvas--narrow sync-page">
      <PageHead eyebrow="/SYSTEM.SYNC" title="Sync & deploy" />

      <Panel title="Deploy actions">
        <div className="sync-deploy__actions">
          <Btn icon="eye" onClick={onPreview}>Preview draft</Btn>
          <Btn kind="primary" icon="publish" onClick={onPublish} disabled={!canPublish}>{publishing ? 'Publishing…' : 'Publish to site'}</Btn>
          {canSync && (
            <Btn kind="ghost" icon="sync" onClick={onSyncFromPublished}>Sync from live</Btn>
          )}
        </div>
        <ChangedSections changes={draftChanges} go={go} />
        {publishedAt && (
          <p className="helptext sync-deploy__meta">Live site updated {new Date(publishedAt).toLocaleString()}</p>
        )}
      </Panel>

      <LinkCheck go={go} />

      <Panel title="Version history" sub="last 3 retained">
        {publishedVersions.length === 0 ? (
          <p className="helptext" style={{ margin: 0 }}>No version history yet — publish to create the first snapshot.</p>
        ) : (
          <div className="bars sync-version-list">
            {publishedVersions.map((version) => (
              <div className="barrow sync-version-row" key={version.id}>
                <span className="sync-version-row__label">
                  {version.isCurrent ? (
                    <strong className="sync-version-row__title">Currently deployed</strong>
                  ) : (
                    <span className="sync-version-row__title sync-version-row__title--muted">Historical snapshot</span>
                  )}
                </span>
                <span className="mono sync-version-row__time">{formatHistoryTime(version.publishedAt)}</span>
                {version.isCurrent ? (
                  <span className="sync-live"><span className="dot" />Live</span>
                ) : (
                  <Btn
                    sm
                    kind="ghost"
                    className="sync-revert-btn"
                    icon="reset"
                    disabled={!!revertingVersionId}
                    onClick={() => handleRevertVersion(version)}
                  >
                    {revertingVersionId === version.id ? 'Reverting…' : 'Revert'}
                  </Btn>
                )}
              </div>
            ))}
          </div>
        )}
      </Panel>

      <Panel title="Draft" sub="saved before publish or revert">
        <div className="bars">
          <div className="barrow sync-draft-row">
            <span className="sync-version-row__title">Last saved draft</span>
            <span className="mono sync-version-row__time">{draftSavedAt}</span>
            <Btn
              sm
              kind="ghost"
              className="sync-revert-btn"
              icon="reset"
              disabled={!canRevertDraft || revertingDraft}
              onClick={handleRevertDraft}
            >
              {revertingDraft ? 'Restoring…' : 'Revert draft'}
            </Btn>
          </div>
        </div>
      </Panel>

      <div className="sync-firestore-links">
        <span className="helptext">Firebase Console</span>
        <a className="sync-firestore-links__open" href={consoleHref('')} target="_blank" rel="noreferrer">Open console ↗</a>
      </div>
    </div>
  );
}


/* ---------- Live preview drawer ----------
   The preview iframe is the real portfolio loaded with ?adminpreview. It can be
   a *different origin* than this console, so localStorage can't hand it the
   draft. Instead we stream the current snapshot to it over postMessage: the
   iframe announces 'amritos:preview-ready', we reply with the draft (or the
   published snapshot), and we re-push on every edit — so theme/accent/font/copy
   changes show live and never revert to the last published copy. */
function PreviewDrawer({ open, mode, onClose, onMode, content, publishedContent, showSyncFromLive, onSyncFromPublished, canDiscard, onDiscard, showBoot, onShowBoot }) {
  const { AdminIcon, Btn, Toggle } = window.ADMIN_UI;
  const [device, setDevice] = useAState('desktop');
  const [narrow, setNarrow] = useAState(() => typeof window !== 'undefined' && window.matchMedia('(max-width: 820px)').matches);
  const [previewKey, setPreviewKey] = useAState(0);
  const frameRef = useARef(null);
  useAEffect(() => { if (open) setPreviewKey((n) => n + 1); }, [open, mode]);
  useAEffect(() => {
    if (!open) return;
    setPreviewKey((n) => n + 1);
  }, [showBoot]);
  useAEffect(() => {
    const mq = window.matchMedia('(max-width: 820px)');
    const onChange = () => setNarrow(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  const post = React.useCallback(() => {
    try {
      const win = frameRef.current && frameRef.current.contentWindow;
      if (!win) return;
      const raw = mode === 'published' ? (publishedContent || content) : content;
      // Merge defaults so cosmetics/wallpaper/vignette fields always reach the iframe.
      const snap = (typeof window.mergeContent === 'function') ? window.mergeContent(raw) : raw;
      win.postMessage({ type: 'amritos:preview', content: snap }, '*');
    } catch (e) { /* cross-origin guard */ }
  }, [mode, content, publishedContent]);

  const refreshPreview = React.useCallback(() => setPreviewKey((n) => n + 1), []);

  // Reply to the iframe's ready handshake (covers initial load + every reload).
  useAEffect(() => {
    const onMsg = (ev) => { if (ev && ev.data && ev.data.type === 'amritos:preview-ready') post(); };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [post]);
  // Re-push whenever the draft, mode, or drawer state changes (no reload needed).
  useAEffect(() => { if (open) post(); }, [open, content, mode, previewKey, post]);

  // Target the site ROOT (not index.html): hosts redirect /index.html → /
  // (Firebase, and `serve` locally) and that 301 *drops the query string*, so
  // ?adminpreview would be lost and the preview iframe would never enter preview
  // mode (no postMessage handshake → shows published, never the draft).
  const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  const portfolioBase = isLocal ? '/' : ((window.PORTFOLIO_URL || '').replace(/\/$/, '') + '/');
  const previewParams = new URLSearchParams({ adminpreview: '1', _: String(previewKey) });
  if (showBoot) previewParams.set('showboot', '1');
  const previewSrc = portfolioBase + '?' + previewParams.toString();
  const openHref = portfolioBase;
  const phoneChrome = device === 'mobile' && !narrow;
  const frameProps = {
    ref: frameRef,
    key: previewKey,
    title: 'preview',
    src: previewSrc,
    onLoad: post,
  };
  return (
    <>
      <div className="preview-scrim" data-open={open} onClick={onClose} />
      <div className="preview-drawer" data-open={open} data-narrow={narrow ? 'true' : 'false'}>
        <div className="preview-drawer__bar">
          <div className="preview-drawer__head">
            <AdminIcon name="eye" size={15} />
            <span>Live preview</span>
          </div>
          <div className="preview-drawer__tools">
            <div className="seg preview-drawer__mode" style={{ padding: 2 }}>
              <button type="button" data-on={mode === 'draft'} onClick={() => onMode('draft')} style={{ fontSize: 11, padding: '4px 10px' }}>Draft</button>
              <button type="button" data-on={mode === 'published'} onClick={() => onMode('published')} style={{ fontSize: 11, padding: '4px 10px' }}>Published</button>
            </div>
            {!narrow && (
              <>
                <span className="spacer" />
                <div className="devicebar preview-drawer__device">
                  <button type="button" data-on={device === 'desktop'} onClick={() => setDevice('desktop')} title="Desktop"><AdminIcon name="desktop" size={15} /></button>
                  <button type="button" data-on={device === 'mobile'} onClick={() => setDevice('mobile')} title="Mobile"><AdminIcon name="mobile" size={15} /></button>
                </div>
              </>
            )}
            {canDiscard && (
              <Btn sm kind="ghost" icon="reset" onClick={onDiscard} title="Discard unpublished edits and revert draft to last published snapshot">Discard draft</Btn>
            )}
            <label className="preview-drawer__boot" title="Show boot splash on preview load">
              <span>Boot splash</span>
              <Toggle value={!!showBoot} onChange={onShowBoot} />
            </label>
            {showSyncFromLive && (
              <button type="button" className="btn btn--sm btn--danger" onClick={onSyncFromPublished} title="Replace draft with the live published snapshot"><AdminIcon name="sync" size={13} />Sync from live</button>
            )}
            <a className="btn btn--sm" href={openHref} target="_blank" rel="noreferrer"><AdminIcon name="link" size={13} />Open</a>
            <div className="preview-drawer__actions">
              <button type="button" className="iconbtn preview-drawer__refresh" onClick={refreshPreview} title="Reload preview" aria-label="Reload preview"><AdminIcon name="reset" size={15} /></button>
              <button type="button" className="iconbtn preview-drawer__close" onClick={onClose} aria-label="Close preview"><AdminIcon name="x" size={15} /></button>
            </div>
          </div>
        </div>
        {open && (
          phoneChrome
            ? <div className="preview-drawer__phone">
              <iframe {...frameProps} className="preview-drawer__frame preview-drawer__frame--phone" />
            </div>
            : <iframe {...frameProps} className="preview-drawer__frame" />
        )}
      </div>
    </>
  );
}

/* ---------- Sidebar ---------- */
const NAV = [
  { group: 'DASHBOARD', items: [{ id: 'overview', label: 'Overview', icon: 'overview' }, { id: 'analytics', label: 'Analytics', icon: 'eye' }] },
  {
    group: 'CONTENT', items: [
      { id: 'hero', label: 'Hero & intro', icon: 'hero' },
      { id: 'about', label: 'About', icon: 'about' },
      { id: 'expertise', label: 'Expertise', icon: 'expertise', count: 'expertise' },
      { id: 'work', label: 'Work history', icon: 'work', count: 'experience' },
      { id: 'projects', label: 'Projects', icon: 'projects', count: 'projects' },
      { id: 'cards', label: 'Education & awards', icon: 'award', count: 'cards' },
      { id: 'contact', label: 'Contact', icon: 'contact', count: 'contact.socials' },
    ]
  },
  {
    group: 'ASSETS & LOOK', items: [
      { id: 'media', label: 'CV & media', icon: 'media' },
      { id: 'appearance', label: 'Appearance', icon: 'palette' },
    ]
  },
  { group: 'AUTOMATION', items: [{ id: 'review', label: 'Review', icon: 'check' }, { id: 'workflows', label: 'Workflows', icon: 'automation' }] },
  {
    group: 'ASSISTANT', items: [
      { id: 'agent', label: 'Agent', icon: 'chip' },
      { id: 'bot', label: 'AmritBot', icon: 'bot', count: 'bot.qa' },
    ]
  },
  { group: 'SYSTEM', items: [{ id: 'sync', label: 'Sync & deploy', icon: 'sync' }] },
];

const TITLES = { overview: 'Overview', analytics: 'Analytics', hero: 'Hero & intro', about: 'About', expertise: 'Expertise', work: 'Work history', projects: 'Projects', cards: 'Education & awards', contact: 'Contact', media: 'CV & media', appearance: 'Appearance', review: 'Review', workflows: 'Workflows', agent: 'Agent', bot: 'AmritBot', sync: 'Sync & deploy' };

// Draft sync status in the sidebar/topbar — same slot as inbox triage (pending → saving → saved/error).
function DraftSavingIndicator({ status, placement = 'sidebar' }) {
  if (!status || status === 'idle') return null;
  const spinning = status === 'pending' || status === 'saving';
  const label = spinning ? 'Saving…' : status === 'saved' ? 'Saved' : status === 'error' ? 'Draft not saved' : '';
  return (
    <div className={'inboxrun inboxrun--status inboxrun--' + placement + (status === 'saved' ? ' inboxrun--ok' : '') + (status === 'error' ? ' inboxrun--err' : '')} role="status" aria-live="polite">
      {spinning && <span className="inboxrun__spin" />}
      {status === 'saved' && <span className="inboxrun__ico" aria-hidden="true">✓</span>}
      {status === 'error' && <span className="inboxrun__ico inboxrun__ico--err" aria-hidden="true">!</span>}
      <span className="inboxrun__t">{label}</span>
    </div>
  );
}

// The owner's Google profile picture; the initials show when there is none or it cannot load.
function OwnerAvatar({ user }) {
  const google = ((user && user.providerData) || []).find((p) => p && p.providerId === 'google.com');
  const src = (google && google.photoURL) || (user && user.photoURL) || '';
  const [failedSrc, setFailedSrc] = useAState(null);
  if (!src || failedSrc === src) return <span className="side__avatar">AD</span>;
  return <img className="side__avatar" src={src} alt="" referrerPolicy="no-referrer" onError={() => setFailedSrc(src)} />;
}

function Sidebar({ user, route, go, content, reviewCount, draftSyncStatus, onLogout, open, onClose, adminTheme, setAdminTheme, adminAccent, setAdminAccent }) {
  const { AdminIcon } = window.ADMIN_UI;
  return (
    <aside className={'side' + (open ? ' side--open' : '')}>
      <div className="side__brand">
        <span className="side__mark"><AdminIcon name="os-window" size={30} /></span>
        <span className="side__name">amrit.os<small>ADMIN CONSOLE</small></span>
        <ConsoleThemeMenu theme={adminTheme} setTheme={setAdminTheme} accent={adminAccent} setAccent={setAdminAccent} />
        <button className="side__close" onClick={onClose} aria-label="Close menu"><AdminIcon name="x" size={16} /></button>
      </div>
      <nav className="side__nav">
        {NAV.map((g) => (
          <div key={g.group}>
            <div className="side__group">{g.group}</div>
            {g.items.map((it) => {
              let cnt = (it.id === 'review' && reviewCount) || null;
              if (it.count) {
                const arr = it.count.split('.').reduce((o, k) => (o != null && k !== '__proto__' && k !== 'constructor' && k !== 'prototype' ? Reflect.get(o, k) : undefined), content);
                cnt = Array.isArray(arr) ? arr.length : null;
              }
              return (
                <button key={it.id} className="navitem" data-active={route === it.id} onClick={() => go(it.id)}>
                  <AdminIcon name={it.icon} size={16} />
                  <span>{it.label}</span>
                  {cnt != null && <span className="cnt">{cnt}</span>}
                </button>
              );
            })}
          </div>
        ))}
      </nav>
      {window.ADMIN_INBOX && <window.ADMIN_INBOX.InboxRunnerIndicator go={go} placement="sidebar" />}
      <DraftSavingIndicator status={draftSyncStatus} placement="sidebar" />
      <div className="side__foot">
        <div className="side__user">
          <OwnerAvatar user={user} />
          <div><div style={{ fontSize: 12, color: 'var(--fg)' }}>Amrit Dash</div><div className="mono" style={{ fontSize: 10, color: 'var(--fg-mute)' }}>administrator</div></div>
          <button className="side__logout" onClick={onLogout} title="Sign out"><AdminIcon name="logout" size={14} /></button>
        </div>
      </div>
    </aside>
  );
}

/* ---------- Console-theme menu (header) ----------
   A glowing rounded-square icon in the topbar. Opens a popover that adjusts the
   ADMIN CONSOLE's own theme + accent only — it never touches the portfolio's
   cosmetics (owned by the Appearance editor). Persisted per-owner so it follows
   across sessions and devices. */
const CONSOLE_ACCENTS = ['#c8e856', '#ff7a3d', '#7a9eff', '#ffd25a', '#9d7cff'];
function ConsoleThemeMenu({ theme, setTheme, accent, setAccent }) {
  const { Segmented, Swatches } = window.ADMIN_UI;
  const [open, setOpen] = useAState(false);
  const ref = useARef(null);
  useAEffect(() => {
    if (!open) return;
    const onDoc = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const onEsc = (e) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onEsc);
    return () => { document.removeEventListener('mousedown', onDoc); document.removeEventListener('keydown', onEsc); };
  }, [open]);
  return (
    <div className="cthm" ref={ref}>
      <button className="cthm__btn" data-on={open} onClick={() => setOpen((o) => !o)} title="Console theme" aria-label="Console theme" aria-expanded={open} />

      {open && (
        <div className="cthm__pop">
          <div className="qa__lbl">Console mode</div>
          <Segmented value={theme} options={[{ value: 'dark', label: 'Dark' }, { value: 'light', label: 'Light' }]} onChange={setTheme} />
          <div className="qa__lbl" style={{ marginTop: 13 }}>Console accent</div>
          <Swatches value={accent} options={CONSOLE_ACCENTS} onChange={setAccent} allowCustom={true} />
          <p className="helptext" style={{ marginTop: 11, marginBottom: 0, fontSize: 11 }}>Styles this console only — the portfolio's look lives in <b style={{ color: 'var(--fg)' }}>Appearance</b>. Saved to your account.</p>
        </div>
      )}
    </div>
  );
}

/* ---------- Undo and redo ----------
   Cmd+Z and Shift+Cmd+Z (Ctrl+Z and Ctrl+Y on Windows) everywhere. A text field that is not part
   of the draft, such as the agent's message box, keeps the undo of the browser. */
const IS_MAC = /Mac|iPhone|iPad/.test(navigator.platform || '');
const STEP_KEYS = IS_MAC ? { undo: '⌘Z', redo: '⇧⌘Z' } : { undo: 'Ctrl+Z', redo: 'Ctrl+Y' };
const DRAFT_PAGES = ['hero', 'about', 'expertise', 'work', 'projects', 'cards', 'contact', 'media', 'appearance', 'bot'];
const isTextField = (el) => !!el && (el.tagName === 'TEXTAREA' || el.isContentEditable
  || (el.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'color', 'button', 'file'].includes(el.type)));

function useStepKeys({ take, latestContent, route }) {
  const latest = useARef(null);
  latest.current = { take, route };
  useAEffect(() => {
    const own = new WeakSet(); // fields whose text went somewhere else than the draft
    let before = null;
    const onInputStart = () => { before = latestContent(); };
    const onInputEnd = (e) => { if (latestContent() === before) own.add(e.target); else own.delete(e.target); };
    const onKey = (e) => {
      if (e.defaultPrevented || e.altKey || !(IS_MAC ? e.metaKey : e.ctrlKey)) return;
      const key = e.key.toLowerCase();
      const which = key === 'z' ? (e.shiftKey ? 'redo' : 'undo') : key === 'y' && !IS_MAC && !e.shiftKey ? 'redo' : null;
      if (!which || document.querySelector('.modal, .agentmodal')) return;
      const el = e.target;
      const isOwn = isTextField(el) && (own.has(el) || !DRAFT_PAGES.includes(latest.current.route) || !!el.closest('.composer, .agentchat, .agentdock'));
      if (isOwn) return;
      e.preventDefault();
      latest.current.take(which);
    };
    window.addEventListener('input', onInputStart, true); // before React hears of it
    window.addEventListener('input', onInputEnd);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('input', onInputStart, true);
      window.removeEventListener('input', onInputEnd);
      window.removeEventListener('keydown', onKey);
    };
  }, [latestContent]);
}

/* ---------- App ---------- */
function AdminApp() {
  // Firebase Auth state. `authReady` gates the first render until we know
  // whether there's a signed-in session; `user` is set only for the owner.
  const [user, setUser] = useAState(null);
  const [authReady, setAuthReady] = useAState(false);
  const [authError, setAuthError] = useAState(null);
  const [authBusy, setAuthBusy] = useAState(false);
  const [navOpen, setNavOpen] = useAState(false); // mobile sidebar drawer

  // Console-only theme + accent (separate from the portfolio's cosmetics). The
  // portfolio is styled via the Appearance editor; this only restyles the
  // admin shell and its terminal-window favicon.
  const [adminTheme, setAdminTheme] = useAState(() => { try { return localStorage.getItem('amritos.admin.theme') || 'dark'; } catch (e) { return 'dark'; } });
  const [adminAccent, setAdminAccent] = useAState(() => { try { return localStorage.getItem('amritos.admin.accent') || '#c8e856'; } catch (e) { return '#c8e856'; } });
  const consoleHydrated = useARef(false);
  // Apply + persist (localStorage for instant per-device, Firestore for cross-device).
  useAEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = adminTheme === 'light' ? 'light' : 'dark';
    root.style.setProperty('--accent-raw', adminAccent);
    try { localStorage.setItem('amritos.admin.theme', adminTheme); localStorage.setItem('amritos.admin.accent', adminAccent); } catch (e) { }
    if (window.applyFavicon) window.applyFavicon(adminAccent, 'os-window'); // admin keeps the terminal-window mark
    // Only push to the cloud once we've hydrated from it, so the initial local
    // default doesn't clobber a value saved on another device.
    if (consoleHydrated.current) window.ADMIN_STORE.Store.fsSaveConsole(adminTheme, adminAccent);
  }, [adminTheme, adminAccent]);
  // Once signed in, hydrate the console theme from Firestore so it follows the
  // owner across devices. Falls back to the local value if nothing is stored.
  useAEffect(() => {
    if (!user) return;
    let cancelled = false;
    window.ADMIN_STORE.Store.fsLoadConsole().then((c) => {
      if (cancelled) return;
      if (c && (c.theme === 'dark' || c.theme === 'light')) setAdminTheme(c.theme);
      if (c && typeof c.accent === 'string') setAdminAccent(c.accent);
      consoleHydrated.current = true;
    });
    return () => { cancelled = true; };
  }, [user]);

  useAEffect(() => {
    if (!window.fb || !window.fb.auth) { setAuthError('Firebase failed to load.'); setAuthReady(true); return; }
    const unsub = window.fb.auth.onAuthStateChanged((u) => {
      if (u && (u.email || '').toLowerCase() === OWNER_EMAIL) {
        setUser(u); setAuthError(null);
      } else if (u) {
        // Signed in, but not the owner — reject and sign back out.
        setAuthError("That account isn't authorized for this console.");
        window.fb.auth.signOut();
        setUser(null);
      } else {
        setUser(null);
      }
      setAuthReady(true);
    });
    return () => unsub();
  }, []);

  const signInGoogle = async () => {
    setAuthBusy(true); setAuthError(null);
    try { await window.fb.auth.signInWithPopup(window.fb.googleProvider()); }
    catch (e) { setAuthError((e && e.message) || 'sign-in failed'); }
    finally { setAuthBusy(false); }
  };
  const signOut = () => { try { window.fb.auth.signOut(); } catch (e) { } };

  const [route, setRoute] = useAState(() => (location.hash || '').replace('#', '') || 'overview');
  const [preview, setPreview] = useAState(false);
  const [previewMode, setPreviewMode] = useAState('draft');
  const [previewShowBoot, setPreviewShowBoot] = useAState(false);
  const [flash, setFlash] = useAState(null);
  const [draftClashes, setDraftClashes] = useAState(null); // stays until it is closed
  const [revertingVersionId, setRevertingVersionId] = useAState(null);
  const [revertingDraft, setRevertingDraft] = useAState(false);
  const {
    content, setAt, takeStep, nextSteps, latestContent, publish, discardDraft, syncDraftFromPublished, previewDraft,
    hasUnpublishedEdits, showSyncFromLive, draftDiffersFromPublished, draftChanges, publishedSnapshot,
    publishedAt, draftUpdatedAt, saveLLMConfig, agentBusy, setAgentBusy, publishing, draftSyncStatus,
    canPublish, remoteDraftNotice, synced, draftLoadFailed, retryDraftLoad, flushDraftNow, adoptRemoteDraft, revertToPublishedVersion, revertDraftFromArchive,
  } = window.ADMIN_STORE.useContent();
  const pendingReview = window.ADMIN_REVIEW.useReviewItems('pending', !!user);
  const { draftArchive, publishedVersions } = window.ADMIN_STORE.useVersionHistory(synced);
  useAEffect(() => {
    if (!remoteDraftNotice) return;
    if (remoteDraftNotice.lines.length) setDraftClashes((old) => [...new Set([...(old || []), ...remoteDraftNotice.lines])]);
    setFlash('Draft updated on another device');
    const t = setTimeout(() => setFlash(null), 2800);
    return () => clearTimeout(t);
  }, [remoteDraftNotice]);
  // Real-time analytics from Firestore (counters + recent feed + daily buckets).
  const analytics = window.ADMIN_STORE.useAnalytics();
  const resetAnalytics = async () => {
    if (!confirm('Clear ALL analytics? This deletes the counters, per-day buckets and the recent-events feed. Cannot be undone.')) return;
    const ok = await window.ADMIN_STORE.Store.fsClearStats();
    if (ok) { setFlash('Analytics cleared'); setTimeout(() => setFlash(null), 2600); analytics.refreshDaily(); analytics.refreshEvents(); }
  };
  const { AdminIcon, Btn } = window.ADMIN_UI;

  // A page with unsaved edits puts a function here: (then) => true when it asks the owner
  // first and runs `then` later.
  const leaveGuard = useARef(null);
  const routeRef = useARef(route);
  const [firstOpenId, setFirstOpenId] = useAState(null); // the item or project the page opens with
  const leave = (then) => {
    setNavOpen(false);
    if (leaveGuard.current && leaveGuard.current(then)) return false;
    then();
    return true;
  };
  const show = (r, itemId) => {
    routeRef.current = r;
    setFirstOpenId(itemId || null);
    setRoute(r);
    location.hash = r;
    document.querySelector('.canvas')?.scrollTo(0, 0);
  };
  // -> false when the page asks first
  const go = (r, itemId) => {
    if (r !== routeRef.current) return leave(() => show(r, itemId));
    setNavOpen(false);
    document.querySelector('.canvas')?.scrollTo(0, 0);
    return true;
  };
  useAEffect(() => {
    const onHash = () => {
      const next = (location.hash || '').replace('#', '') || 'overview';
      if (next === routeRef.current) return;
      // Back or a typed address: the page is still shown, so its address comes back too.
      if (!go(next)) history.pushState(null, '', '#' + routeRef.current);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Undo or redo, on the page where the change was made, so that the owner sees it.
  const stepFlashTimer = useARef(null);
  const take = (which) => {
    const next = nextSteps[which];
    const place = next && Reflect.get(TITLES, next.place) ? next.place : routeRef.current;
    if (place !== routeRef.current && !go(place, place === 'projects' ? next.change.id : null)) return;
    const { ok, message, step } = takeStep(which);
    const what = ok && [Reflect.get(TITLES, step.place), step.change.name].filter(Boolean).join(', ');
    setFlash(ok ? `${which === 'undo' ? 'Undone' : 'Redone'}${what ? ': ' + what : ''}` : message);
    clearTimeout(stepFlashTimer.current);
    stepFlashTimer.current = setTimeout(() => setFlash(null), 2600);
  };
  useStepKeys({ take, latestContent, route });

  const openPreview = (mode = 'draft') => {
    setPreviewMode(mode);
    if (mode === 'draft') previewDraft(); else window.ADMIN_STORE.Store.clearPreview();
    setPreview(true);
  };
  const changePreviewMode = (mode) => { setPreviewMode(mode); if (mode === 'draft') previewDraft(); else window.ADMIN_STORE.Store.clearPreview(); };

  const [publishProblem, setPublishProblem] = useAState(null); // of publish, discard, sync, revert and restore
  const [isLoadingDraft, setIsLoadingDraft] = useAState(false);
  const shownSyncStatus = draftLoadFailed && draftSyncStatus === 'pending' ? 'error' : draftSyncStatus; // nothing is being saved
  const loadDraftAgain = async () => {
    setIsLoadingDraft(true);
    try { await retryDraftLoad(); } finally { setIsLoadingDraft(false); }
  };
  // A review decision or an agent turn is changing the draft on the server.
  const isDraftHeld = () => {
    if (!agentBusy) return false;
    setFlash('The draft is being changed right now. Try again in a moment.');
    setTimeout(() => setFlash(null), 2800);
    return true;
  };
  const doPublish = async () => {
    if (!canPublish) return;
    const { ok, message } = await publish();
    setPublishProblem(message || null);
    if (!ok) return;
    setFlash('Published to site ✓');
    setTimeout(() => setFlash(null), 2600);
  };
  const doSyncFromPublished = async () => {
    if (!showSyncFromLive || isDraftHeld()) return;
    if (!confirm('Replace your entire draft with the live published snapshot? All unpublished edits will be lost. Undo brings them back, but only until you close or reload this page.')) return;
    const { ok, message } = await syncDraftFromPublished();
    setPublishProblem(message || null);
    if (!ok) return;
    window.ADMIN_STORE.Store.clearPreview();
    setFlash('Draft synced from live site ✓'); setTimeout(() => setFlash(null), 2800);
  };
  const doDiscard = async () => {
    if (!hasUnpublishedEdits || !publishedSnapshot || isDraftHeld()) return;
    if (!confirm('Discard all unpublished changes and revert the draft to the last published snapshot?')) return;
    const { ok, message } = await discardDraft();
    setPublishProblem(message || null);
    if (ok) {
      window.ADMIN_STORE.Store.clearPreview();
      if (preview) setPreviewMode('published');
      setFlash('Draft changes discarded ✓');
      setTimeout(() => setFlash(null), 2600);
    }
  };
  const doRevertVersion = async (versionId) => {
    if (!versionId || revertingVersionId || isDraftHeld()) return;
    setRevertingVersionId(versionId);
    try {
      const { ok, message } = await revertToPublishedVersion(versionId);
      setPublishProblem(message || null);
      if (!ok) return;
      setFlash('Live site reverted ✓');
      setTimeout(() => setFlash(null), 2600);
    } finally {
      setRevertingVersionId(null);
    }
  };
  const doRevertDraft = async () => {
    if (revertingDraft || isDraftHeld()) return;
    setRevertingDraft(true);
    try {
      const { ok, message } = await revertDraftFromArchive();
      setPublishProblem(message || null);
      if (!ok) return;
      window.ADMIN_STORE.Store.clearPreview();
      setFlash('Draft restored from archive ✓');
      setTimeout(() => setFlash(null), 2600);
    } finally {
      setRevertingDraft(false);
    }
  };

  if (!authReady) return <div className="login"><div className="login__crt"><div className="login__body" style={{ textAlign: 'center', color: 'var(--fg-mute)' }}>Checking session…</div></div></div>;
  if (!user) return <Login onGoogle={signInGoogle} error={authError} busy={authBusy} />;

  const E = window.ADMIN_EDITORS, WP = window.ADMIN_EDITORS_WP, BOT = window.ADMIN_BOT;
  const renderRoute = () => {
    switch (route) {
      case 'overview': return <Overview content={content} analytics={analytics} draftChanges={draftChanges} hasUnpublishedEdits={hasUnpublishedEdits} showSyncFromLive={showSyncFromLive} onPublish={doPublish} onPreview={() => openPreview('draft')} onDiscard={doDiscard} onSyncFromPublished={doSyncFromPublished} onResetAnalytics={resetAnalytics} go={go} canPublish={canPublish && !agentBusy} publishing={publishing} />;
      case 'analytics': return <AnalyticsPage analytics={analytics} onReset={resetAnalytics} />;
      case 'hero': return <E.HeroEditor content={content} setAt={setAt} />;
      case 'about': return <E.AboutEditor content={content} setAt={setAt} />;
      case 'expertise': return <E.ExpertiseEditor content={content} setAt={setAt} />;
      case 'work': return <WP.WorkEditor content={content} setAt={setAt} />;
      case 'projects': return <WP.ProjectsEditor firstOpenId={firstOpenId} content={content} setAt={setAt} />;
      case 'cards': return <E.CardsEditor content={content} setAt={setAt} />;
      case 'contact': return <E.ContactEditor content={content} setAt={setAt} />;
      case 'media': return <E.MediaEditor content={content} setAt={setAt} analytics={analytics} />;
      case 'appearance': return <E.AppearanceEditor content={content} setAt={setAt} />;
      case 'review': return <window.ADMIN_REVIEW.ReviewPage firstOpenId={firstOpenId} content={content} publishedSnapshot={publishedSnapshot} publishedAt={publishedAt} synced={synced} pending={pendingReview} flushDraftNow={flushDraftNow} setAgentBusy={setAgentBusy} adoptRemoteDraft={adoptRemoteDraft} />;
      case 'bot': return <BOT.BotAdmin content={content} setAt={setAt} saveLLMConfig={saveLLMConfig} synced={synced} />;
      case 'workflows': return <window.ADMIN_WORKFLOWS.WorkflowsPage content={content} go={go} leaveGuard={leaveGuard} />;
      case 'agent': return <window.ADMIN_AGENT.AgentPage route={route} go={go} openPreview={openPreview} setAgentBusy={setAgentBusy} publish={publish} canPublish={canPublish} publishing={publishing} />;
      case 'sync': return (
        <SyncPage
          draftChanges={draftChanges}
          go={go}
          publishedAt={publishedAt}
          showSyncFromLive={showSyncFromLive}
          draftArchive={draftArchive}
          publishedVersions={publishedVersions}
          onPublish={doPublish}
          onSyncFromPublished={doSyncFromPublished}
          onPreview={() => openPreview('draft')}
          onRevertVersion={doRevertVersion}
          onRevertDraft={doRevertDraft}
          canPublish={canPublish && !agentBusy}
          publishing={publishing}
          revertingVersionId={revertingVersionId}
          revertingDraft={revertingDraft}
        />
      );
      default: return <Overview content={content} analytics={analytics} draftChanges={draftChanges} hasUnpublishedEdits={hasUnpublishedEdits} showSyncFromLive={showSyncFromLive} onPublish={doPublish} onPreview={() => openPreview('draft')} onDiscard={doDiscard} onSyncFromPublished={doSyncFromPublished} onResetAnalytics={resetAnalytics} go={go} canPublish={canPublish && !agentBusy} publishing={publishing} />;
    }
  };

  return (
    <div className="shell">
      <div className="nav-scrim" data-open={navOpen} onClick={() => setNavOpen(false)} />
      <Sidebar user={user} route={route} go={go} content={content} reviewCount={(pendingReview.items || []).length} draftSyncStatus={shownSyncStatus} onLogout={() => leave(signOut)} open={navOpen} onClose={() => setNavOpen(false)}
        adminTheme={adminTheme} setAdminTheme={setAdminTheme} adminAccent={adminAccent} setAdminAccent={setAdminAccent} />
      <div className="main">
        <div className="topbar">
          <button className="hamburger" onClick={() => setNavOpen(true)} aria-label="Open menu"><AdminIcon name="menu" size={18} /></button>
          <span className="topbar__crumb">amrit.os / <b>{Reflect.get(TITLES, route) || route}</b></span>
          <span className="topbar__spacer" />
          <span className="topbar__steps">
            {['undo', 'redo'].map((which) => (
              <button key={which} type="button" className="iconbtn" disabled={!user || !nextSteps[which]} onClick={() => take(which)}
                title={`${which === 'undo' ? 'Undo' : 'Redo'} (${STEP_KEYS[which]})`} aria-label={which === 'undo' ? 'Undo' : 'Redo'}><AdminIcon name={which} size={15} /></button>
            ))}
          </span>
          {window.ADMIN_INBOX && <window.ADMIN_INBOX.InboxRunnerIndicator go={go} placement="topbar" />}
          <DraftSavingIndicator status={shownSyncStatus} placement="topbar" />
          {flash
            ? <span className="dirty saved" role="status"><span className="dot" /><span className="dirty__text">{flash}</span></span>
            : <span className={'dirty topbar__hide-sm' + ((hasUnpublishedEdits || draftDiffersFromPublished) ? '' : ' saved')}><span className="dot" />{hasUnpublishedEdits ? 'Draft · unpublished changes' : (draftDiffersFromPublished ? 'Draft · older than the live site' : 'All changes published')}</span>}
          <span className="topbar__hide-sm"><Btn icon="eye" onClick={() => openPreview('draft')}>Preview</Btn></span>
          {hasUnpublishedEdits && publishedSnapshot && (
            <span className="topbar__hide-sm"><Btn kind="ghost" icon="reset" onClick={doDiscard} title="Discard unpublished edits">Discard</Btn></span>
          )}
          <Btn kind="primary" icon="publish" onClick={doPublish} disabled={!canPublish || agentBusy} title={agentBusy ? 'The draft is being changed right now' : undefined}>{publishing ? 'Publishing…' : 'Publish'}</Btn>
        </div>
        <div className="canvas">
          {draftLoadFailed && (
            <div className="callout callout--actions" role="alert">
              <AdminIcon name="info" size={16} />
              <div className="callout__body"><b>Your draft could not be loaded.</b> You may be looking at an old copy. Changes you make are not saved until it loads, so do not close this page. Check your connection, then try again.</div>
              <div className="callout__actions"><Btn kind="primary" onClick={loadDraftAgain} disabled={isLoadingDraft}>{isLoadingDraft ? 'Loading…' : 'Try again'}</Btn></div>
            </div>
          )}
          {(draftClashes || publishProblem) && (
            <div className="callout callout--actions" role="alert">
              <AdminIcon name="info" size={16} />
              <div className="callout__body">
                {publishProblem && <p>{publishProblem}</p>}
                {(draftClashes || []).map((line) => <p key={line}>{line}</p>)}
              </div>
              <button type="button" className="iconbtn" aria-label="Close message" onClick={() => { setDraftClashes(null); setPublishProblem(null); }}><AdminIcon name="x" size={13} /></button>
            </div>
          )}
          {renderRoute()}
        </div>
      </div>
      <PreviewDrawer open={preview} mode={previewMode} onClose={() => { setPreview(false); window.ADMIN_STORE.Store.clearPreview(); }} onMode={changePreviewMode}
        content={content} publishedContent={publishedSnapshot || window.ADMIN_STORE.Store.loadPublished()} showSyncFromLive={showSyncFromLive} onSyncFromPublished={doSyncFromPublished}
        canDiscard={hasUnpublishedEdits && !!publishedSnapshot} onDiscard={doDiscard}
        showBoot={previewShowBoot} onShowBoot={setPreviewShowBoot} />
      <window.ADMIN_AGENT.AgentDock route={route} go={go} openPreview={openPreview} setAgentBusy={setAgentBusy} publish={publish} canPublish={canPublish} publishing={publishing} />
    </div>
  );
}

/* ---------- Error boundary ----------
   Without this, any uncaught render error unmounts the whole admin tree and
   the page goes blank — easy to misread as "everything went away". This catches
   the error, surfaces the message + stack, and lets you recover without a
   reload-and-lose-your-draft cycle. */
class AdminErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { err: null, info: null }; }
  static getDerivedStateFromError(err) { return { err }; }
  componentDidCatch(err, info) {
    this.setState({ info });
    // eslint-disable-next-line no-console
    console.error('[admin] render error', err, info);
  }
  render() {
    if (!this.state.err) return this.props.children;
    const msg = (this.state.err && this.state.err.message) || String(this.state.err);
    const stack = (this.state.err && this.state.err.stack) || '';
    const componentStack = (this.state.info && this.state.info.componentStack) || '';
    const reset = () => this.setState({ err: null, info: null });
    const wipe = () => { try { localStorage.removeItem('amritos.draft'); } catch (e) { } window.location.reload(); };
    return (
      <div style={{ padding: 32, fontFamily: 'JetBrains Mono, monospace', color: '#f6f4ef', background: '#0c0d0a', minHeight: '100vh' }}>
        <h2 style={{ color: '#ff7a59', marginBottom: 8 }}>admin crashed</h2>
        <p style={{ opacity: .8, marginBottom: 16 }}>An error was thrown during render. The draft is still safe in localStorage; you can keep working after dismissing.</p>
        <pre style={{ whiteSpace: 'pre-wrap', background: '#1a1b15', padding: 16, borderRadius: 8, fontSize: 12, lineHeight: 1.5, maxHeight: 280, overflow: 'auto' }}>{msg}{stack ? '\n\n' + stack : ''}{componentStack ? '\n--- component stack ---' + componentStack : ''}</pre>
        <div style={{ marginTop: 16, display: 'flex', gap: 8 }}>
          <button onClick={reset} style={{ padding: '8px 14px', background: '#c8e856', color: '#0c0d0a', border: 0, borderRadius: 6, cursor: 'pointer', fontWeight: 600 }}>Dismiss & continue</button>
          <button onClick={wipe} style={{ padding: '8px 14px', background: 'transparent', color: '#f6f4ef', border: '1px solid #444', borderRadius: 6, cursor: 'pointer' }}>Wipe draft & reload</button>
        </div>
      </div>
    );
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <AdminErrorBoundary><AdminApp /></AdminErrorBoundary>
);
