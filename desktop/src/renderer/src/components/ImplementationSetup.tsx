import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { ImplementationConfigInput, ImplementationPreflight, PipelineView } from '../../../shared/ipc';
import { t } from '../i18n/pt-BR';
import { COMMANDS, canStart, commandsToSend, initialCommands, scopeChoices, type CommandKey } from '../lib/implementation';

const errorText = (err: unknown) => String((err as Error)?.message ?? err).replace(/^Error invoking remote method '[^']*': (Error: )?/, '');
const MARK: Record<string, string> = { ok: '✓', warn: '!', fail: '✗' };

/**
 * Gate 4: the user asked to implement the backlog, and stage 5 waits for its configuration. The preconditions the skill states
 * (checked in the project, again when asked), the commands found in the repository (a missing one is typed in, never guessed),
 * and the user's three choices: scope, commits and branch. "Iniciar implementação" records them in the user's name and starts
 * the skill; "Cancelar" forgets the request.
 */
export function ImplementationSetup({ view, sessionId, project, by, onChanged, onStarted }: { view: PipelineView; sessionId: string; project: string; by: string; onChanged: () => Promise<void> | void; onStarted: () => void }) {
  const titleId = useId();
  const impl = view.state?.implementation;
  const previous = impl?.config;
  const choices = scopeChoices(view);
  const [preflight, setPreflight] = useState<ImplementationPreflight>();
  const [checking, setChecking] = useState(false);
  const [commands, setCommands] = useState<Record<CommandKey, string>>(() => initialCommands(undefined, previous?.commands));
  // Once the user types a command, a new check no longer overwrites what they typed.
  const touched = useRef(false);
  const [scope, setScope] = useState<ImplementationConfigInput['scope']>(previous?.scope ?? (choices.slice ? 'slice' : 'backlog'));
  const [taskTarget, setTaskTarget] = useState(previous?.scope === 'task' ? previous.target ?? '' : (choices.tasks.find((x) => x.target === choices.next?.task)?.target ?? choices.tasks[0]?.target ?? ''));
  const [specTarget, setSpecTarget] = useState(previous?.scope === 'spec' ? previous.target ?? '' : (choices.next?.spec ?? choices.specs[0]?.target ?? ''));
  const [commits, setCommits] = useState(previous?.commits ?? false);
  const [branching, setBranching] = useState<ImplementationConfigInput['branching']>(previous?.branching ?? 'current');
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string>();
  const skill = view.flow?.implementation?.skill ?? 'tasks-to-implementation';
  const artifact = view.flow?.implementation?.artifact ?? 'docs/implementation/PROGRESS.md';

  const check = useCallback(async () => {
    setChecking(true);
    try {
      const r = await window.alia.request('pipeline.implementation.preflight', { projectPath: project });
      setPreflight(r);
      // What was found fills the fields the user has not typed in yet.
      if (!touched.current) setCommands(initialCommands(r, previous?.commands));
    } catch (err) {
      setError(t.run.impl.failed(errorText(err)));
    } finally {
      setChecking(false);
    }
  }, [project, previous?.commands]);

  // Once when the screen opens; "Checar de novo" asks again.
  useEffect(() => {
    void check();
  }, [project]); // eslint-disable-line react-hooks/exhaustive-deps

  const repo = preflight?.git.repo ?? true;
  const target = scope === 'slice' ? choices.slice?.target : scope === 'task' ? taskTarget : scope === 'spec' ? specTarget : undefined;
  const config: ImplementationConfigInput = { scope, ...(target ? { target } : {}), commits: repo && commits, branching: repo ? branching : 'current', commands: commandsToSend(commands) };
  const ready = canStart(preflight, choices, config);
  const missing = COMMANDS.filter((k) => !preflight?.detected.commands[k]).length;

  const run = async (action: () => Promise<void>) => {
    setWorking(true);
    setError(undefined);
    try {
      await action();
    } catch (err) {
      setError(t.run.impl.failed(errorText(err)));
    } finally {
      setWorking(false);
    }
  };

  const start = () =>
    run(async () => {
      await window.alia.request('pipeline.implementation.start', { sessionId, config, by });
      onStarted();
      await onChanged();
    });

  const cancel = () =>
    run(async () => {
      await window.alia.request('pipeline.implementation.cancel', { sessionId });
      await onChanged();
    });

  const radio = (name: string, checked: boolean, onChange: () => void, label: string, hint: string | undefined, disabled = false, extra?: ReactNode) => (
    <label className={`option ${checked ? 'selected' : ''} ${disabled ? 'disabled' : ''}`}>
      <input type="radio" name={name} checked={checked} disabled={disabled} onChange={onChange} />
      <span>
        <strong>{label}</strong>
        {hint && <span className="hint">{hint}</span>}
        {extra}
      </span>
    </label>
  );

  return (
    <section className="stage-panel impl-setup" aria-labelledby={titleId} aria-busy={working || checking} data-testid="impl-setup">
      <p className="lead">
        {t.run.impl.requested(impl?.requestedBy && impl.requestedBy !== by ? impl.requestedBy : undefined)} {t.run.impl.intro(skill)}
      </p>

      <div className="card impl-pre" data-testid="impl-preconditions">
        <div className="row">
          <h3 className="grow">{t.run.impl.preconditions}</h3>
          <button type="button" className="btn small" disabled={checking} onClick={() => void check()} data-testid="impl-recheck">
            {checking ? t.run.impl.checking : t.run.impl.recheck}
          </button>
        </div>
        <ul className="checks">
          {(preflight?.checks ?? []).map((c) => {
            const words = t.run.impl.checks[c.key];
            const items = c.key === 'checks' ? c.items.map((k) => t.run.impl.checkNames[k] ?? k) : c.items;
            const why = c.state === 'fail' ? `${t.run.impl.checkFail[c.key] ?? ''}${items.join(', ')}` : c.state === 'warn' ? (c.key === 'tree' ? t.run.impl.checkWarn.tree : `${t.run.impl.checkWarn.checks}${items.join(', ')}.`) : undefined;
            return (
              <li key={c.key} className={`check ${c.state === 'ok' ? 'pass' : c.state === 'fail' ? 'fail' : 'unknown'}`} data-pre={c.key} data-state={c.state}>
                <span className="mark" aria-hidden="true">
                  {MARK[c.state]}
                </span>
                <div>
                  <strong>{words?.label ?? c.key}</strong>
                  <p className="hint">{why ?? words?.hint}</p>
                </div>
              </li>
            );
          })}
        </ul>
        {preflight && !preflight.ready && (
          <p className="error" role="alert" data-testid="impl-not-ready">
            {t.run.impl.notReady}
          </p>
        )}
      </div>

      {preflight && <p>{t.run.impl.detected(missing)}</p>}

      <section className="interaction-card gate-card impl-gate4" aria-labelledby={`${titleId}-g4`} data-testid="impl-gate4">
        <h2 id={`${titleId}-g4`}>
          <span className="chip small gate-tag">{t.run.impl.gateTag('4')}</span> {t.run.impl.gateTitle}
        </h2>

        <fieldset className="impl-group">
          <legend>{t.run.impl.commandsTitle}</legend>
          <dl className="commands">
            {COMMANDS.map((k) => {
              const found = preflight?.detected.commands[k];
              const value = commands[k];
              return (
                <div key={k} className={`command ${!value.trim() ? 'missing' : ''}`} data-command={k}>
                  <dt>
                    <span className="mark-inline" aria-hidden="true">
                      {value.trim() ? '✓' : '!'}
                    </span>{' '}
                    {k}
                  </dt>
                  <dd>
                    <input
                      type="text"
                      className="mono"
                      value={value}
                      aria-label={t.run.impl.commandEdit(k)}
                      placeholder={t.run.impl.commandMissing}
                      onChange={(e) => {
                        touched.current = true;
                        setCommands((cur) => ({ ...cur, [k]: e.target.value }));
                      }}
                      data-found={found ? 'yes' : 'no'}
                    />
                  </dd>
                </div>
              );
            })}
          </dl>
          <p className="hint">{preflight && preflight.detected.sources.length === 0 ? t.run.impl.commandsNone : t.run.impl.commandsFrom(preflight?.detected.sources.join(', ') || 'package.json')}</p>
        </fieldset>

        <fieldset className="impl-group" data-testid="impl-scope">
          <legend>{t.run.impl.scopeTitle}</legend>
          {choices.pending.length === 0 && <p className="hint">{t.run.impl.allDone}</p>}
          <div className="options" role="radiogroup" aria-label={t.run.impl.scopeTitle}>
            {choices.slice && radio('impl-scope', scope === 'slice', () => setScope('slice'), `${t.run.impl.scope.slice} ${t.run.impl.scopeDefault}`, choices.slice.hint)}
            {choices.tasks.length > 0 &&
              radio(
                'impl-scope',
                scope === 'task',
                () => setScope('task'),
                t.run.impl.scope.task,
                scope === 'task' ? undefined : t.run.impl.taskHint,
                false,
                scope === 'task' && (
                  <select aria-label={t.run.impl.chooseTask} value={taskTarget} onChange={(e) => setTaskTarget(e.target.value)} data-testid="impl-task-select">
                    {choices.tasks.map((o) => (
                      <option key={o.target} value={o.target}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                )
              )}
            {choices.specs.length > 0 &&
              radio(
                'impl-scope',
                scope === 'spec',
                () => setScope('spec'),
                t.run.impl.scope.spec,
                choices.specs.find((o) => o.target === specTarget)?.hint,
                false,
                scope === 'spec' && (
                  <select aria-label={t.run.impl.chooseSpec} value={specTarget} onChange={(e) => setSpecTarget(e.target.value)} data-testid="impl-spec-select">
                    {choices.specs.map((o) => (
                      <option key={o.target} value={o.target}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                )
              )}
            {radio('impl-scope', scope === 'backlog', () => setScope('backlog'), t.run.impl.scope.backlog, choices.backlog.hint)}
          </div>
        </fieldset>

        <fieldset className="impl-group" data-testid="impl-commits">
          <legend>{t.run.impl.commitsTitle}</legend>
          <div className="options" role="radiogroup" aria-label={t.run.impl.commitsTitle}>
            {radio('impl-commits', !commits || !repo, () => setCommits(false), `${t.run.impl.commitsNo} ${t.run.impl.scopeDefault}`, t.run.impl.commitsNoHint)}
            {radio('impl-commits', commits && repo, () => setCommits(true), t.run.impl.commitsYes, repo ? t.run.impl.commitsYesHint : t.run.impl.noGit, !repo)}
          </div>
        </fieldset>

        <fieldset className="impl-group" data-testid="impl-branch">
          <legend>{t.run.impl.branchTitle}</legend>
          <div className="options" role="radiogroup" aria-label={t.run.impl.branchTitle}>
            {radio('impl-branch', branching === 'current' || !repo, () => setBranching('current'), t.run.impl.branchCurrent, t.run.impl.branchCurrentHint(preflight?.git.branch))}
            {radio('impl-branch', branching === 'per_slice' && repo, () => setBranching('per_slice'), t.run.impl.branchPerSlice, repo ? t.run.impl.branchPerSliceHint : t.run.impl.noGit, !repo)}
          </div>
        </fieldset>

        <div className="actions impl-footer">
          <p className="hint grow">{t.run.impl.footer(artifact)}</p>
          <button type="button" className="btn" disabled={working} onClick={() => void cancel()} data-testid="impl-cancel">
            {t.run.impl.cancel}
          </button>
          <button type="button" className="btn primary" disabled={working || !ready} onClick={() => void start()} data-testid="impl-start">
            {working ? t.run.impl.starting : t.run.impl.start}
          </button>
        </div>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
      </section>
    </section>
  );
}
