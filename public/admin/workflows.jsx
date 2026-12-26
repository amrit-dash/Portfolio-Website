/* global React */
/* =====================================================
   amrit.os ADMIN — Workflows: GitHub accounts, links and scheduled workflows
   -----------------------------------------------------
   Workflows put new GitHub repositories into Review. The server does every change; what is
   shown comes from the Firestore documents, so it is right after a reload and when an
   answer is lost. What can be worked out without React is in workflows-logic.js.

   Names and messages of runs and accounts can come from GitHub: render them as text only.
   ===================================================== */
const { useState: useWfState, useEffect: useWfEffect, useRef: useWfRef } = React;

const WORKFLOWS_TICK_MS = 10e3; // how often the page looks at the clock
const WORKFLOWS_START_MS = 60e3; // how long a started run may take to appear
const GITHUB_APPS_URL = 'https://github.com/settings/applications';

/* `items` is undefined while loading and null when they cannot be read. */
function useWorkflowDocs(listen, id) {
  const [state, setState] = useWfState({});
  const [attempt, setAttempt] = useWfState(0);
  useWfEffect(() => {
    setState({});
    return listen((items) => setState({ items }));
  }, [id, attempt]);
  return { items: state.items, retry: () => setAttempt((n) => n + 1) };
}

function useWorkflowClock(ms) {
  const [, redraw] = useWfState(0);
  useWfEffect(() => {
    const timer = setInterval(() => redraw((n) => n + 1), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return Date.now();
}

/* ---------- GitHub accounts ---------- */

function WorkflowsCode({ flow }) {
  const { Btn } = window.ADMIN_UI;
  const { ReviewBusy } = window.ADMIN_REVIEW;
  const L = window.WORKFLOWS_LOGIC;
  const [copied, setCopied] = useWfState('');
  const ref = useWfRef(null);
  useWorkflowClock(1000);
  useWfEffect(() => { ref.current.focus(); }, []);
  const copy = async () => {
    try { await navigator.clipboard.writeText(flow.userCode); setCopied('Copied.'); }
    catch (e) { setCopied('Copying did not work. Select the code and copy it.'); }
  };
  return (
    <div className="workflows__code" role="group" aria-label="Sign in with GitHub" tabIndex={-1} ref={ref}>
      <p>Enter this code on GitHub, signed in to the account you want to connect:</p>
      <p className="workflows__usercode">{flow.userCode}</p>
      <div className="workflows__actions">
        <Btn icon="doc" onClick={copy}>Copy code</Btn>
        {window.REVIEW_LOGIC.isHttpLink(flow.verificationUri) && <a className="btn btn--primary" href={flow.verificationUri} target="_blank" rel="noopener noreferrer">Open GitHub ↗</a>}
        <Btn kind="ghost" onClick={flow.quit}>Cancel</Btn>
        <span className="helptext" role="status">{copied}</span>
      </div>
      <p className="helptext">The code works for <b role="timer">{L.clock(flow.msLeft())}</b> more. Keep this page open until the account is connected.</p>
      <ReviewBusy>{flow.hasTrouble ? 'No answer just now. Trying again…' : 'Waiting for you to enter the code…'}</ReviewBusy>
    </div>
  );
}

function WorkflowsAccount({ account, isLocked, onSignIn, onDisconnect }) {
  const { Btn, AdminIcon } = window.ADMIN_UI;
  const { ReviewBadge, ReviewBusy, ReviewLink, ReviewNotice } = window.ADMIN_REVIEW;
  const L = window.WORKFLOWS_LOGIC;
  const [isAsking, setIsAsking] = useWfState(false);
  const [work, setWork] = useWfState(false);
  const { login, avatarUrl, kind, status } = account;
  const isWatched = kind === 'watched';
  const isEnded = !isWatched && status !== 'ok';
  const disconnect = async () => {
    setIsAsking(false);
    setWork(true);
    await onDisconnect(account);
    setWork(false);
  };
  return (
    <li className="workflows__account">
      <div className="workflows__accountrow">
        {window.REVIEW_LOGIC.isHttpLink(avatarUrl) ? <img className="minithumb" src={avatarUrl} alt="" referrerPolicy="no-referrer" /> : <span className="miniico"><AdminIcon name="github" size={15} /></span>}
        <span className="item__text">
          <span className="review__title">
            <ReviewLink href={L.githubUrl(login)}>{login}</ReviewLink>
            {isEnded && <ReviewBadge tone="warn">! Sign in again</ReviewBadge>}
          </span>
          <span className="item__sub">{isWatched ? 'Watched by name, without a sign-in' : isEnded ? 'The sign-in has ended, so workflows skip this account' : 'Signed in'}</span>
        </span>
        <span className="workflows__actions">
          {isEnded && <Btn sm kind="primary" disabled={isLocked} onClick={() => onSignIn(login)}>Sign in again</Btn>}
          <Btn sm kind="danger" disabled={work || isAsking} onClick={() => setIsAsking(true)}>{isWatched ? 'Stop watching' : 'Disconnect'}<span className="workflows__hidden"> {login}</span></Btn>
        </span>
      </div>
      {work && <ReviewBusy>Removing…</ReviewBusy>}
      {isAsking && (
        <ReviewNotice tone="warn" takeFocus actions={<>
          <Btn sm kind="danger" onClick={disconnect}>{isWatched ? 'Stop watching' : 'Disconnect'}</Btn>
          <Btn sm kind="ghost" onClick={() => setIsAsking(false)}>Cancel</Btn>
        </>}>
          {isWatched
            ? <>Workflows will not look at the repositories of {login} any more. Items in Review stay.</>
            : <>This removes only the copy of the sign-in kept here. Workflows will not look at {login} any more. To end the access itself, revoke the app at <ReviewLink href={GITHUB_APPS_URL}>github.com/settings/applications</ReviewLink>.</>}
        </ReviewNotice>
      )}
    </li>
  );
}

function WorkflowsAccounts({ accounts, retry, isSigningIn }) {
  const { Panel, Btn, Input } = window.ADMIN_UI;
  const { reviewCall, ReviewBusy, ReviewNotice } = window.ADMIN_REVIEW;
  const L = window.WORKFLOWS_LOGIC;
  const [, redraw] = useWfState(0);
  const [wanted, setWanted] = useWfState(''); // the account to sign in to again
  const [name, setName] = useWfState('');
  const [isWatching, setIsWatching] = useWfState(false);
  const [notice, setNotice] = useWfState(null);
  const flowRef = useWfRef(null);
  if (!flowRef.current) {
    flowRef.current = L.createSignIn({ call: reviewCall, onChange: () => redraw((n) => n + 1) });
    flowRef.current.quit = () => { flowRef.current.stop(); redraw((n) => n + 1); };
  }
  const flow = flowRef.current;
  isSigningIn.current = flow.state === 'starting' || flow.state === 'waiting';
  useWfEffect(() => {
    const onVisible = () => { if (!document.hidden) flow.poke(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      document.removeEventListener('visibilitychange', onVisible);
      flow.stop();
      isSigningIn.current = false;
    };
  }, []);

  const say = (text, tone) => setNotice({ key: Date.now(), text, tone });
  // One message at a time, but a sign-in under way goes on.
  const clear = () => { setNotice(null); if (!isSigningIn.current) flow.quit(); };
  const signIn = (login) => { setWanted(login || ''); setNotice(null); flow.start(); };
  const watch = async (e) => {
    e.preventDefault();
    const login = name.trim();
    if (!login || isWatching) return;
    setIsWatching(true);
    clear();
    const result = await reviewCall('githubWatch', { login });
    setIsWatching(false);
    if (result.error) return say(L.explain(result, 'watch'), 'error');
    setName('');
    say(result.account.kind === 'signed-in' ? `${result.account.login} is signed in already.` : `Watching ${result.account.login}.`);
  };
  const disconnect = async ({ login, kind }) => {
    clear();
    const result = await reviewCall('githubDisconnect', { login });
    say(result.error ? L.explain(result) : kind === 'watched' ? `${login} is not watched any more.` : `${login} is disconnected.`, result.error ? 'error' : undefined);
  };

  const again = <Btn sm onClick={() => signIn(wanted)}>{flow.state === 'failed' ? 'Try again' : 'Get a new code'}</Btn>;
  const quit = flow.quit;
  const done = flow.account && flow.account.login;
  const isOther = !!done && !!wanted && done.toLowerCase() !== wanted.toLowerCase();
  return (
    <Panel title="GitHub accounts">
      {accounts === undefined && <ReviewBusy>Loading…</ReviewBusy>}
      {accounts === null && <ReviewNotice tone="error" actions={<Btn sm icon="reset" onClick={retry}>Try again</Btn>}>The accounts could not be loaded.</ReviewNotice>}
      {accounts && accounts.length === 0 && <p className="helptext workflows__gap">No account yet. Sign in, or watch an account by name.</p>}
      {accounts && accounts.length > 0 && (
        <ul className="workflows__list workflows__gap">
          {accounts.map((account) => <WorkflowsAccount key={account.id} account={account} isLocked={isSigningIn.current} onSignIn={signIn} onDisconnect={disconnect} />)}
        </ul>
      )}

      {notice && <ReviewNotice key={notice.key} tone={notice.tone} takeFocus onClose={() => setNotice(null)}>{notice.text}</ReviewNotice>}
      {flow.state === 'starting' && <ReviewBusy>Getting a code from GitHub…</ReviewBusy>}
      {flow.state === 'waiting' && <WorkflowsCode key={flow.userCode} flow={flow} />}
      {flow.state === 'done' && (
        <ReviewNotice tone={isOther ? 'warn' : undefined} takeFocus onClose={quit}>
          {done} is connected.{isOther && ` GitHub signed you in as ${done}, so ${wanted} still needs a sign-in. Switch accounts on GitHub first, then try again.`}
        </ReviewNotice>
      )}
      {flow.state === 'expired' && <ReviewNotice tone="warn" takeFocus onClose={quit} actions={again}>The code ended before it was used. Nothing was connected.</ReviewNotice>}
      {flow.state === 'denied' && <ReviewNotice tone="warn" takeFocus onClose={quit} actions={again}>The sign-in was refused on GitHub. Nothing was connected.</ReviewNotice>}
      {flow.state === 'failed' && <ReviewNotice tone="error" takeFocus onClose={quit} actions={again}>{flow.message}</ReviewNotice>}

      {!isSigningIn.current && (
        <div className="workflows__signin">
          <Btn kind="primary" icon="github" onClick={() => signIn()}>Sign in with GitHub</Btn>
          <span className="helptext">This asks GitHub only for public information. Private repositories stay private.</span>
        </div>
      )}
      <form className="field workflows__line" onSubmit={watch}>
        <label htmlFor="workflows-watch">Or watch an account by name</label>
        <div>
          <Input id="workflows-watch" value={name} onChange={setName} disabled={isWatching} placeholder="User or organisation" autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby="workflows-watch-hint" />
          <Btn type="submit" disabled={isWatching || !name.trim()}>{isWatching ? 'Looking…' : 'Watch'}</Btn>
        </div>
        <span className="helptext" id="workflows-watch-hint">Finds the public repositories it owns, without a sign-in.</span>
      </form>
    </Panel>
  );
}

/* ---------- a pasted link ---------- */

/* `canLeave()`: whether opening Review by itself would interrupt nothing. */
function WorkflowsLink({ content, go, canLeave }) {
  const { Panel, Btn, Input } = window.ADMIN_UI;
  const { reviewCall, ReviewBusy, ReviewNotice } = window.ADMIN_REVIEW;
  const { Store } = window.ADMIN_STORE;
  const L = window.WORKFLOWS_LOGIC;
  const [url, setUrl] = useWfState('');
  const [isDrafting, setIsDrafting] = useWfState(false);
  const [answer, setAnswer] = useWfState(null); // see linkOutcome
  const isBusy = useWfRef(false);
  const isHere = useWfRef(true);
  useWfEffect(() => { isHere.current = true; return () => { isHere.current = false; }; }, []);

  const draft = async (isForced) => {
    if (isBusy.current || !url.trim()) return;
    isBusy.current = true;
    setIsDrafting(true);
    setAnswer(null);
    const result = await reviewCall('draftFromLink', { url: url.trim(), ...(isForced ? { force: true } : {}) });
    const item = result.outcome === 'known' && result.itemId ? await Store.fsLoadReviewItem(result.itemId) : null;
    isBusy.current = false;
    if (!isHere.current) return; // the owner went on; the item is in Review
    setIsDrafting(false);
    const next = L.linkOutcome(result, { isForced, itemStatus: item ? item.status : undefined, draftProjects: content.projects || [] });
    if (next.open) setUrl('');
    if (next.open && canLeave()) go('review', next.open); else setAnswer(next);
  };
  const close = () => setAnswer(null);

  return (
    <Panel title="Add one repository">
      <form className="field workflows__line" onSubmit={(e) => { e.preventDefault(); draft(false); }}>
        <label htmlFor="workflows-link">GitHub link</label>
        <div>
          <Input id="workflows-link" value={url} onChange={setUrl} disabled={isDrafting} inputMode="url" placeholder="https://github.com/owner/repository" autoComplete="off" autoCapitalize="none" spellCheck={false} aria-describedby="workflows-link-hint" />
          <Btn type="submit" kind="primary" disabled={isDrafting || !url.trim()}>{isDrafting ? 'Drafting…' : 'Draft project'}</Btn>
        </div>
        <span className="helptext" id="workflows-link-hint">Drafts a project and puts it into Review. Uses one AI call.</span>
      </form>
      {isDrafting && <ReviewBusy>Reading the repository and drafting. This can take about 4 minutes. You can leave this page: the project then waits in Review.</ReviewBusy>}
      {answer && answer.open && (
        <ReviewNotice takeFocus onClose={close} actions={<Btn sm onClick={() => go('review', answer.open)}>Open it</Btn>}>
          {answer.isNew ? 'The project is drafted and waits in Review.' : 'This repository is in Review already.'}
        </ReviewNotice>
      )}
      {answer && answer.ask && (
        <ReviewNotice tone="warn" takeFocus actions={<>
          <Btn sm onClick={() => draft(true)}>Draft it again</Btn>
          <Btn sm kind="ghost" onClick={close}>Cancel</Btn>
        </>}>{answer.ask} Draft it again? This uses one AI call and can take a few minutes.</ReviewNotice>
      )}
      {answer && answer.text && (
        <ReviewNotice tone="warn" takeFocus onClose={close} actions={answer.projectId ? <Btn sm onClick={() => go('projects')}>Open Projects</Btn> : null}>{answer.text}</ReviewNotice>
      )}
    </Panel>
  );
}

/* ---------- the form of a workflow ---------- */

function WorkflowField({ id, label, hint, problem, children }) {
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {children}
      {hint && <span className="helptext" id={id + '-hint'}>{hint}</span>}
      {problem && <span className="workflows__problem" id={id + '-problem'}>{problem}</span>}
    </div>
  );
}
// For the control inside a WorkflowField.
const workflowAria = (id, hint, problem) => ({
  id, 'aria-invalid': problem ? true : undefined,
  'aria-describedby': [hint && id + '-hint', problem && id + '-problem'].filter(Boolean).join(' ') || undefined,
});

function WorkflowCheck({ type = 'checkbox', name, isOn, onChange, children }) {
  return (
    <label className="workflows__check">
      <input type={type} name={name} checked={isOn} onChange={onChange} />
      <span>{children}</span>
    </label>
  );
}

function WorkflowGroup({ label, problem, children }) {
  return (
    <fieldset className="field workflows__group">
      <legend>{label}</legend>
      {children}
      {problem && <span className="workflows__problem">{problem}</span>}
    </fieldset>
  );
}

const toggleIn = (list, value) => (list.includes(value) ? list.filter((one) => one !== value) : [...list, value]);

function WorkflowAccountsField({ id, value, accounts, problem, onChange }) {
  const L = window.WORKFLOWS_LOGIC;
  const connected = (accounts || []).map((account) => account.id);
  const isAll = value === 'all';
  const names = isAll ? [] : [...new Set([...connected, ...value])];
  return (
    <WorkflowGroup label={L.SETTING_LABELS.accounts} problem={problem}>
      <WorkflowCheck type="radio" name={id} isOn={isAll} onChange={() => onChange('all')}>All connected accounts, also those you add later</WorkflowCheck>
      <WorkflowCheck type="radio" name={id} isOn={!isAll} onChange={() => onChange(connected)}>Only these:</WorkflowCheck>
      {!isAll && (
        <div className="workflows__indent">
          {names.map((name) => (
            <WorkflowCheck key={name} isOn={value.includes(name)} onChange={() => onChange(toggleIn(value, name))}>
              {name}{accounts && !connected.includes(name) ? ' (not connected)' : ''}
            </WorkflowCheck>
          ))}
          {!names.length && <span className="helptext">No account is connected.</span>}
        </div>
      )}
    </WorkflowGroup>
  );
}

/* The settings of one step. `problemOf(setting)` gives what is wrong with one, or undefined. */
function WorkflowStepFields({ id, type, params, accounts, problemOf, onEdit }) {
  const { Input, TextArea } = window.ADMIN_UI;
  const L = window.WORKFLOWS_LOGIC;
  const text = (name, hint, more = {}) => (
    <WorkflowField id={`${id}-${name}`} label={L.SETTING_LABELS[name]} hint={hint} problem={problemOf(name)}>
      <Input {...workflowAria(`${id}-${name}`, hint, problemOf(name))} value={params[name]} onChange={(value) => onEdit({ [name]: value })} {...more} />
    </WorkflowField>
  );
  if (type === 'github.findRepos') {
    return (
      <>
        <WorkflowAccountsField id={id + '-accounts'} value={params.accounts} accounts={accounts} problem={problemOf('accounts')} onChange={(value) => onEdit({ accounts: value })} />
        <WorkflowGroup label={L.SETTING_LABELS.relationship} problem={problemOf('relationship')}>
          {L.RELATIONSHIPS.map(({ value, label }) => (
            <WorkflowCheck key={value} isOn={params.relationship.includes(value)} onChange={() => onEdit({ relationship: toggleIn(params.relationship, value) })}>{label}</WorkflowCheck>
          ))}
          <span className="helptext">For a watched account, all repositories it owns count.</span>
        </WorkflowGroup>
        <WorkflowGroup label="Also include">
          <WorkflowCheck isOn={params.forks} onChange={() => onEdit({ forks: !params.forks })}>Forks (copies of other people's repositories)</WorkflowCheck>
          <WorkflowCheck isOn={params.archived} onChange={() => onEdit({ archived: !params.archived })}>Archived repositories</WorkflowCheck>
        </WorkflowGroup>
        <div className="grid2">
          {text('nameContains', 'Leave empty for any name.')}
          {text('pushedWithinDays', 'A number of days. Leave empty for any time.', { inputMode: 'numeric' })}
        </div>
        {text('topics', 'GitHub topics with commas between them. One match is enough. Leave empty for any.', { autoCapitalize: 'none' })}
      </>
    );
  }
  if (type === 'images.collect') {
    return (
      <WorkflowField id={id + '-max'} label={L.SETTING_LABELS.maxCandidates}>
        <select className="sel" id={id + '-max'} value={params.maxCandidates} onChange={(e) => onEdit({ maxCandidates: e.target.value })}>
          {Array.from({ length: L.MAX.images }, (_, i) => String(i + 1)).map((number) => <option key={number}>{number}</option>)}
        </select>
      </WorkflowField>
    );
  }
  if (type === 'ai.draftProject') {
    const hint = `Optional. For example: keep it to two sentences. ${params.guidance.trim().length} of ${L.MAX.guidance} characters.`;
    return (
      <WorkflowField id={id + '-guidance'} label={L.SETTING_LABELS.guidance} hint={hint} problem={problemOf('guidance')}>
        <TextArea {...workflowAria(id + '-guidance', hint, problemOf('guidance'))} value={params.guidance} onChange={(guidance) => onEdit({ guidance })} />
      </WorkflowField>
    );
  }
  return null;
}

/* An opened workflow. `workflow` is the stored one, or a copy to make a new one of.
   `isNew`: not stored yet. `isGone`: deleted elsewhere while it was edited. `asking` is set
   when something else should happen, but there are unsaved edits. The page holds `form`, so
   edits outlive a workflow that disappears from the list. */
function WorkflowEditor({ id, workflow, form, isNew, isGone, accounts, asking, onAnswer, onSaved, onClose, onDelete }) {
  const { Btn, Input } = window.ADMIN_UI;
  const { reviewCall, ReviewNotice } = window.ADMIN_REVIEW;
  const L = window.WORKFLOWS_LOGIC;
  const [problem, setProblem] = useWfState(null);
  const [isSaved, setIsSaved] = useWfState(false);
  useWfEffect(() => { if (!isNew) form.receive(workflow); }, [workflow]);

  const { values, problems, isSaving } = form;
  const isUnstored = isNew || isGone;
  const hasProblems = Object.keys(problems).length > 0;
  const edit = (changes) => { setIsSaved(false); form.edit(changes); };
  const save = async () => {
    setProblem(null);
    const result = await form.save((ready) => reviewCall('saveWorkflow', { ...(isUnstored ? {} : { id }), workflow: ready }));
    if (!result.ok) {
      if (result.error) setProblem({ text: result.error === 'unreachable' ? 'The server did not answer, so it is not sure that this was saved. Check your connection, then save again.' : L.explain(result), lines: L.errorLines(result) });
      return false;
    }
    setIsSaved(true);
    onSaved(result.id);
    return true;
  };
  const saveLabel = isGone ? 'Save as a new workflow' : isNew ? 'Create workflow' : 'Save';
  const field = (name) => `workflow-${id}-${name}`;

  return (
    <div className="item__bd review__item">
      {isGone && <ReviewNotice tone="warn">This workflow was deleted somewhere else. Your edits are still here. Save them as a new workflow, or close this.</ReviewNotice>}
      {form.isChangedElsewhere && !isUnstored && (
        <ReviewNotice tone="warn" actions={<Btn sm onClick={() => form.dropEdits()}>Drop my edits and show it</Btn>}>
          The stored settings were changed somewhere else while you were editing. Your edits are kept. Saving replaces the other version.
        </ReviewNotice>
      )}
      <form onSubmit={(e) => { e.preventDefault(); save(); }}>
        <div inert={isSaving ? '' : undefined} className="workflows__form" data-locked={isSaving}>
          <WorkflowField id={field('name')} label="Name" problem={problems.name}>
            <Input {...workflowAria(field('name'), '', problems.name)} value={values.name} onChange={(name) => edit({ name })} />
          </WorkflowField>
          <div className="row">
            <WorkflowField id={field('kind')} label="Runs">
              <select className="sel" id={field('kind')} value={values.kind} onChange={(e) => edit({ kind: e.target.value })}>
                <option value="daily">Every day</option>
                <option value="weekly">Every week</option>
              </select>
            </WorkflowField>
            {values.kind === 'weekly' && (
              <WorkflowField id={field('weekday')} label="On">
                <select className="sel" id={field('weekday')} value={values.weekday} onChange={(e) => edit({ weekday: Number(e.target.value) })}>
                  {L.WEEKDAYS.map((day, i) => <option key={day} value={i}>{day}</option>)}
                </select>
              </WorkflowField>
            )}
            <WorkflowField id={field('hour')} label="At (India time)">
              <select className="sel" id={field('hour')} value={values.hour} onChange={(e) => edit({ hour: Number(e.target.value) })}>
                {Array.from({ length: 24 }, (_, hour) => <option key={hour} value={hour}>{L.hourText(hour)}</option>)}
              </select>
            </WorkflowField>
          </div>
          <div className="review__lbl">What it does, in this order</div>
          <ol className="workflows__steps">
            {values.steps.map((step, i) => {
              const { title, text } = L.STEPS[step.type] || { title: 'Another step', text: 'This page cannot show the settings of this step. They are kept.' };
              return (
                <li key={i}>
                  <div className="workflows__steptitle">{title}</div>
                  <p className="helptext workflows__gap">{text}</p>
                  <WorkflowStepFields id={field('step' + i)} type={step.type} params={step.params} accounts={accounts}
                    problemOf={(name) => problems[`${i}.${name}`]} onEdit={(changes) => { setIsSaved(false); form.editStep(i, changes); }} />
                </li>
              );
            })}
          </ol>
        </div>

        {problem && <ReviewNotice tone="error" lines={problem.lines} takeFocus>{problem.text}</ReviewNotice>}
        {asking && form.isEdited ? (
          <ReviewNotice key={asking.key} tone="warn" takeFocus actions={<>
            <Btn sm kind="primary" disabled={isSaving || hasProblems} onClick={async () => { if (await save()) onAnswer(true); }}>Save</Btn>
            <Btn sm kind="danger" disabled={isSaving} onClick={() => { form.dropEdits(); onAnswer(true); }}>Drop my edits</Btn>
            <Btn sm kind="ghost" disabled={isSaving} onClick={() => onAnswer(false)}>Keep editing</Btn>
          </>}>Your edits to this workflow are not saved.{hasProblems ? ' Correct the marked fields to save them.' : ''}</ReviewNotice>
        ) : (
          <div className="review__actions">
            <Btn type="submit" kind="primary" icon="save" disabled={isSaving || hasProblems || (!isUnstored && !form.isEdited)}>{saveLabel}</Btn>
            {form.isEdited && !isUnstored && <Btn kind="ghost" disabled={isSaving} onClick={() => form.dropEdits()}>Drop my edits</Btn>}
            {isUnstored && <Btn kind="ghost" disabled={isSaving} onClick={onClose}>Cancel</Btn>}
            {onDelete && <Btn kind="danger" icon="trash" disabled={isSaving} onClick={onDelete}>Delete</Btn>}
            <span className="review__save" role="status">
              {isSaving ? 'Saving…' : hasProblems ? 'Correct the marked fields first.' : form.isEdited ? 'Not saved yet' : isSaved ? 'Saved' : ''}
            </span>
          </div>
        )}
      </form>
    </div>
  );
}

/* ---------- runs ---------- */

const RUN_WORDS = { running: 'Running', crashed: '! Stopped early', ok: 'Done', problem: '! Had a problem' };
const RUN_TONES = { crashed: 'danger', problem: 'warn' };
const CRASHED_TEXT = 'The run stopped before it was done. What it did not get to is tried in the next one.';

function WorkflowRun({ run, workflow, now }) {
  const { ReviewBadge, ReviewLink } = window.ADMIN_REVIEW;
  const L = window.WORKFLOWS_LOGIC;
  const state = L.runState(run, workflow, now);
  const failed = run.failed || [];
  return (
    <li className="workflows__run">
      <div className="review__title">
        <span>{L.indiaTime(run.startedAt, now)}</span>
        <ReviewBadge tone={RUN_TONES[state]}>{RUN_WORDS[state]}</ReviewBadge>
        <span className="item__sub">{run.trigger === 'manual' ? 'started by you' : 'by schedule'}</span>
      </div>
      <p>{state === 'crashed' ? CRASHED_TEXT : state === 'running' ? 'Not finished yet.' : run.summary}</p>
      {run.finishedAt !== null && run.found > 0 && (
        <p className="helptext">{[[run.found, 'found'], [run.known, 'known already'], [run.created, 'sent to Review'], [failed.length, 'failed'], [run.left, 'left']].map(([number, word]) => `${number} ${word}`).join(' · ')}</p>
      )}
      {failed.length > 0 && (
        <ul className="review__lines">
          {failed.map(({ repo, message }, i) => <li key={i}><ReviewLink href={L.githubUrl(repo)}>{repo}</ReviewLink>: {message}</li>)}
        </ul>
      )}
    </li>
  );
}

function WorkflowRuns({ workflow, now }) {
  const { Btn } = window.ADMIN_UI;
  const { ReviewBusy, ReviewNotice } = window.ADMIN_REVIEW;
  const { items: runs, retry } = useWorkflowDocs((cb) => window.ADMIN_STORE.Store.listenWorkflowRuns(workflow.id, cb), workflow.id);
  return (
    <div className="item__bd review__item">
      <h4 className="review__lbl">Last 10 runs</h4>
      {runs === undefined && <ReviewBusy>Loading…</ReviewBusy>}
      {runs === null && <ReviewNotice tone="error" actions={<Btn sm icon="reset" onClick={retry}>Try again</Btn>}>The runs could not be loaded.</ReviewNotice>}
      {runs && !runs.length && <p className="helptext">No runs yet.</p>}
      {runs && runs.length > 0 && <ul className="workflows__list">{runs.map((run) => <WorkflowRun key={run.id} run={run} workflow={workflow} now={now} />)}</ul>}
    </div>
  );
}

/* ---------- one workflow in the list ---------- */

function WorkflowStatus({ workflow, isStarting, now }) {
  const { ReviewBadge } = window.ADMIN_REVIEW;
  const L = window.WORKFLOWS_LOGIC;
  const state = L.workflowState(workflow, now);
  const { lastRun } = workflow;
  return (
    <div className="workflows__status" role="status">
      {isStarting || state === 'running'
        ? <span className="workflows__running"><span className="inboxrun__spin" aria-hidden="true" /> {isStarting ? 'Starting…' : 'Running now. This can take up to 9 minutes. You can leave this page.'}</span>
        : state === 'never' ? <span>It has not run yet.</span>
          : state === 'crashed' ? <span><ReviewBadge tone={RUN_TONES.crashed}>{RUN_WORDS.crashed}</ReviewBadge> {CRASHED_TEXT}</span>
            : <span>{state === 'problem' && <ReviewBadge tone={RUN_TONES.problem}>{RUN_WORDS.problem}</ReviewBadge>} Last run {lastRun.at ? L.indiaTime(lastRun.at, now) : ''}: {lastRun.summary}</span>}
    </div>
  );
}

function WorkflowRow({ workflow, now, isOpen, blocker, runBlocker, isStarting, isSwitching, problem, onCloseProblem, onOpen, onSwitch, onRun, children }) {
  const { AdminIcon, Btn } = window.ADMIN_UI;
  const { ReviewNotice } = window.ADMIN_REVIEW;
  const L = window.WORKFLOWS_LOGIC;
  const { id, name, enabled, schedule } = workflow;
  const isRunning = L.workflowState(workflow, now) === 'running';
  return (
    <div className="item">
      <div className="item__hd workflows__row">
        <button type="button" className="review__open" aria-expanded={isOpen} onClick={onOpen}>
          <span className="chev" data-open={isOpen}><AdminIcon name="chev" size={16} /></span>
          <span className="item__text">
            <span className="review__title">{name}</span>
            <span className="item__sub">{L.describeSchedule(schedule)} · {L.describeNext(workflow, now)}</span>
          </span>
        </button>
        <span className="workflows__actions">
          <span className="workflows__switch">
            <span aria-hidden="true">{enabled ? 'On' : 'Off'}</span>
            <button type="button" className="tog" role="switch" aria-checked={!!enabled} data-on={!!enabled} disabled={isSwitching || !!blocker}
              aria-label={'Run by schedule: ' + name} aria-describedby={blocker ? `workflow-${id}-blocker` : undefined} onClick={() => onSwitch(!enabled)}><i /></button>
          </span>
          <Btn sm icon="play" disabled={isRunning || isStarting || !!runBlocker} onClick={onRun}>Run now<span className="workflows__hidden">: {name}</span></Btn>
        </span>
      </div>
      <div className="workflows__under">
        {blocker && <p className="workflows__reason" id={`workflow-${id}-blocker`}>{blocker}</p>}
        {runBlocker && <p className="workflows__reason">{runBlocker}</p>}
        <WorkflowStatus workflow={workflow} isStarting={isStarting} now={now} />
        {problem && <ReviewNotice tone="error" lines={problem.lines} takeFocus onClose={onCloseProblem}>{problem.text}</ReviewNotice>}
      </div>
      {children}
    </div>
  );
}

/* ---------- page ---------- */

// Changes as soon as a run starts or ends.
const runMark = ({ leaseId, lastRun }) => `${leaseId || ''}|${(lastRun && lastRun.runId) || ''}`;

/* `leaveGuard`: see app.jsx. */
function WorkflowsPage({ content, go, leaveGuard }) {
  const { PageHead, Panel, Btn } = window.ADMIN_UI;
  const { reviewCall, ReviewBusy, ReviewNotice } = window.ADMIN_REVIEW;
  const { Store } = window.ADMIN_STORE;
  const L = window.WORKFLOWS_LOGIC;
  const now = useWorkflowClock(WORKFLOWS_TICK_MS);
  const { items: workflows, retry } = useWorkflowDocs((cb) => Store.listenWorkflows(cb), 'all');
  const { items: accounts, retry: retryAccounts } = useWorkflowDocs((cb) => Store.listenGithubAccounts(cb), 'all');
  const [isUnprepared, setIsUnprepared] = useWfState(false);
  const [openId, setOpenId] = useWfState(null); // a workflow ID, or 'new-<n>' for a copy
  const [copy, setCopy] = useWfState(null);
  const [isChoosing, setIsChoosing] = useWfState(false);
  const [asking, setAsking] = useWfState(null); // { then, key }: waits for the unsaved edits
  const [deleting, setDeleting] = useWfState(null); // the workflow the owner is asked about
  const [starting, setStarting] = useWfState({}); // workflow ID -> runMark when it was started
  const [switching, setSwitching] = useWfState({}); // workflow ID -> true
  const [problems, setProblems] = useWfState({}); // workflow ID -> { text, lines }
  const [notice, setNotice] = useWfState(null);
  const [, redraw] = useWfState(0);
  const openForm = useWfRef(null); // { id, form } of the open workflow
  const isSigningIn = useWfRef(false);
  const latest = useWfRef([]);
  latest.current = workflows || [];

  const prepare = async () => {
    setIsUnprepared(false);
    const result = await reviewCall('prepareWorkflows');
    if (result.error) setIsUnprepared(true);
  };
  useWfEffect(() => { prepare(); }, []);

  /* ----- unsaved edits ----- */
  const isEdited = () => !!openForm.current && openForm.current.form.isEdited;
  // -> true when the owner is asked first
  const leaveForm = (then) => {
    if (!isEdited()) { then(); return false; }
    setAsking({ then, key: Date.now() });
    return true;
  };
  const answerLeave = (isLeaving) => {
    const { then } = asking;
    setAsking(null);
    if (isLeaving) then();
  };
  useWfEffect(() => {
    leaveGuard.current = (then) => isEdited() && leaveForm(then);
    const onUnload = (e) => { if (isEdited()) { e.preventDefault(); e.returnValue = ''; } };
    window.addEventListener('beforeunload', onUnload);
    return () => { leaveGuard.current = null; window.removeEventListener('beforeunload', onUnload); };
  }, []);

  const open = (id) => leaveForm(() => { setOpenId(id); setDeleting(null); setCopy(null); setNotice(null); });
  const startCopy = (source) => leaveForm(() => {
    setIsChoosing(false);
    setDeleting(null);
    setNotice(null);
    setCopy(L.copyOf(source));
    setOpenId('new-' + Date.now());
  });

  /* ----- actions on one workflow ----- */
  const setProblem = (id, result, context) => setProblems((all) => ({ ...all, [id]: result && { text: L.explain(result, context), lines: L.errorLines(result) } }));

  const run = async (workflow) => {
    const { id } = workflow;
    const mark = runMark(workflow);
    const isStill = () => { // nothing was heard of the run
      const stored = latest.current.find((one) => one.id === id);
      return !!stored && runMark(stored) === mark;
    };
    setProblem(id, null);
    setStarting((all) => ({ ...all, [id]: mark }));
    const end = () => setStarting((all) => (all[id] === mark ? { ...all, [id]: undefined } : all));
    // The answer comes when the run ends, or never when the connection is lost.
    const timer = setTimeout(() => { if (isStill()) { end(); setProblem(id, { error: 'unreachable' }, 'run'); } }, WORKFLOWS_START_MS);
    const result = await reviewCall('runWorkflow', { id });
    clearTimeout(timer);
    end();
    // Once the run was seen, its documents tell how it goes, better than a lost answer.
    if (result.error && isStill()) setProblem(id, result, 'run');
  };

  const flip = async ({ id }, enabled) => {
    setProblem(id, null);
    setSwitching((all) => ({ ...all, [id]: true }));
    const result = await reviewCall('setWorkflowEnabled', { id, enabled });
    setSwitching((all) => ({ ...all, [id]: false }));
    if (result.error) setProblem(id, result);
  };

  const remove = async ({ id, name }) => {
    setDeleting({ id, isWorking: true });
    const result = await reviewCall('deleteWorkflow', { id });
    setDeleting(null);
    if (result.error && result.error !== 'workflow-not-found') return setProblem(id, result);
    if (openForm.current && openForm.current.id === id) {
      openForm.current.form.dropEdits();
      setOpenId(null);
    }
    setNotice({ key: Date.now(), text: `"${name}" is deleted. What it put into Review stays there.` });
  };

  /* ----- what to show ----- */
  // An open workflow that is deleted elsewhere stays while it has unsaved edits.
  const lastOpen = useWfRef(null);
  const stored = latest.current.find(({ id }) => id === openId);
  if (stored) lastOpen.current = stored;
  const isGone = !!workflows && !!openId && !stored && !!lastOpen.current && lastOpen.current.id === openId;
  const source = copy || stored;
  if (!openId) openForm.current = null;
  else if (source && !(openForm.current && openForm.current.id === openId)) {
    openForm.current = { id: openId, form: L.createWorkflowForm({ workflow: source, onChange: () => redraw((n) => n + 1) }) };
  }
  useWfEffect(() => { if (isGone && !isEdited()) setOpenId(null); }, [isGone]);

  const editor = (workflow, more) => (
    <WorkflowEditor key={openId} id={openId} workflow={workflow} form={openForm.current.form} accounts={accounts} asking={asking} onAnswer={answerLeave}
      onSaved={() => setAsking(null)} onClose={() => open(null)} {...more} />
  );
  // A workflow that was not stored before is shown as the stored one from now on.
  const becomeStored = (id) => {
    setAsking(null);
    setCopy(null);
    lastOpen.current = null;
    setOpenId(id);
    setNotice({ key: Date.now(), text: 'The workflow is created. It is switched off until you switch it on.' });
  };
  const templates = latest.current.filter(({ createdBy }) => createdBy === 'system');

  return (
    <div className="canvas--narrow review workflows">
      <PageHead eyebrow="/WORKFLOWS" title="Workflows">Workflows look for new GitHub repositories and put drafted projects into Review. All times are India time.</PageHead>

      <WorkflowsAccounts accounts={accounts} retry={retryAccounts} isSigningIn={isSigningIn} />
      <WorkflowsLink content={content} go={go} canLeave={() => !isEdited() && !isSigningIn.current} />

      <Panel title="Scheduled workflows" actions={templates.length > 0 && <Btn sm icon="plus" onClick={() => setIsChoosing(!isChoosing)}>New workflow</Btn>}>
        {notice && <ReviewNotice key={notice.key} takeFocus onClose={() => setNotice(null)}>{notice.text}</ReviewNotice>}
        {isChoosing && (
          <ReviewNotice takeFocus onClose={() => setIsChoosing(false)}
            actions={templates.map((one) => <Btn sm key={one.id} onClick={() => startCopy(one)}>{one.name}</Btn>)}>
            Start with a copy of:
          </ReviewNotice>
        )}
        {copy && (
          <div className="item">
            <div className="item__hd"><span className="review__title">New workflow</span></div>
            {editor(copy, { isNew: true, onSaved: becomeStored })}
          </div>
        )}
        {isUnprepared && templates.length < 2 && workflows !== undefined && (
          <ReviewNotice tone="error" actions={<Btn sm icon="reset" onClick={prepare}>Try again</Btn>}>The ready-made workflows could not be set up. Check your connection, then try again.</ReviewNotice>
        )}
        {workflows === null && <ReviewNotice tone="error" actions={<Btn sm icon="reset" onClick={retry}>Try again</Btn>}>The workflows could not be loaded.</ReviewNotice>}
        {(workflows === undefined || (workflows && !workflows.length && !isUnprepared)) && <ReviewBusy>Loading…</ReviewBusy>}
        {isGone && isEdited() && (
          <div className="item">
            <div className="item__hd"><span className="review__title">{lastOpen.current.name}</span></div>
            {editor(lastOpen.current, { isGone: true, onSaved: becomeStored })}
          </div>
        )}
        {latest.current.map((workflow) => {
          const { id, name } = workflow;
          const isOpen = openId === id;
          return (
            <WorkflowRow key={id} workflow={workflow} now={now} isOpen={isOpen}
              blocker={L.switchBlocker(workflow, accounts)}
              runBlocker={isOpen && isEdited() ? 'Save or drop your edits before you run it: a run uses the saved settings.' : ''}
              isStarting={starting[id] === runMark(workflow)} isSwitching={!!switching[id]} problem={problems[id]} onCloseProblem={() => setProblem(id, null)}
              onOpen={() => open(isOpen ? null : id)} onSwitch={(enabled) => flip(workflow, enabled)} onRun={() => run(workflow)}>
              {isOpen && (
                <>
                  {editor(workflow, { onDelete: workflow.createdBy === 'system' ? null : () => setDeleting({ id }) })}
                  {deleting && deleting.id === id && (
                    <div className="workflows__under">
                      {deleting.isWorking ? <ReviewBusy>Deleting…</ReviewBusy> : (
                        <ReviewNotice tone="warn" takeFocus actions={<>
                          <Btn sm kind="danger" onClick={() => remove(workflow)}>Delete it</Btn>
                          <Btn sm kind="ghost" onClick={() => setDeleting(null)}>Cancel</Btn>
                        </>}>Delete "{name}"? This cannot be undone. What it put into Review stays there.</ReviewNotice>
                      )}
                    </div>
                  )}
                  <WorkflowRuns workflow={workflow} now={now} />
                </>
              )}
            </WorkflowRow>
          );
        })}
      </Panel>
    </div>
  );
}

window.ADMIN_WORKFLOWS = { WorkflowsPage };
