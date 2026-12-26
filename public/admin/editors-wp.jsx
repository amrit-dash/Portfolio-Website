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
function WorkItemBody({ e, onChange }) {
  const { Field, Input, TextArea, Btn, BulletEditor, TagInput, ToggleRow, AdminIcon, HoldReorderPills } = window.ADMIN_UI;
  const [roleTab, setRoleTab] = useStateWP(0);
  const hasRoles = Array.isArray(e.roles) && e.roles.length > 0;
  const set = (key, val) => onChange({ ...e, [key]: val });

  const setRole = (i, key, val) => onChange({ ...e, roles: e.roles.map((r, j) => j === i ? { ...r, [key]: val } : r) });
  const addRole = () => { const roles = [...(e.roles || []), { id: slug('role ' + ((e.roles || []).length + 1)), name: 'New role', date: '', bullets: [] }]; onChange({ ...e, roles }); setRoleTab(roles.length - 1); };
  const delRole = (i) => {
    const roles = e.roles.filter((_, j) => j !== i);
    onChange({ ...e, roles });
    setRoleTab((t) => {
      if (!roles.length) return 0;
      if (t === i) return Math.min(i, roles.length - 1);
      if (t > i) return t - 1;
      return t;
    });
  };
  const reorderRoles = (next) => {
    const activeId = e.roles[roleTab]?.id;
    onChange({ ...e, roles: next });
    const ni = activeId != null ? next.findIndex((r) => r.id === activeId) : roleTab;
    setRoleTab(ni >= 0 ? ni : 0);
  };

  return (
    <>
      <div className="row">
        <Field label="Company"><Input value={e.company} onChange={(v) => set('company', v)} /></Field>
        <Field label="Short label" hint="sidebar tab"><Input value={e.short} onChange={(v) => set('short', v)} /></Field>
      </div>
      <div className="row">
        <Field label="Role / title"><Input value={e.role} onChange={(v) => set('role', v)} /></Field>
        <Field label="Subtitle"><Input value={e.sub} onChange={(v) => set('sub', v)} /></Field>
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
          const next = { ...e, current: v };
          if (v) next.endedOn = '';
          onChange(next);
        }} />
      </div>
      <Field label="Description" hint="✨ to refine"><window.ADMIN_REFINER.RefineField label="Work experience description" context="The role description paragraph shown when a work history entry is selected — scope, impact, and what was built at this company." rows={2} value={e.desc} onChange={(v) => set('desc', v)} /></Field>

      <div className="divider" />
      <ToggleRow title="Split into sub-roles" sub="for a progression of titles within one company (e.g. Intern → Consultant → Lead)"
        value={hasRoles}
        onChange={(on) => {
          if (on) onChange({ ...e, roles: [{ id: slug('role 1'), name: 'Role 1', date: formatExpDates(e), bullets: e.bullets || [] }] });
          else { const { roles, ...rest } = e; onChange({ ...rest, bullets: (e.roles && e.roles[0] && e.roles[0].bullets) || e.bullets || [] }); }
        }} />

      {hasRoles ? (
        <div style={{ marginTop: 12 }}>
          <HoldReorderPills
            items={e.roles}
            getKey={(r, i) => r.id || i}
            activeIndex={roleTab}
            onSelect={setRoleTab}
            onReorder={reorderRoles}
            renderPill={(r, i) => (
              <>
                {r.name || 'role ' + (i + 1)}
                <button type="button" onMouseDown={(ev) => ev.stopPropagation()} onClick={(ev) => { ev.stopPropagation(); delRole(i); }} title="Delete sub-role">×</button>
              </>
            )}
            addNode={<span className="subtab" onClick={addRole} style={{ borderStyle: 'dashed' }}><AdminIcon name="plus" size={12} />sub-role</span>}
          />
          {e.roles && e.roles.at(roleTab) && (
            <div className="item" style={{ background: 'var(--bg-card)' }}>
              <div className="item__bd" style={{ borderTop: 0, paddingTop: 14 }}>
                <div className="row">
                  <Field label="Sub-role name"><Input value={e.roles.at(roleTab).name} onChange={(v) => setRole(roleTab, 'name', v)} /></Field>
                  <Field label="Date"><Input value={e.roles.at(roleTab).date} onChange={(v) => setRole(roleTab, 'date', v)} /></Field>
                </div>
                <Field label="Bullets" hint="drag to reorder"><BulletEditor reorderable items={e.roles.at(roleTab).bullets || []} onChange={(v) => setRole(roleTab, 'bullets', v)} /></Field>
              </div>
            </div>
          )}
        </div>
      ) : (
        <Field label="Bullets" hint="drag to reorder"><BulletEditor reorderable items={e.bullets || []} onChange={(v) => set('bullets', v)} /></Field>
      )}

      <div className="divider" />
      <Field label="Tech stack" hint="drag pills to reorder · multiple tags"><TagInput reorderable value={e.stack || []} onChange={(v) => set('stack', v)} placeholder="Add tech + Enter" /></Field>
    </>
  );
}

function WorkEditor({ content, setAt }) {
  const { PageHead, Panel, AdminIcon, Reorderable, ListItem } = window.ADMIN_UI;
  const list = content.experience;
  const [open, setOpen] = useStateWP(null);
  const update = (i, next) => {
    const mapped = list.map((e, j) => j === i ? next : e);
    setAt('experience', next.current ? mapped.map((e, j) => j === i ? e : { ...e, current: false }) : mapped);
  };
  const add = () => { const next = [...list, { id: slug('role ' + (list.length + 1)), company: 'New company', role: 'Role', sub: '', startedOn: '', endedOn: '', short: 'New', current: false, desc: '', bullets: [], stack: [] }]; setAt('experience', next); setOpen(next.length - 1); };

  return (
    <div className="canvas--narrow">
      <PageHead eyebrow="/WORK.HISTORY" title="Work history">Each company is a tab in the work folder. Expand one to edit titles, dates, bullets, multi-tag tech stacks and optional sub-roles. Drag to reorder.</PageHead>
      <Panel className="panel--work" title="Experience entries" sub={`${list.length} companies`} actions={<div className="panel__actions">
        <button className="btn btn--sm btn--tall btn--primary" type="button" title="Add company" onClick={add}><AdminIcon name="plus" size={13} /><span className="btn__label">Add company</span></button>
      </div>}>
        <Reorderable items={list} getKey={(e, i) => e.id || i} onReorder={(next) => setAt('experience', next)}
          renderItem={(e, i, { gripProps }) => (
            <ListItem layout="card" gripProps={gripProps} icon={<AdminIcon name="work" size={15} />}
              title={<span className="item__title-inline">{e.company}{e.current && <span className="item__current-role"><span className="current-dot" aria-hidden="true" /><span className="current-role-label">Current role</span></span>}</span>}
              sub={`${e.role} · ${formatExpDates(e)}${e.roles ? ' · ' + e.roles.length + ' sub-roles' : ''}`}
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
// `marks` and `badLinks` are for the Review page: fields to check, and link rows that are not valid.
function ProjectBody({ p, expertise, onChange, marks = [], badLinks = [] }) {
  const { Field, Input, TagInput, AdminIcon } = window.ADMIN_UI;
  const { ImageSlot } = window.ADMIN_CROP;
  const { TARGETS } = window.ADMIN_EDITORS;
  const set = (key, val) => onChange({ ...p, [key]: val });
  const skills = p.skills || [];
  const toggleSkill = (icon) => set('skills', skills.includes(icon) ? skills.filter((s) => s !== icon) : [...skills, icon]);
  const mark = (key, hint) => (marks.includes(key) ? { className: 'field--check', hint: 'check this' } : { hint });
  const setLink = (i, key, val) => set('links', p.links.map((l, j) => j === i ? { ...l, [key]: val } : l));

  return (
    <>
      <div className="row">
        <Field label="Title" {...mark('title')}><Input aria-label="Title" value={p.title} onChange={(v) => set('title', v)} /></Field>
        <Field label="Category" {...mark('cat')}><Input aria-label="Category" value={p.cat} onChange={(v) => set('cat', v)} /></Field>
        <Field label="Type" {...mark('type', '.ext badge')}><Input aria-label="Type" value={p.type} onChange={(v) => set('type', v)} /></Field>
      </div>
      <Field label="Description" {...mark('desc', '✨ to refine')}><window.ADMIN_REFINER.RefineField label="Project description" context="The project description shown in the portfolio project folder modal — what it is, what was built, and the outcome." rows={3} value={p.desc} onChange={(v) => set('desc', v)} /></Field>
      <div className="grid2">
        <ImageSlot label="Folder / thumbnail image" value={p.image} target={TARGETS.projThumb} outputType="image/webp" storageKey={'projects/' + (p.id || 'p') + '-thumb'}
          hint="Shown on the project desktop" onChange={(url) => set('image', url)} />
        <ImageSlot label="Gallery image (modal)" value={p.gallery} target={TARGETS.projGallery} outputType="image/webp" storageKey={'projects/' + (p.id || 'p') + '-gallery'}
          hint="Large image inside the open modal" onChange={(url) => set('gallery', url)} />
      </div>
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
  const add = () => { const next = [...list, { id: slug('project ' + (list.length + 1)), title: 'New project', cat: '', type: '.app', image: '', gallery: '', desc: '', tags: [], skills: [], links: [] }]; setAt('projects', next); setOpen(next.length - 1); };

  return (
    <div className="canvas--narrow">
      <PageHead eyebrow="/PROJECTS.DIR" title="Projects">Each project is a folder on the desktop. Upload a folder thumbnail and a larger gallery image (both crop to the exact front-end size), set tags, links and which expertise modules filter to it. Drag to reorder.</PageHead>
      <Panel className="panel--projects" title="Project folders" sub={`${list.length} items`} actions={<div className="panel__actions">
        <button className="btn btn--sm btn--tall btn--primary" type="button" title="Add project" onClick={add}><AdminIcon name="plus" size={13} /><span className="btn__label">Add project</span></button>
      </div>}>
        <Reorderable items={list} getKey={(p, i) => p.id || i} onReorder={(next) => setAt('projects', next)}
          renderItem={(p, i, { gripProps }) => (
            <ListItem layout="card" gripProps={gripProps}
              thumb={p.image || undefined}
              icon={!p.image ? <AdminIcon name="projects" size={15} /> : undefined}
              title={p.title} sub={`${p.cat || '—'}  ${p.type || ''}`}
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
