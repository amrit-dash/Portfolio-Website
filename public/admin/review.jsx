/* global React */
/* =====================================================
   amrit.os ADMIN — Review: drafted projects to check
   -----------------------------------------------------
   The server drafts projects from GitHub repositories into review_items. Here the owner
   edits, approves (into the draft only), rejects, restores and undoes them. The server
   does every change; this page only asks for it. What can be worked out without React is
   in review-logic.js.

   Text of an item comes from other people's repositories: render it as text only.
   ===================================================== */
const { useState: useRvState, useEffect: useRvEffect, useRef: useRvRef, useMemo: useRvMemo } = React;

const REVIEW_TABS = [
  { id: 'pending', label: 'Pending', empty: 'Nothing to review. Drafted projects appear here.' },
  { id: 'approved', label: 'Approved', empty: 'Nothing approved yet.' },
  { id: 'rejected', label: 'Rejected', empty: 'Nothing rejected.' },
];
const REVIEW_WORKFLOWS = { 'new-github-projects': 'New GitHub projects', 'keep-projects-current': 'Keep projects current' };
const REVIEW_RELATIONSHIPS = {
  owner: 'owner', collaborator: 'you are a collaborator', organization_member: 'owned by an organization you are in',
  watched: 'you watch it', link: 'added from a link',
};
const REVIEW_REJECT_MAX = 100; // per request

const reviewTitle = (item) => (item.proposal && item.proposal.title) || item.repo.name;
function reviewDate(iso) {
  if (!iso) return '';
  const date = new Date(iso);
  const year = date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' };
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...year });
}

// Like Store.automation, but never throws: signing in again can fail offline.
async function reviewCall(action, payload) {
  try { return await window.ADMIN_STORE.Store.automation(action, payload); }
  catch (e) { return { error: 'unreachable' }; }
}

/* `items` is undefined while loading and null when they cannot be read. */
function useReviewItems(status, enabled = true) {
  const [state, setState] = useRvState({});
  const [attempt, setAttempt] = useRvState(0);
  useRvEffect(() => {
    if (!enabled) return undefined;
    setState({ status });
    return window.ADMIN_STORE.Store.listenReviewItems(status, (items) => setState({ status, items }));
  }, [status, enabled, attempt]);
  return { items: state.status === status ? state.items : undefined, retry: () => setAttempt((n) => n + 1) };
}

/* ---------- small parts ---------- */

function ReviewBadge({ tone, children }) {
  return <span className={'item__num' + (tone ? ' item__num--' + tone : '')}>{children}</span>;
}

function ReviewBusy({ children }) {
  return <div className="review__busy" role="status"><span className="inboxrun__spin" aria-hidden="true" /> {children}</div>;
}

function ReviewLink({ href, children }) {
  if (!window.REVIEW_LOGIC.isHttpLink(href)) return <span>{children}</span>;
  return <a className="review__link" href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}

/* A message with an optional list, actions and a close button. */
function ReviewNotice({ tone, children, lines, actions, onClose, takeFocus }) {
  const { AdminIcon } = window.ADMIN_UI;
  const ref = useRvRef(null);
  // What the owner clicked may be gone by now, and the focus with it.
  useRvEffect(() => { if (takeFocus && ref.current) ref.current.focus(); }, [takeFocus]);
  return (
    <div className="callout callout--actions review__notice" data-tone={tone} role={tone === 'error' ? 'alert' : 'status'} tabIndex={-1} ref={ref}>
      <AdminIcon name="info" size={16} />
      <div className="callout__body">
        {children}
        {lines && lines.length > 0 && <ul className="review__lines">{lines.map((line, i) => <li key={i}>{line}</li>)}</ul>}
      </div>
      {actions && <div className="callout__actions">{actions}</div>}
      {onClose && <button type="button" className="iconbtn" onClick={onClose} aria-label="Close message"><AdminIcon name="x" size={13} /></button>}
    </div>
  );
}

function ReviewTabs({ tab, count, onChange }) {
  const refs = useRvRef({});
  const move = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const at = REVIEW_TABS.findIndex(({ id }) => id === tab);
    const { id } = REVIEW_TABS[(at + step + REVIEW_TABS.length) % REVIEW_TABS.length];
    onChange(id);
    refs.current[id].focus();
  };
  return (
    <div className="seg review__tabs" role="tablist" aria-label="Review items" onKeyDown={move}>
      {REVIEW_TABS.map(({ id, label }) => (
        <button key={id} type="button" role="tab" id={'review-tab-' + id} aria-controls="review-panel" aria-selected={tab === id} tabIndex={tab === id ? 0 : -1}
          data-on={tab === id} ref={(el) => { refs.current[id] = el; }} onClick={() => onChange(id)}>
          {label}{id === 'pending' && count > 0 && <span className="review__count">{count}</span>}
        </button>
      ))}
    </div>
  );
}

/* Next to the tabs: what to do with the ticked items. `readyCount` of them can be approved. */
function ReviewBulk({ total, chosenCount, readyCount, busy, onAll, onApprove, onReject }) {
  const { Btn } = window.ADMIN_UI;
  const isSome = chosenCount > 0 && chosenCount < total;
  const count = (n) => (n ? ' ' + n : '');
  return (
    <div className="review__bulk" role="group" aria-label="Selected items">
      <label className="review__all">
        <input type="checkbox" checked={chosenCount === total} disabled={!!busy} onChange={onAll} ref={(el) => { if (el) el.indeterminate = isSome; }} />
        {chosenCount ? `${chosenCount} selected` : 'Select all'}
      </label>
      <Btn kind="primary" icon="check" disabled={!!busy || !readyCount} onClick={onApprove}>{busy && busy.what === 'approve' ? `Approving ${busy.at} of ${busy.total}…` : 'Approve' + count(readyCount)}</Btn>
      <Btn kind="danger" icon="x" disabled={!!busy || !chosenCount} onClick={onReject}>{busy && busy.what === 'reject' ? 'Rejecting…' : 'Reject' + count(chosenCount)}</Btn>
    </div>
  );
}

function ReviewRowText({ item, children }) {
  const { language, pushedAt } = item.repo;
  const decided = item.status !== 'pending' && item.listedAt && `${item.status} ${reviewDate(item.listedAt)}`;
  return (
    <span className="item__text">
      <span className="review__title">{reviewTitle(item)}{item.repo.private && <ReviewBadge>Private</ReviewBadge>}{children}</span>
      <span className="item__sub">
        {[decided, language, pushedAt && 'updated ' + reviewDate(pushedAt), item.relationship !== 'owner' && REVIEW_RELATIONSHIPS[item.relationship],
          item.workflowId && 'found by ' + (REVIEW_WORKFLOWS[item.workflowId] || 'a workflow')].filter(Boolean).join(' · ')}
      </span>
    </span>
  );
}

/* ---------- parts of an opened item ---------- */

/* Every picture found in the repository. The first choice was automatic, so any of them
   can be taken instead. */
function ReviewImages({ images, values, onEdit }) {
  const { Field, AdminIcon } = window.ADMIN_UI;
  const slots = [['image', 'Thumbnail'], ['gallery', 'Gallery']];
  return (
    <Field label="Images from the repository" hint="click to use one">
      <ul className="review__images">
        {images.map(({ url, name, width, height }) => (
          <li key={url} data-on={values.image === url || values.gallery === url}>
            <img src={window.assetUrl(url)} alt={name} loading="lazy" />
            <span className="review__file">{name}</span>
            <span className="item__sub">{width}×{height}</span>
            <span className="review__slots">
              {slots.map(([slot, label]) => (
                <button key={slot} type="button" className="subtab" data-on={values[slot] === url} aria-pressed={values[slot] === url} aria-label={`Use ${name} as ${label.toLowerCase()}`}
                  onClick={() => onEdit({ [slot]: values[slot] === url ? '' : url })}>
                  {values[slot] === url && <AdminIcon name="check" size={11} />}{label}
                </button>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </Field>
  );
}

function ReviewValue({ field, value, expertise }) {
  if (field === 'layout') return <span>{{ side: 'Side by side', stacked: 'Image on top', auto: 'Automatic' }[value] || 'Not chosen yet'}</span>;
  if (window.REVIEW_LOGIC.isBlank(value)) return <span className="helptext">empty</span>;
  if (field === 'image' || field === 'gallery') return <img className="review__picture" src={window.assetUrl(value)} alt="" />;
  if (field === 'tags') return <span className="review__pills">{value.map((tag, i) => <span className="tag" key={i}>{tag}</span>)}</span>;
  if (field === 'skills') return <span>{value.map((icon) => (expertise.find((e) => e.icon === icon) || { title: icon }).title).join(', ')}</span>;
  if (field === 'links') {
    return <span className="review__pills">{value.map(({ label, href }, i) => <ReviewLink key={i} href={href}>{label}: {href}</ReviewLink>)}</span>;
  }
  return <span className="review__text">{value}</span>;
}

/* What the weekly check found in the repository behind a project. */
function ReviewRepoChange({ lines }) {
  return (
    <div role="group" aria-label="What changed on GitHub">
      <div className="review__lbl">What changed on GitHub</div>
      <ul className="review__repochange">
        {lines.map(({ field, label, before, after }) => (
          <li key={field}>
            <b>{label}:</b> <span className="review__hidden">was </span><bdi><ReviewLink href={before.href}>{before.text}</ReviewLink></bdi>
            {' '}<span aria-hidden="true">→</span> <span className="review__hidden">now </span><bdi><ReviewLink href={after.href}>{after.text}</ReviewLink></bdi>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* One row per field that differs. Only ticked rows go to the draft. */
function ReviewChanges({ rows, ticked, changed, expertise, onTick, onAll }) {
  const { Btn } = window.ADMIN_UI;
  const count = rows.filter(({ field }) => ticked.includes(field)).length;
  return (
    <div className="review__changes" role="group" aria-label="Changes to this project">
      {rows.length > 0 && (
        <div className="review__pick">
          <div>
            <b>Tick what you want to update</b>
            <p className="helptext">{count} of {rows.length} will be updated. Everything else stays as it is now.</p>
          </div>
          <Btn sm icon={count === rows.length ? 'x' : 'check'} onClick={() => onAll(count === rows.length ? [] : rows.map(({ field }) => field))}>{count === rows.length ? 'Untick all' : 'Tick all'}</Btn>
        </div>
      )}
      {rows.length === 0 && <p className="helptext">Nothing differs from the project on your site.</p>}
      {rows.map(({ field, label, old, next, hasMoved }) => (
        <div className="review__change" key={field} data-on={ticked.includes(field)}>
          <label className="review__tick">
            <input type="checkbox" checked={ticked.includes(field)} onChange={() => onTick(field)} />
            <span>{label}</span>
            {(hasMoved || changed.includes(field)) && <ReviewBadge tone="warn">EDITED SINCE</ReviewBadge>}
            <span className="review__fate">{ticked.includes(field) ? 'Will update' : 'Stays as it is'}</span>
          </label>
          <div className="grid2">
            <div><div className="review__lbl">Now</div><ReviewValue field={field} value={old} expertise={expertise} /></div>
            <div><div className="review__lbl">New</div><ReviewValue field={field} value={next} expertise={expertise} /></div>
          </div>
        </div>
      ))}
    </div>
  );
}

function ReviewSaveState({ form }) {
  const { Btn } = window.ADMIN_UI;
  if (form.status === 'failed') {
    return <span className="review__save" data-tone="error" role="alert">Edits not saved. {form.error} <Btn sm onClick={() => form.flush()}>Save again</Btn></span>;
  }
  const text = { saving: 'Saving…', waiting: 'Saving…', saved: 'Edits saved' }[form.status]
    || `Not saved yet: ${window.REVIEW_LOGIC.list(form.badFields)}`;
  return <span className="review__save" data-tone={form.status === 'bad' ? 'error' : undefined} role="status">{text}</span>;
}

const REVIEW_WORK = {
  approve: 'Adding it to your draft…',
  reject: 'Rejecting…',
  convert: 'Checking that it is not on your site yet…',
  draft: 'Reading the repository and drafting. This can take a few minutes.',
};

/* An opened pending item. `actions` get the form, to save it first. */
function ReviewItem({ item, content, work, problem, actions, openForm }) {
  const { Btn, Field, Input } = window.ADMIN_UI;
  const { ProjectBody } = window.ADMIN_EDITORS_WP;
  const L = window.REVIEW_LOGIC;
  const [, redraw] = useRvState(0);
  const [isAsking, setIsAsking] = useRvState(false);
  const formRef = useRvRef(null);
  if (!formRef.current) {
    formRef.current = L.createItemForm({
      item, send: (payload) => reviewCall('saveItem', { id: item.id, ...payload }), onChange: () => redraw((n) => n + 1),
    });
    formRef.current.version = 0;
  }
  const form = formRef.current;
  useRvEffect(() => { form.receive(item); }, [item]);
  // Closing the item must not drop the last edit.
  useRvEffect(() => {
    const mine = { id: item.id, form };
    openForm.current = mine;
    return () => {
      form.flush();
      if (openForm.current === mine) openForm.current = null;
    };
  }, []);

  const { values } = form;
  const isUpdate = item.kind === 'update';
  const live = isUpdate && item.targetProjectId ? (content.projects || []).find(({ id }) => id === item.targetProjectId) : null;
  const rows = isUpdate ? L.updateRows({ values, live: live || item.current || {}, current: item.current }) : [];
  const p = { ...values, id: item.proposal.id };
  // Only the field that was changed: an upload answers late, with the project as it was then.
  const apply = (changes) => form.edit(live ? L.withTicks(changes, { ticked: form.values.acceptFields, live }) : changes);
  const edit = (next) => apply(Object.fromEntries(L.FIELDS.filter((field) => next[field] !== p[field]).map((field) => [field, next[field]])));
  // Taking a picture back out of an update means the project keeps its own.
  const pickImage = (changes) => apply(live ? Object.fromEntries(Object.entries(changes).map(([slot, url]) => [slot, url || live[slot] || ''])) : changes);
  const tick = (field) => form.edit({
    acceptFields: values.acceptFields.includes(field) ? values.acceptFields.filter((one) => one !== field) : [...values.acceptFields, field],
  });
  const blocker = L.approveBlocker({ item, values, live });
  const tickedCount = rows.filter(({ field }) => values.acceptFields.includes(field)).length;
  const unsure = item.unsure || [];
  const draftFailed = L.draftFailedText(item);
  const changeLines = L.changeLines(item);

  return (
    <div className="item__bd review__item">
      {problem && <ReviewNotice tone={problem.tone || 'error'} takeFocus>{problem.text}</ReviewNotice>}
      <div inert={work ? '' : undefined} className="review__form" data-locked={!!work}>
        <p className="helptext">
          <ReviewLink href={item.repo.url}>{item.repo.fullName} ↗</ReviewLink>
          {' · '}{REVIEW_RELATIONSHIPS[item.relationship] || item.relationship}
          {unsure.length > 0 && <> · <b className="review__unsure">{L.unsureText(item)}</b></>}
        </p>
        {item.repo.private && <ReviewNotice tone="warn">This repository is private, but the project will be public. Check that the text gives nothing confidential away. The project does not link to the repository, and no pictures were taken from it.</ReviewNotice>}
        {draftFailed && <ReviewNotice tone="warn">{draftFailed}</ReviewNotice>}
        {isUpdate && !live && <ReviewNotice tone="warn">The project this would update is not in your draft. {item.changeKey ? 'Reject this item.' : 'Make this a new project, or reject it.'}</ReviewNotice>}
        {changeLines.length > 0 && <ReviewRepoChange lines={changeLines} />}
        {isUpdate && (
          <>
            <ReviewChanges rows={rows} ticked={values.acceptFields} changed={(problem && problem.fields) || []} expertise={content.expertise || []} onTick={tick} onAll={(acceptFields) => form.edit({ acceptFields })} />
            {!item.changeKey && <Btn sm icon="projects" onClick={() => actions.convert(item, form)}>Not the same, make it a new project</Btn>}
            <div className="divider" />
            <div className="review__lbl">Edit the new values</div>
          </>
        )}
        {(item.images || []).length > 0
          ? <ReviewImages images={item.images} values={values} onEdit={pickImage} />
          : !item.changeKey && <ReviewNotice tone="warn">{item.repo.private ? 'Pictures of a private repository are not copied.' : 'No usable image was found in the repository.'}{isUpdate ? '' : ' Upload a thumbnail below.'}</ReviewNotice>}
        <ProjectBody key={form.version} p={p} expertise={content.expertise || []} onChange={edit}
          marks={[...unsure, ...form.badFields]} badLinks={form.badFields.includes('links') ? L.badLinks(values.links) : []} />
        {item.relationship !== 'owner' && (
          <Field label="Your role" hint="optional">
            <Input aria-label="Your role" value={values.roleLine} maxLength={300} placeholder="For example: I built the backend" onChange={(roleLine) => form.edit({ roleLine })} />
            <span className="helptext">This is added to the end of the description{isUpdate ? ', if the description is ticked' : ''}.</span>
          </Field>
        )}
      </div>

      {work
        ? <ReviewBusy>{REVIEW_WORK[work]}</ReviewBusy>
        : isAsking ? (
          <ReviewNotice tone="warn" takeFocus actions={<>
            <Btn sm onClick={() => { setIsAsking(false); actions.draftAgain(item, form); }}>Replace and draft</Btn>
            <Btn sm kind="ghost" onClick={() => setIsAsking(false)}>Cancel</Btn>
          </>}>{L.draftAgainText(item)}</ReviewNotice>
        ) : (
          <>
            <div className="review__actions">
              <Btn kind="primary" icon="check" disabled={!!blocker} onClick={() => actions.approve(item, form)}>{tickedCount ? `Approve ${tickedCount} ${tickedCount === 1 ? 'change' : 'changes'}` : 'Approve'}</Btn>
              <Btn kind="danger" icon="x" onClick={() => actions.reject(item, form)}>Reject</Btn>
              <Btn kind="ghost" icon="reset" onClick={() => setIsAsking(true)}>Draft again</Btn>
              <ReviewSaveState form={form} />
            </div>
            {blocker && <p className="helptext review__blocker">{blocker}</p>}
          </>
        )}
    </div>
  );
}

/* ---------- rows ---------- */

function ReviewPendingRow({ item, isTicked, isOpen, onTick, onOpen, children }) {
  const { AdminIcon } = window.ADMIN_UI;
  const { image } = item.proposal;
  return (
    <div className="item" data-ticked={isTicked}>
      <div className="item__hd">
        <input type="checkbox" className="review__check" checked={isTicked} onChange={onTick} aria-label={'Select ' + reviewTitle(item)} />
        <button type="button" className="review__open" id={'review-open-' + item.id} aria-expanded={isOpen} onClick={onOpen}>
          {image ? <window.FolderPicture className="minithumb minithumb--fill" src={window.assetUrl(image)} isFilling /> : <span className="miniico"><AdminIcon name="projects" size={15} /></span>}
          <ReviewRowText item={item}>
            <ReviewBadge tone={item.kind === 'update' ? 'warn' : undefined}>{window.REVIEW_LOGIC.badgeOf(item)}</ReviewBadge>
            {!image && <ReviewBadge tone="danger">! Needs images</ReviewBadge>}
          </ReviewRowText>
          <span className="chev" data-open={isOpen}><AdminIcon name="chev" size={16} /></span>
        </button>
      </div>
      {isOpen && children}
    </div>
  );
}

function ReviewDecidedRow({ item, badge, work, problem, action, children }) {
  const { AdminIcon, Btn } = window.ADMIN_UI;
  const image = item.status === 'approved' && item.proposal.image; // those of a rejected item are deleted
  return (
    <div className="item">
      <div className="item__hd review__decided">
        {image ? <window.FolderPicture className="minithumb minithumb--fill" src={window.assetUrl(image)} isFilling /> : <span className="miniico"><AdminIcon name="projects" size={15} /></span>}
        <ReviewRowText item={item}>{badge}</ReviewRowText>
        <Btn sm icon={action.icon} disabled={!!work} onClick={action.run} title={action.hint}>{action.label}</Btn>
      </div>
      {(work || problem || children) && (
        <div className="item__bd review__item">
          {work && <ReviewBusy>{work}</ReviewBusy>}
          {!work && problem && <ReviewNotice tone="error">{problem.text}</ReviewNotice>}
          {!work && children}
        </div>
      )}
    </div>
  );
}

/* ---------- page ---------- */

/* `firstOpenId`: the item to open when the page opens. */
function ReviewPage({ firstOpenId, content, publishedSnapshot, publishedAt, synced, pending, flushDraftNow, setAgentBusy, adoptRemoteDraft }) {
  const { PageHead, Btn } = window.ADMIN_UI;
  const { Store, contentForCompare } = window.ADMIN_STORE;
  const L = window.REVIEW_LOGIC;
  const [tab, setTab] = useRvState('pending');
  const [openId, setOpenId] = useRvState(firstOpenId || null);
  const [ticked, setTicked] = useRvState([]);
  const [working, setWorking] = useRvState({}); // item ID -> what is being done to it
  const [problems, setProblems] = useRvState({}); // item ID -> { text, fields }
  const [notice, setNotice] = useRvState(null);
  const [undoing, setUndoing] = useRvState(null); // { id, fields }: undo needs a yes
  const [bulk, setBulk] = useRvState(null); // { what, at, total } while the ticked items are decided
  const [isAsking, setIsAsking] = useRvState(false); // rejecting several needs a yes
  const workingRef = useRvRef({});
  const openForm = useRvRef(null); // { id, form } of the open item
  const decided = useReviewItems(tab, tab !== 'pending');
  const { items, retry } = tab === 'pending' ? pending : decided;
  useRvEffect(() => {
    const onUnload = (e) => { if (openForm.current && openForm.current.form.isUnsaved) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);
  const toShow = useRvRef(firstOpenId);
  useRvEffect(() => {
    const row = toShow.current && document.getElementById('review-open-' + toShow.current);
    if (!row) return; // not listed yet
    toShow.current = null;
    row.focus({ preventScroll: true });
    row.scrollIntoView({ block: 'start' });
  }, [items]);
  const tabInfo = REVIEW_TABS.find(({ id }) => id === tab);
  const chosen = (pending.items || []).filter(({ id }) => ticked.includes(id));
  const ready = chosen.filter((item) => !L.blockerOf(item, content));

  const say = (next) => setNotice({ key: Date.now(), ...next });
  const isLive = (projectId) => ((publishedSnapshot || {}).projects || []).some(({ id }) => id === projectId);
  const isInDraft = (projectId) => (content.projects || []).some(({ id }) => id === projectId);
  const fail = (id, result) => {
    // "Edit it under Projects" is no help while only visitors still see the project.
    const text = result.error === 'already-project' && isLive(result.projectId) && !isInDraft(result.projectId)
      ? 'This project is out of your draft but still on your live site. Publish your draft first, then try again.'
      : result.error === 'draft-not-saved' ? result.message : L.explain(result);
    setProblems((all) => ({ ...all, [id]: { text, fields: result.fields || [], tone: result.tone } }));
  };

  // Runs `then` when the open item can be closed. What could not be saved keeps it open once.
  const leaveItem = async (then) => {
    const open = openForm.current;
    const message = open && open.form.status !== 'saved' ? await open.form.leave() : '';
    if (message) fail(open.id, { message }); else then();
  };
  const openTab = (id) => leaveItem(() => { setTab(id); setUndoing(null); setIsAsking(false); });
  const openItem = (id) => leaveItem(() => { setTab('pending'); setOpenId(id); });

  // One thing at a time per item.
  const run = async (id, what, job) => {
    if (workingRef.current[id]) return;
    const mark = (value) => { workingRef.current = { ...workingRef.current, [id]: value }; setWorking(workingRef.current); };
    mark(what);
    setProblems((all) => ({ ...all, [id]: undefined }));
    setNotice(null);
    try { await job(); } finally { mark(undefined); }
  };

  // Approve and undo change the draft on the server. Edits made here are saved first, and
  // the draft is taken over afterwards, also when the answer was lost.
  const withDraft = async (job) => {
    const saved = await flushDraftNow();
    if (!saved.ok) return { error: 'draft-not-saved', message: saved.message };
    setAgentBusy(true);
    try {
      const result = await job();
      const fresh = await Store.fsReloadDraftDoc();
      if (fresh && fresh.content) adoptRemoteDraft(fresh.content, { updatedAtMs: fresh.updatedAtMs });
      return result;
    } finally {
      setAgentBusy(false);
    }
  };

  const changeDraft = (action, payload) => withDraft(() => reviewCall(action, payload));

  // After the server changed an item, its version replaces the form. -> that version
  const refresh = async (id, form) => {
    const item = await Store.fsLoadReviewItem(id);
    if (!item || item.status !== 'pending') return undefined;
    form.version += 1;
    form.replace(item);
    return item;
  };

  const actions = {
    approve: (item, form) => run(item.id, 'approve', async () => {
      const saved = await form.flush();
      if (!saved.ok) return fail(item.id, { message: saved.message });
      const result = await changeDraft('approveItem', { id: item.id });
      if (result.error === 'changed-since') await refresh(item.id, form);
      if (result.error) return fail(item.id, { ...result, changeKey: item.changeKey });
      form.stop();
      say({ projectId: result.projectId, isUpdate: item.kind === 'update' });
    }),
    reject: (item, form) => run(item.id, 'reject', async () => {
      const result = await reviewCall('rejectItems', { ids: [item.id] });
      const failed = result.error ? result : result.failed[0];
      if (failed) return fail(item.id, failed);
      form.stop();
      say({ text: `"${reviewTitle(item)}" is rejected.` });
    }),
    convert: (item, form) => run(item.id, 'convert', async () => {
      const saved = await form.flush();
      if (!saved.ok) return fail(item.id, { message: saved.message });
      const result = await reviewCall('convertToNew', { id: item.id });
      await refresh(item.id, form);
      if (result.error) fail(item.id, result);
    }),
    draftAgain: (item, form) => run(item.id, 'draft', async () => {
      const saved = await form.flush();
      if (!saved.ok) return fail(item.id, { message: saved.message });
      const result = await reviewCall('draftAgain', { id: item.id });
      const latest = await refresh(item.id, form);
      if (result.outcome !== 'drafted') return fail(item.id, result.error ? result : { ...result, error: result.outcome });
      fail(item.id, L.draftedText(latest));
    }),
  };

  // Decides the ticked items; nothing else can be done to them meanwhile.
  const runBulk = async (what, job) => {
    const all = chosen.filter(({ id }) => !workingRef.current[id]);
    if (bulk || !all.length) return;
    const mark = (value) => {
      workingRef.current = { ...workingRef.current, ...Object.fromEntries(all.map(({ id }) => [id, value])) };
      setWorking(workingRef.current);
    };
    mark(what);
    setBulk({ what, at: 1, total: all.length });
    setIsAsking(false);
    setNotice(null);
    setProblems((old) => ({ ...old, ...Object.fromEntries(all.map(({ id }) => [id, undefined])) }));
    try { await job(all); } finally { mark(undefined); setBulk(null); }
  };
  const formOf = (id) => (openForm.current && openForm.current.id === id ? openForm.current.form : null);
  const lineOf = (all) => ({ id, text }) => `${reviewTitle(all.find((item) => item.id === id))}: ${text}`;

  const approveChosen = () => runBulk('approve', async (all) => {
    const notReady = []; // the page says so already, so they are only counted
    const unsaved = [];
    const list = [];
    for (const item of all) {
      const form = formOf(item.id);
      const saved = form ? await form.flush() : { ok: true };
      if (!saved.ok) unsaved.push({ id: item.id, text: saved.message });
      else if (L.blockerOf(item, content, form ? form.values : undefined)) notReady.push(item.id);
      else list.push(item);
    }
    const result = list.length ? await withDraft(() => L.approveEach(list, async (item, i) => {
      setBulk({ what: 'approve', at: i + 1, total: list.length });
      const form = formOf(item.id);
      const answer = await reviewCall('approveItem', { id: item.id });
      if (!answer.error && form) form.stop();
      if (answer.error === 'changed-since' && form) await refresh(item.id, form);
      return answer;
    })) : { approved: [], failed: [], left: [] };
    if (result.error) return say({ tone: 'error', text: result.message });
    const { approved, failed, left } = result;
    const open = [...failed.map((one) => ({ id: one.id, text: L.explain(one) })), ...left.map((id) => ({ id, text: 'Not tried.' })), ...unsaved];
    const openCount = open.length + notReady.length;
    setTicked([...open.map(({ id }) => id), ...notReady]); // so they can be tried again
    say({
      isApproval: approved.length > 0,
      tone: open.length ? 'warn' : undefined,
      text: [
        approved.length ? `${approved.length} added to your draft. Visitors see ${approved.length === 1 ? 'it' : 'them'} after you publish.` : 'Nothing was approved.',
        openCount ? `${openCount} of the selected items ${openCount === 1 ? 'is' : 'are'} still in Pending.` : '',
      ].filter(Boolean).join(' '),
      lines: open.map(lineOf(all)),
    });
  });

  const rejectChosen = () => runBulk('reject', async (all) => {
    const failed = [];
    let rejected = 0;
    for (let i = 0; i < all.length; i += REVIEW_REJECT_MAX) {
      const part = all.slice(i, i + REVIEW_REJECT_MAX);
      const result = await reviewCall('rejectItems', { ids: part.map(({ id }) => id) });
      if (result.error) { failed.push(...part.map((item) => ({ id: item.id, ...result }))); continue; }
      rejected += result.rejected.length;
      failed.push(...result.failed);
      result.rejected.map(formOf).filter(Boolean).forEach((form) => form.stop());
    }
    setTicked(failed.map(({ id }) => id)); // so they can be tried again
    say({
      tone: failed.length ? 'warn' : undefined,
      text: `${rejected} rejected.${failed.length ? ` ${failed.length} did not go through:` : ''}`,
      lines: failed.map((one) => ({ id: one.id, text: L.explain(one) })).map(lineOf(all)),
    });
  });

  const undo = (item, confirm) => run(item.id, 'Taking it out of your draft…', async () => {
    setUndoing(null);
    const result = await changeDraft('undoApproval', { id: item.id, ...(confirm ? { confirm } : {}) });
    if (result.error === 'edited-since') return setUndoing({ id: item.id, fields: result.fields || [] });
    if (result.error) return fail(item.id, result);
    say({ tone: result.published || result.kept.length ? 'warn' : undefined, text: L.describeUndo(result, reviewTitle(item)), openId: item.id });
  });

  const proposeAgain = (item) => run(item.id, REVIEW_WORK.draft, async () => {
    const result = await reviewCall('draftFromLink', { url: item.repo.url, force: true });
    if (result.error) return fail(item.id, result);
    if (result.outcome === 'created') return say({ text: `"${reviewTitle(item)}" is drafted again. Check it in Pending.`, openId: result.itemId });
    if (result.inProgress) return fail(item.id, { message: 'This repository is being drafted already. Look in Pending in a minute.' });
    if (['known', 'already-project'].includes(result.outcome) && isLive(item.applied.projectId)) {
      return fail(item.id, { message: 'Nothing was drafted, because this project is still on your live site. Publish your draft to remove it there, then choose Propose again.' });
    }
    if (result.outcome === 'known') return fail(item.id, { message: 'Nothing was drafted, because this repository is in Review or on your site already.' });
    fail(item.id, { ...result, error: result.outcome });
  });

  const restore = (item) => run(item.id, REVIEW_WORK.draft, async () => {
    const result = await reviewCall('restoreItem', { id: item.id });
    if (result.outcome !== 'drafted') return fail(item.id, result.error ? result : { ...result, error: result.outcome });
    say({ text: `"${reviewTitle(item)}" is drafted again. Check it in Pending.`, openId: item.id });
  });

  // Counted while shown, so it stays right when something else is edited.
  const otherChanges = useRvMemo(() => (notice && notice.projectId
    ? L.countOtherChanges({ draft: contentForCompare(content), published: contentForCompare(publishedSnapshot), projectId: notice.projectId })
    : 0), [notice, content, publishedSnapshot]);
  const seenPublishedAt = useRvRef(publishedAt);
  useRvEffect(() => {
    if (seenPublishedAt.current === publishedAt) return;
    seenPublishedAt.current = publishedAt;
    setNotice((now) => (now && (now.projectId || now.isApproval) ? null : now)); // it is published now
  }, [publishedAt]);

  const renderPending = (item) => (
    <ReviewPendingRow key={item.id} item={item} isTicked={ticked.includes(item.id)} isOpen={openId === item.id}
      onTick={() => setTicked((all) => (all.includes(item.id) ? all.filter((id) => id !== item.id) : [...all, item.id]))}
      onOpen={() => openItem(openId === item.id ? null : item.id)}>
      <ReviewItem item={item} content={content} work={working[item.id]} problem={problems[item.id]} actions={actions} openForm={openForm} />
    </ReviewPendingRow>
  );

  const renderApproved = (item) => {
    const isGone = synced && !isInDraft(item.applied.projectId);
    return (
      <ReviewDecidedRow key={item.id} item={item} work={working[item.id]} problem={problems[item.id]}
        badge={<>{item.kind === 'update' && <ReviewBadge>UPDATE</ReviewBadge>}{isGone && <ReviewBadge tone="warn">Not in your draft</ReviewBadge>}</>}
        action={isGone
          ? { label: 'Propose again', icon: 'reset', hint: 'Uses one AI call', run: () => proposeAgain(item) }
          : { label: 'Undo approval', icon: 'reset', run: () => undo(item) }}>
        {undoing && undoing.id === item.id && (
          <ReviewNotice tone="warn" takeFocus actions={<>
            <Btn sm kind="danger" onClick={() => undo(item, true)}>Undo anyway</Btn>
            <Btn sm kind="ghost" onClick={() => setUndoing(null)}>Keep it</Btn>
          </>}>You edited this project after approving it: {L.list(undoing.fields)}. Undoing removes the project, with those edits.</ReviewNotice>
        )}
      </ReviewDecidedRow>
    );
  };

  const renderRejected = (item) => (
    <ReviewDecidedRow key={item.id} item={item} work={working[item.id]} problem={problems[item.id]}
      action={{ label: 'Restore', icon: 'reset', hint: 'Uses one AI call', run: () => restore(item) }} />
  );

  return (
    <div className="canvas--narrow review">
      <PageHead eyebrow="/REVIEW" title="Review">Projects drafted from GitHub. Approving one adds it to your draft. Visitors see it after you publish.</PageHead>
      <div className="review__bar">
        <ReviewTabs tab={tab} count={(pending.items || []).length} onChange={openTab} />
        {tab === 'pending' && (pending.items || []).length > 0 && (
          <ReviewBulk total={pending.items.length} chosenCount={chosen.length} readyCount={ready.length} busy={bulk}
            onAll={() => { setIsAsking(false); setTicked(chosen.length === pending.items.length ? [] : pending.items.map(({ id }) => id)); }}
            onApprove={approveChosen} onReject={() => (chosen.length > 1 ? setIsAsking(true) : rejectChosen())} />
        )}
      </div>
      {tab === 'pending' && isAsking && chosen.length > 0 && (
        <ReviewNotice tone="warn" takeFocus actions={<>
          <Btn sm kind="danger" onClick={rejectChosen}>{chosen.length === 1 ? 'Reject it' : `Reject all ${chosen.length}`}</Btn>
          <Btn sm kind="ghost" onClick={() => setIsAsking(false)}>Cancel</Btn>
        </>}>Reject {chosen.length === 1 ? 'the selected item' : `${chosen.length} items`}? Their images are deleted. Restoring one drafts it again, which uses one AI call.</ReviewNotice>
      )}
      {tab === 'pending' && !bulk && ready.length < chosen.length && (
        <p className="helptext review__hint">{ready.length ? `${chosen.length - ready.length} of the selected items` : chosen.length === 1 ? 'The selected item' : 'The selected items'} cannot be approved yet. Open {chosen.length - ready.length === 1 ? 'it' : 'them'} to see what is missing.</p>
      )}

      {notice && (
        <ReviewNotice key={notice.key} tone={notice.tone} lines={notice.lines} takeFocus onClose={() => setNotice(null)}
          actions={notice.openId && (tab !== 'pending' || openId !== notice.openId)
            ? <Btn sm onClick={() => openItem(notice.openId)}>Open it</Btn> : null}>
          {notice.projectId ? (
            <>
              <b>{notice.isUpdate ? 'The update is in your draft.' : 'Added to your draft.'}</b>{' '}
              {otherChanges
                ? `Publishing now would also send ${otherChanges} other ${otherChanges === 1 ? 'change' : 'changes'}.`
                : 'Publishing now would send nothing else.'}
            </>
          ) : notice.text}
        </ReviewNotice>
      )}

      <div role="tabpanel" id="review-panel" aria-labelledby={'review-tab-' + tab}>
        {tab === 'rejected' && items && items.length > 0 && <p className="helptext review__hint">The images of a rejected item are deleted. Restoring drafts it again, which uses one AI call and can take a few minutes.</p>}
        {items === undefined && <ReviewBusy>Loading…</ReviewBusy>}
        {items === null && <ReviewNotice tone="error" actions={<Btn sm icon="reset" onClick={retry}>Try again</Btn>}>The list could not be loaded.</ReviewNotice>}
        {items && items.length === 0 && <div className="empty">{tabInfo.empty}</div>}
        {items && items.map({ pending: renderPending, approved: renderApproved, rejected: renderRejected }[tab])}
      </div>
    </div>
  );
}

window.ADMIN_REVIEW = {
  ReviewPage, useReviewItems, reviewCall,
  ReviewBadge, ReviewBusy, ReviewLink, ReviewNotice, // also used by the Workflows page
};
