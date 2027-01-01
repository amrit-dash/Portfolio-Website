/* global React */
/* =====================================================
   amrit.os ADMIN — content editors (part 2)
   Work history (tabs / sub-roles / multi-tag) · Projects (dual images)
   ===================================================== */
const { useState: useStateWP } = React;

function slug(s) { return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || ('id-' + Math.random().toString(36).slice(2, 6)); }
function formatExpDates(e) {
  return (window.SHARED_SCHEMA && window.SHARED_SCHEMA.formatExperienceDateRange(e)) || e.date || '';
}

/* ============ WORK ============ */
const NEW_ROLE = 'New role';

/* Dates of one sub-role. They are stored as one string, so what is being typed
   is kept here; a change from elsewhere (undo, agent) replaces it. */
function SubRoleDates({ date, askPresent, onDate, onPresent }) {
  const { Field, Input, ToggleRow } = window.ADMIN_UI;
  const { parseSubRoleDate, formatSubRoleDate } = window.SHARED_SCHEMA;
  const [typed, setTyped] = useStateWP(() => ({ date, ...parseSubRoleDate(date) }));
  const range = typed.date === date ? typed : { date, ...parseSubRoleDate(date) };
  const type = (part) => {
    const next = { ...range, ...part };
    next.date = formatSubRoleDate(next);
    setTyped(next);
    onDate(next.date);
  };
  return (
    <>
      {(askPresent || range.current) && (
        <div className="togrow-wrap--current-role">
          <ToggleRow title="I'm in this sub-role now" sub="moves it to the first tab with a green dot, no end date needed" value={range.current} onChange={onPresent} />
        </div>
      )}
      <div className="row">
        <Field label="Started on" hint="Month and year"><Input value={range.startedOn} onChange={(v) => type({ startedOn: v })} placeholder="Month and year" /></Field>
        <Field label="Ended on" hint="Month and year">
          {range.current
            ? <Input value="Present" disabled readOnly />
            : <Input value={range.endedOn} onChange={(v) => type({ endedOn: v })} placeholder="Month and year" />}
        </Field>
      </div>
    </>
  );
}

/* Which picture stands for the whole company when every sub-role has its own logo. */
function HeaderPicture({ e, roles, onPick }) {
  const { headerLogoChoice } = window.SHARED_SCHEMA;
  const { Field, AdminIcon } = window.ADMIN_UI;
  const choice = headerLogoChoice(e);
  const withLogo = roles.filter((r) => r.id && r.logo);
  const options = [
    ...withLogo.map((r) => ({ id: r.id, name: r.name || 'Unnamed', logo: r.logo })),
    { id: 'own', name: 'My own', logo: e.logo },
  ];
  return (
    <Field label="Header picture" hint="the logo on the timeline">
      <div className="headpic" role="group" aria-label="Header picture">
        {options.map((o) => (
          <button key={o.id} type="button" className="headpic__pick" aria-pressed={o.id === choice} onClick={() => onPick(o.id)}>
            <span className="headpic__view">
              {o.logo ? <img src={o.logo} alt="" /> : <AdminIcon name={o.id === 'own' ? 'plus' : 'work'} size={16} />}
            </span>
            <span className="headpic__name">{o.name}</span>
          </button>
        ))}
      </div>
    </Field>
  );
}

function WorkItemBody({ e, onChange }) {
  const { Field, Input, TextArea, Btn, BulletEditor, TagInput, ToggleRow, AdminIcon, HoldReorderPills } = window.ADMIN_UI;
  const { ImageSlot } = window.ADMIN_CROP;
  const { TARGETS } = window.ADMIN_EDITORS;
  const { orderSubRoles, presentSubRole, setPresentSubRole, parseSubRoleDate, experienceView, headerLogoChoice } = window.SHARED_SCHEMA;
  const [roleKey, setRoleKey] = useStateWP(null);
  const hasRoles = Array.isArray(e.roles) && e.roles.length > 0;
  const set = (key, val) => onChange({ ...e, [key]: val });

  // The present sub-role is always first, so the open one is remembered by ID, not by place.
  const roles = orderSubRoles(e);
  const keyOf = (r, i) => r.id || i;
  const roleTab = Math.max(0, roles.findIndex((r, i) => keyOf(r, i) === roleKey));
  const role = roles[roleTab];
  const present = presentSubRole(e);
  const follows = hasRoles && !!e.titleFromRole;
  const newTitle = !follows && present && present.name && present.name !== NEW_ROLE && present.name !== e.role ? present.name : '';
  const openEnded = present ? roles.filter((r) => r !== present && r.name !== NEW_ROLE && !parseSubRoleDate(r.date).endedOn) : [];
  const saveRoles = (next) => onChange({ ...e, roles: orderSubRoles({ ...e, roles: next }) });

  const setRole = (key, val) => saveRoles(roles.map((r, j) => j === roleTab ? { ...r, [key]: val } : r));
  const addRole = () => {
    let n = roles.length + 1;
    while (roles.some((r) => r.id === 'role-' + n)) n += 1;
    saveRoles([...roles, { id: 'role-' + n, name: NEW_ROLE, date: '', bullets: [] }]);
    setRoleKey('role-' + n);
  };
  const delRole = (i) => {
    const next = roles.filter((_, j) => j !== i);
    if (i === roleTab) { const at = Math.min(i, next.length - 1); setRoleKey(next[at] ? keyOf(next[at], at) : null); }
    saveRoles(next);
  };

  // Someone may switch sub-role or type while a logo is still on its way, so it is stored by ID.
  const latest = React.useRef(e);
  latest.current = e;
  // `r` is a sub-role, or null for the company itself; `field` is 'logo' or 'logoFull'.
  const saveLogo = (r, field, url) => {
    const now = latest.current;
    onChange(r ? { ...now, roles: (now.roles || []).map((x) => (x.id === r.id ? { ...x, [field]: url } : x)) } : { ...now, [field]: url });
  };
  const fullLogoSlot = (r) => (
    <ImageSlot key={r ? 'logo-full-' + (r.id || roleTab) : 'logo-full'} card="logo" label="Full logo" canRemove hint="With the name, at the top right. Shown while full logos are on under Appearance."
      findName={r ? (r.name && r.name !== NEW_ROLE ? r.name : '') : (e.company || '')}
      target={TARGETS.logo} storageKey={`work/${e.id || 'company'}${r ? '-' + (r.id || roleTab) : ''}-logo-full`} value={(r ? r.logoFull : e.logoFull) || ''}
      onChange={(url) => saveLogo(r, 'logoFull', url)} />
  );
  const logoSlot = (r) => (
    <ImageSlot key={r ? 'logo-' + (r.id || roleTab) : 'logo'} card="logo" label={!r && hasRoles && e.logoPerRole ? 'My own header picture' : 'Short logo'} canRemove
      hint={r ? 'The symbol alone, shown in the list while this sub-role is open.' : 'The symbol alone, shown in the list of companies.'}
      findName={r ? (r.name && r.name !== NEW_ROLE ? r.name : '') : (e.company || '')}
      target={TARGETS.logo} storageKey={`work/${e.id || 'company'}${r ? '-' + (r.id || roleTab) : ''}-logo`} value={(r ? r.logo : e.logo) || ''}
      onChange={(url) => saveLogo(r, 'logo', url)} />
  );

  return (
    <>
      <div className="row">
        <Field label="Company"><Input value={e.company} onChange={(v) => set('company', v)} /></Field>
        <Field label="Short label" hint="sidebar tab"><Input value={e.short} onChange={(v) => set('short', v)} /></Field>
      </div>
      <div className="row">
        <Field label="Role / title" hint={hasRoles ? (follows ? 'follows the sub-role' : 'stays the same') : undefined}>
          <div className="inp-action">
            {follows
              ? <Input value={experienceView(e).title} readOnly title="The title is the name of the sub-role a visitor opens" />
              : <Input value={e.role} onChange={(v) => set('role', v)} />}
            {hasRoles && <button type="button" className="iconbtn" data-on={follows} aria-pressed={follows} aria-label="Title follows the sub-role"
              title={follows ? 'The title follows the sub-role. Click to keep one title.' : 'One title for all sub-roles. Click to follow the sub-role.'}
              onClick={() => set('titleFromRole', !follows)}><AdminIcon name="sync" size={13} /></button>}
          </div>
        </Field>
        <Field label="Subtitle" hint="not shown on the site"><Input value={e.sub} onChange={(v) => set('sub', v)} /></Field>
      </div>
      <div className="row">
        <Field label="Started on" hint="Month and year"><Input value={e.startedOn || ''} onChange={(v) => set('startedOn', v)} placeholder="Month and year" /></Field>
        <Field label="Ended on" hint="Month and year">
          {e.current
            ? <Input value="Present" disabled readOnly />
            : <Input value={e.endedOn || ''} onChange={(v) => set('endedOn', v)} placeholder="Month and year" />}
        </Field>
      </div>
      <div className="togrow-wrap--current-role">
        <ToggleRow title="Currently working in this role" value={!!e.current} onChange={(v) => {
          onChange(v ? { ...e, current: true, endedOn: '' } : { ...setPresentSubRole(e, -1), current: false });
        }} />
      </div>
      <Field label="Description" hint="✨ to refine"><window.ADMIN_REFINER.RefineField label="Work experience description" context="The role description paragraph shown when a work history entry is selected — scope, impact, and what was built at this company." rows={2} value={e.desc} onChange={(v) => set('desc', v)} /></Field>

      {!(hasRoles && e.logoPerRole) && <>{logoSlot(null)}{fullLogoSlot(null)}</>}

      <div className="divider" />
      <ToggleRow title="Split into sub-roles" sub="for a progression of titles within one company (e.g. Intern → Consultant → Lead)"
        value={hasRoles}
        onChange={(on) => {
          if (on) onChange({ ...e, roles: [{ id: slug('role 1'), name: 'Role 1', date: formatExpDates(e), bullets: e.bullets || [] }] });
          else { const { roles, titleFromRole, logoPerRole, headerLogo, ...rest } = e; onChange({ ...rest, stack: e.stack && e.stack.length ? e.stack : (e.roles && e.roles[0] && e.roles[0].stack) || [], bullets: (e.roles && e.roles[0] && e.roles[0].bullets) || e.bullets || [] }); }
        }} />

      {hasRoles ? (
        <div style={{ marginTop: 12 }}>
          <div className="togrow-wrap--current-role">
            <ToggleRow title="Logo changes with the sub-role" sub="for clients or separate projects: one logo each, and the path above the title says client instead of designation" value={!!e.logoPerRole} onChange={(v) => set('logoPerRole', v)} />
          </div>
          {e.logoPerRole && <HeaderPicture e={e} roles={roles} onPick={(id) => set('headerLogo', id)} />}
          {e.logoPerRole && headerLogoChoice(e) === 'own' && logoSlot(null)}
          <HoldReorderPills
            items={roles}
            getKey={keyOf}
            activeIndex={roleTab}
            onSelect={(i) => setRoleKey(keyOf(roles[i], i))}
            onReorder={(next) => { setRoleKey(keyOf(role, roleTab)); saveRoles(next); }}
            renderPill={(r, i) => (
              <>
                {r === present && <span className="current-dot" role="img" aria-label="Present sub-role" />}
                {r.name || 'role ' + (i + 1)}
                <button type="button" onMouseDown={(ev) => ev.stopPropagation()} onClick={(ev) => { ev.stopPropagation(); delRole(i); }} title="Delete sub-role">×</button>
              </>
            )}
            addNode={<span className="subtab" onClick={addRole} style={{ borderStyle: 'dashed' }}><AdminIcon name="plus" size={12} />sub-role</span>}
          />
          {e.current && !present && <p className="helptext subrole-note">Which sub-role are you in now? Open its tab and switch on “I'm in this sub-role now”.</p>}
          {openEnded.length > 0 && <p className="helptext subrole-note">No end date yet: {openEnded.map((r) => r.name || 'unnamed sub-role').join(', ')}.</p>}
          {role && (
            <div className="item" style={{ background: 'var(--bg-card)' }}>
              <div className="item__bd" style={{ borderTop: 0, paddingTop: 14 }}>
                <Field label="Sub-role name"><Input value={role.name} onChange={(v) => setRole('name', v)} /></Field>
                <SubRoleDates key={keyOf(role, roleTab)} date={role.date || ''} askPresent={!!e.current}
                  onDate={(v) => setRole('date', v)}
                  onPresent={(on) => { setRoleKey(keyOf(role, roleTab)); onChange(setPresentSubRole({ ...e, roles }, on ? roleTab : -1)); }} />
                {role === present && newTitle && (
                  <div className="subrole-title">
                    <span>Your main title still says <b>{e.role || 'nothing'}</b>. Change it to <b>{newTitle}</b>?</span>
                    <button type="button" className="btn btn--sm btn--primary" onClick={() => set('role', newTitle)}><AdminIcon name="sync" size={12} />Update title</button>
                  </div>
                )}
                <Field label="Bullets" hint="drag to reorder"><BulletEditor reorderable items={role.bullets || []} onChange={(v) => setRole('bullets', v)} /></Field>
                <Field label="Tech stack" hint={(role.stack || []).length ? 'only for this sub-role' : 'empty: shows the shared one below'}>
                  <TagInput reorderable value={role.stack || []} onChange={(v) => setRole('stack', v)} placeholder="Add tech + Enter" />
                  {!(role.stack || []).length && (e.stack || []).length > 0 && <Btn sm kind="ghost" icon="plus" className="subrole-stack" onClick={() => setRole('stack', [...e.stack])}>Start from the shared one</Btn>}
                </Field>
                {e.logoPerRole && <>{logoSlot(role)}{fullLogoSlot(role)}</>}
              </div>
            </div>
          )}
        </div>
      ) : (
        <Field label="Bullets" hint="drag to reorder"><BulletEditor reorderable items={e.bullets || []} onChange={(v) => set('bullets', v)} /></Field>
      )}

      <div className="divider" />
      <Field label={hasRoles ? 'Shared tech stack' : 'Tech stack'} hint={hasRoles ? 'for sub-roles without their own' : 'drag pills to reorder · multiple tags'}><TagInput reorderable value={e.stack || []} onChange={(v) => set('stack', v)} placeholder="Add tech + Enter" /></Field>
    </>
  );
}

function WorkEditor({ content, setAt }) {
  const { PageHead, Panel, AdminIcon, Reorderable, ListItem } = window.ADMIN_UI;
  const list = content.experience;
  const [open, setOpen] = useStateWP(null);
  const update = (i, next) => {
    const mapped = list.map((e, j) => j === i ? next : e);
    setAt('experience', next.current ? mapped.map((e, j) => j === i || !e.current ? e : { ...window.SHARED_SCHEMA.setPresentSubRole(e, -1), current: false }) : mapped);
  };
  const add = () => { const next = [...list, { id: slug('role ' + (list.length + 1)), company: 'New company', role: 'Role', sub: '', startedOn: '', endedOn: '', short: 'New', current: false, desc: '', bullets: [], stack: [] }]; setAt('experience', next); setOpen(next.length - 1); };

  const logoOf = (e) => window.SHARED_SCHEMA.headerLogo(e);
  return (
    <div className="canvas--narrow">
      <PageHead eyebrow="/WORK.HISTORY" title="Work history">Each company is a block of the timeline. Expand one to edit titles, dates, bullets, multi-tag tech stacks and optional sub-roles. Drag to reorder.</PageHead>
      <Panel className="panel--work" title="Experience entries" sub={`${list.length} companies`} actions={<div className="panel__actions">
        <button className="btn btn--sm btn--tall btn--primary" type="button" title="Add company" onClick={add}><AdminIcon name="plus" size={13} /><span className="btn__label">Add company</span></button>
      </div>}>
        <Reorderable items={list} getKey={(e, i) => e.id || i} onReorder={(next) => setAt('experience', next)}
          renderItem={(e, i, { gripProps }) => (
            <ListItem layout="card" gripProps={gripProps} thumb={logoOf(e) || undefined} icon={logoOf(e) ? undefined : <AdminIcon name="work" size={15} />}
              title={<span className="item__title-inline">{e.company}{e.current && <span className="item__current-role"><span className="current-dot" aria-hidden="true" /><span className="current-role-label">Current role</span></span>}</span>}
              sub={`${window.SHARED_SCHEMA.experienceView(e).title} · ${formatExpDates(e)}${e.roles ? ' · ' + e.roles.length + ' sub-roles' : ''}`}
              open={open === i} onToggle={() => setOpen(open === i ? null : i)}
              onDelete={() => { setAt('experience', list.filter((_, j) => j !== i)); setOpen(null); }}>
              <WorkItemBody e={e} onChange={(next) => update(i, next)} />
            </ListItem>
          )} />
      </Panel>
    </div>
  );
}

/* ============ PROJECTS ============ */
const LAYOUTS = [
  { id: 'side', label: 'Side by side', text: 'Image left, text right' },
  { id: 'stacked', label: 'Image on top', text: 'Best for wide screenshots' },
  { id: 'auto', label: 'Automatic', text: 'Follows the image shape' },
];
// `marks` and `badLinks` are for the Review page: fields to check, and link rows that are not valid.
function ProjectBody({ p, expertise, onChange, marks = [], badLinks = [] }) {
  const { Field, Input, TagInput, AdminIcon } = window.ADMIN_UI;
  const { ImageSlot } = window.ADMIN_CROP;
  const { TARGETS } = window.ADMIN_EDITORS;
  const set = (key, val) => onChange({ ...p, [key]: val });
  // What counts now. A project from before the field has a pick of its own (data.jsx).
  const layout = p.layout || window.PROJECT_LAYOUT_PICKS[p.id] || 'auto';
  const skills = p.skills || [];
  const toggleSkill = (icon) => set('skills', skills.includes(icon) ? skills.filter((s) => s !== icon) : [...skills, icon]);
  const mark = (key, hint) => (marks.includes(key) ? { className: 'field--check', hint: 'check this' } : { hint });
  const setLink = (i, key, val) => set('links', p.links.map((l, j) => j === i ? { ...l, [key]: val } : l));

  return (
    <>
      <div className="projimgs">
        <ImageSlot card="folder" label="Thumbnail" value={p.image} target={TARGETS.projThumb} storageKey={'projects/' + (p.id || 'p') + '-thumb'}
          hint="The folder on your desktop" onChange={(url) => set('image', url)} />
        <ImageSlot card="gallery" label="Gallery image" value={p.gallery} target={TARGETS.projGallery} shape="original" storageKey={'projects/' + (p.id || 'p') + '-gallery'}
          hint="The large image when a project opens" onChange={(url) => set('gallery', url)} />
      </div>
      <Field label="Project window" {...mark('layout')}>
        <div className="layoutpick" role="group" aria-label="Project window layout">
          {LAYOUTS.map(({ id, label, text }) => (
            <button key={id} type="button" data-on={layout === id} aria-pressed={layout === id} onClick={() => set('layout', id)}>
              <span className="layoutpick__art" data-layout={id} aria-hidden="true"><i /><i /></span>
              <span><b>{label}</b><small>{text}</small></span>
            </button>
          ))}
        </div>
      </Field>
      <div className="row">
        <Field label="Title" {...mark('title')}><Input aria-label="Title" value={p.title} onChange={(v) => set('title', v)} /></Field>
        <Field label="Category" {...mark('cat')}><Input aria-label="Category" value={p.cat} onChange={(v) => set('cat', v)} /></Field>
        <Field label="Type" {...mark('type', '.ext badge')}><Input aria-label="Type" value={p.type} onChange={(v) => set('type', v)} /></Field>
      </div>
      <Field label="Description" {...mark('desc', '✨ to refine')}><window.ADMIN_REFINER.RefineField label="Project description" context="The project description shown in the portfolio project folder modal — what it is, what was built, and the outcome." rows={3} value={p.desc} onChange={(v) => set('desc', v)} /></Field>
      <Field label="Result" {...mark('result', 'one line with a number, shown above the description')}><Input aria-label="Result" value={p.result || ''} placeholder="e.g. 150+ active users" onChange={(v) => set('result', v)} /></Field>
      <Field label="Tags" {...mark('tags', 'drag pills to reorder')}><TagInput reorderable value={p.tags || []} onChange={(v) => set('tags', v)} placeholder="Add tag + Enter" /></Field>
      <Field label="Filter skills" {...mark('skills', 'which expertise modules surface this project')}>
        <div className="tags" style={{ minHeight: 0, gap: 6 }}>
          {expertise.map((e) => (
            <button type="button" key={e.icon} className="subtab" data-on={skills.includes(e.icon)} aria-pressed={skills.includes(e.icon)} onClick={() => toggleSkill(e.icon)}>
              {skills.includes(e.icon) && <AdminIcon name="check" size={11} />}{e.title}
            </button>
          ))}
        </div>
      </Field>
      <Field label="Links" {...mark('links')}>
        {(p.links || []).map((l, i) => (
          <div className="row" key={i} style={{ marginBottom: 8 }}>
            <Input value={l.label} aria-label={`Link ${i + 1} label`} aria-invalid={badLinks.includes(i) || undefined} placeholder="Label (e.g. Live Site)" onChange={(v) => setLink(i, 'label', v)} />
            <Input value={l.href} aria-label={`Link ${i + 1} address`} aria-invalid={badLinks.includes(i) || undefined} placeholder="https://" onChange={(v) => setLink(i, 'href', v)} />
            <div style={{ flex: '0 0 auto', display: 'flex', alignItems: 'center' }}>
              <button type="button" className="iconbtn iconbtn--danger" aria-label={`Remove link ${i + 1}`} onClick={() => set('links', p.links.filter((_, j) => j !== i))}><AdminIcon name="trash" size={14} /></button>
            </div>
          </div>
        ))}
        {React.createElement(window.ADMIN_UI.Btn, { sm: true, icon: 'plus', kind: 'ghost', onClick: () => set('links', [...(p.links || []), { label: '', href: '' }]) }, 'Add link')}
      </Field>
    </>
  );
}

// `firstOpenId`: the project to open when the page opens.
function ProjectsEditor({ firstOpenId, content, setAt }) {
  const { PageHead, Panel, AdminIcon, Reorderable, ListItem } = window.ADMIN_UI;
  const list = content.projects;
  const [open, setOpen] = useStateWP(() => {
    const at = firstOpenId ? list.findIndex((p) => p.id === firstOpenId) : -1;
    return at < 0 ? null : at;
  });
  React.useEffect(() => {
    const body = open !== null && document.querySelector('.panel--projects .item__bd');
    if (!body) return;
    body.tabIndex = -1;
    body.focus({ preventScroll: true });
    body.parentElement.scrollIntoView({ block: 'start' });
  }, []);
  const update = (i, next) => setAt('projects', list.map((p, j) => j === i ? next : p));
  // Hidden projects stay in the list and in Review's duplicate check; the portfolio leaves them out.
  const toggleHidden = (i) => { const { hidden, ...shown } = list[i]; update(i, hidden ? shown : { ...shown, hidden: true }); };
  const MAX_FEATURED = 6; // one row on a wide screen
  const featuredCount = list.filter((p) => p.featured).length;
  const toggleFeatured = (i) => { const { featured, ...rest } = list[i]; update(i, featured ? rest : { ...rest, featured: true }); };
  const hiddenCount = list.filter((p) => p.hidden).length;
  const add = () => { const next = [...list, { id: slug('project ' + (list.length + 1)), title: 'New project', cat: '', type: '.app', image: '', gallery: '', desc: '', tags: [], skills: [], links: [] }]; setAt('projects', next); setOpen(next.length - 1); };

  return (
    <div className="canvas--narrow">
      <PageHead eyebrow="/PROJECTS.DIR" title="Projects">Each project is a folder on the desktop. Open one to change its images, text, tags and links. The star puts up to 6 on the top row. The eye hides a project from your portfolio without deleting it. Drag to reorder.</PageHead>
      <Panel className="panel--projects" title="Project folders" sub={`${list.length} items${featuredCount ? ` · ${featuredCount} featured` : ''}${hiddenCount ? ` · ${hiddenCount} hidden` : ''}`} actions={<div className="panel__actions">
        <button className="btn btn--sm btn--tall btn--primary" type="button" title="Add project" onClick={add}><AdminIcon name="plus" size={13} /><span className="btn__label">Add project</span></button>
      </div>}>
        <Reorderable items={list} getKey={(p, i) => p.id || i} onReorder={(next) => setAt('projects', next)}
          renderItem={(p, i, { gripProps }) => (
            <ListItem layout="card" gripProps={gripProps}
              thumb={p.image ? <window.FolderPicture className="minithumb minithumb--fill" src={window.assetUrl(p.image)} isFilling /> : undefined}
              icon={!p.image ? <AdminIcon name="projects" size={15} /> : undefined}
              title={p.hidden ? <span className="item__title-inline item__title-inline--hidden">{p.title}<span className="item__hidden">Hidden</span></span> : p.title} sub={[p.cat, p.type].filter(Boolean).join(' · ') || '—'}
              headRight={<>
                <button type="button" className="iconbtn iconbtn--star" aria-label={`Feature ${p.title || 'project'}`} aria-pressed={!!p.featured} disabled={!p.featured && featuredCount >= MAX_FEATURED}
                  title={p.featured ? 'Featured. Click to move it back to the rest' : featuredCount >= MAX_FEATURED ? `${MAX_FEATURED} are featured already` : 'Click to feature it on the top row'}
                  onClick={(ev) => { ev.stopPropagation(); toggleFeatured(i); }}><AdminIcon name="star" size={14} /></button>
                <button type="button" className="iconbtn" aria-label={`${p.hidden ? 'Show' : 'Hide'} ${p.title || 'project'} on portfolio`} title={p.hidden ? 'Hidden. Click to show on portfolio' : 'Shown. Click to hide from portfolio'}
                onClick={(ev) => { ev.stopPropagation(); toggleHidden(i); }}><AdminIcon name={p.hidden ? 'eye-off' : 'eye'} size={14} /></button></>}
              open={open === i} onToggle={() => setOpen(open === i ? null : i)}
              onDelete={() => { setAt('projects', list.filter((_, j) => j !== i)); setOpen(null); }}>
              <ProjectBody p={p} expertise={content.expertise} onChange={(next) => update(i, next)} />
            </ListItem>
          )} />
      </Panel>
    </div>
  );
}

window.ADMIN_EDITORS_WP = { WorkEditor, ProjectsEditor, ProjectBody };
