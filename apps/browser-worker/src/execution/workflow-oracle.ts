import type { Page } from 'playwright';
import { InconclusiveError, OracleError, submitDirectly, type SubmissionVerdict } from './form-oracles.js';
import { namedValuesFrom, normaliseName, readNamedValues } from './business-rules-page.js';

/**
 * FUN-073, FUN-074, FUN-075: a record's states, and the moves between them, as the owner states
 * them.
 *
 *     workflow ACCOUNT_FREEZE
 *       means   A frozen account sends no money; freezing and unfreezing are the only moves.
 *       record  /accounts/acc-1001
 *       status  Status
 *       move    open -> frozen  on /admin  submit accountId = acc-1001  press Freeze
 *       move    frozen -> open  on /admin  submit accountId = acc-1001  press Freeze
 *       refuse  frozen  on /payments/transfer?step=3  submit payeeId = pay-1, amount = 1.00
 *
 * The record's status is read off its screen by name. The walk then, in each state it reaches:
 *
 *   - sends every `refuse` line stated for that state, which must be refused and leave the
 *     status as it was;
 *   - sends every move the table does **not** allow from that state (a skip, a reverse, a
 *     repeat), which must leave the status as it was — unless its submission is exactly an
 *     allowed move's, because then the application cannot tell the two apart and neither can
 *     this check;
 *   - takes the next allowed move it has not taken, which must be accepted and must land on
 *     the state the table names (and, with `then <field> is <text>`, show that too: the new
 *     owner after a delegation or an escalation).
 *
 * It ends by taking allowed moves back to where the record started, where the table offers a
 * way. A move it never reached keeps the test from passing: a workflow that held on the moves it
 * tried was not seen to hold on the rest. Every move is a real submission, so the record named
 * has to be one that is safe to change.
 *
 * E2E-002: a move or a refusal can name the account that makes it, so one walk crosses roles —
 *
 *       move    draft -> pending     by requester ana  on /requests/r-7  submit action = submit
 *       move    pending -> approved  by manager kim    on /requests/r-7  submit action = approve
 *       refuse  pending              by requester ana  on /requests/r-7  submit action = approve
 *
 * The submission is made from a page signed in as that account, in a browser context of its own;
 * the record is always read from the test's own page, so the state is read the same way each time.
 */
export interface WorkflowMove {
  from: string;
  to: string;
  screen: string;
  submit: Array<[string, string]>;
  press?: string;
  then?: { field: string; is: string };
  /** E2E-002: the account that makes this move, as the owner wrote it; absent for the test's own. */
  by?: string;
  line: number;
}
export interface WorkflowRefusal { state: string; screen: string; submit: Array<[string, string]>; press?: string; by?: string; line: number }
export interface Workflow {
  id: string;
  means: string;
  record: string;
  status: string;
  moves: WorkflowMove[];
  refusals: WorkflowRefusal[];
}

const fold = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();

/** `<fields> [press <words>] [then <field> is <text>]`. */
function readAction(text: string): { submit: Array<[string, string]>; press?: string; then?: { field: string; is: string } } | string {
  let rest = text.trim();
  let then: { field: string; is: string } | undefined;
  const thenAt = /\s+then\s+(.+?)\s+is\s+(.+)$/i.exec(rest);
  if (thenAt) { then = { field: thenAt[1]!.trim(), is: thenAt[2]!.trim() }; rest = rest.slice(0, thenAt.index); }
  let press: string | undefined;
  const pressAt = /\s+press\s+(.+)$/i.exec(rest);
  if (pressAt) { press = pressAt[1]!.trim().replace(/^"(.*)"$/, '$1'); rest = rest.slice(0, pressAt.index); }
  const submit: Array<[string, string]> = [];
  for (const pair of rest.split(',')) {
    const m = /^\s*([^=]+?)\s*=\s*(.*?)\s*$/.exec(pair);
    if (!m) return `'${pair.trim()}' is not '<field> = <value>'`;
    submit.push([m[1]!, m[2]!]);
  }
  return { submit, ...(press ? { press } : {}), ...(then ? { then } : {}) };
}

export function parseWorkflow(text: string): { workflow: Workflow | null; problems: string[] } {
  const problems: string[] = [];
  let wf: Workflow | null = null;
  String(text ?? '').split(/\r?\n/).forEach((raw, index) => {
    const n = index + 1;
    const line = raw.replace(/\s#.*$|^#.*$/, '').trim();
    if (line === '') return;
    const start = /^workflow\s+(\S+)$/i.exec(line);
    if (start) {
      if (wf) { problems.push(`line ${n}: a second workflow in one block`); return; }
      wf = { id: start[1]!, means: '', record: '', status: '', moves: [], refusals: [] };
      return;
    }
    if (!wf) { problems.push(`line ${n}: expected 'workflow <name>' first`); return; }
    const w: Workflow = wf;
    const keyed = /^(means|record|status|move|refuse|as)\s+(.+)$/i.exec(line);
    if (!keyed) { problems.push(`line ${n}: expected a 'means', 'as', 'record', 'status', 'move' or 'refuse' line`); return; }
    const key = keyed[1]!.toLowerCase();
    const value = keyed[2]!.trim();
    if (key === 'means') w.means = value;
    else if (key === 'as') { /* the account the test runs as: the control plane's to resolve */ }
    else if (key === 'status') w.status = value;
    else if (key === 'record') {
      if (!value.startsWith('/') || value.startsWith('//') || /\{[^}]*\}/.test(value)) {
        problems.push(`line ${n}: 'record' is the address of one record on this application, such as /orders/ord-1, and '${value}' is not`);
      } else w.record = value;
    } else if (key === 'move') {
      const m = /^(.+?)\s*->\s*(.+?)(?:\s+by\s+(.+?))?\s+on\s+(\/\S*)\s+submit\s+(.+)$/i.exec(value);
      if (!m) { problems.push(`line ${n}: a 'move' line reads '<from> -> <to> [by <account>] on <address> submit <field> = <value>, …'`); return; }
      const action = readAction(m[5]!);
      if (typeof action === 'string') { problems.push(`line ${n}: ${action}`); return; }
      w.moves.push({ from: m[1]!.trim(), to: m[2]!.trim(), screen: m[4]!, ...action, ...(m[3] ? { by: m[3].trim() } : {}), line: n });
    } else {
      const m = /^(.+?)(?:\s+by\s+(.+?))?\s+on\s+(\/\S*)\s+submit\s+(.+)$/i.exec(value);
      if (!m) { problems.push(`line ${n}: a 'refuse' line reads '<state> [by <account>] on <address> submit <field> = <value>, …'`); return; }
      const action = readAction(m[4]!);
      if (typeof action === 'string') { problems.push(`line ${n}: ${action}`); return; }
      if (action.then) { problems.push(`line ${n}: a refusal changes nothing, so it has no 'then'`); return; }
      w.refusals.push({ state: m[1]!.trim(), screen: m[3]!, submit: action.submit, ...(action.press ? { press: action.press } : {}),
                        ...(m[2] ? { by: m[2].trim() } : {}), line: n });
    }
  });
  const got = wf as Workflow | null;
  if (got) {
    if (!got.record) problems.push(`workflow ${got.id} names no record (expected a 'record /address' line)`);
    if (!got.status) problems.push(`workflow ${got.id} does not say what the record screen calls its state (expected a 'status <name>' line)`);
    if (got.moves.length === 0) problems.push(`workflow ${got.id} states no move (expected 'move <from> -> <to> on <address> submit …')`);
  }
  return { workflow: got, problems };
}

/** Two submissions the application cannot tell apart. */
const sameSubmission = (a: { screen: string; submit: Array<[string, string]>; press?: string; by?: string }, b: typeof a) =>
  a.screen === b.screen && fold(a.press ?? '') === fold(b.press ?? '') && fold(a.by ?? '') === fold(b.by ?? '')
  && JSON.stringify([...a.submit].map(([f, v]) => [normaliseName(f), v]).sort()) === JSON.stringify([...b.submit].map(([f, v]) => [normaliseName(f), v]).sort());

const said = (s: { screen: string; submit: Array<[string, string]>; by?: string }) =>
  `${s.submit.map(([f, v]) => `${f}=${v}`).join(', ')} on ${s.screen}${s.by ? ` by ${s.by}` : ''}`;

export async function assertWorkflow(
  page: Page, value: string | undefined,
  pageAs?: (account: string) => Promise<Page | string>
): Promise<void> {
  const { workflow, problems } = parseWorkflow(value ?? '');
  if (!workflow || problems.length > 0) {
    throw new InconclusiveError(`Not evaluated: the workflow could not be read — ${problems.join('; ') || 'the step carried none'}.`);
  }
  const wf = workflow;
  const base = page.url();
  const at = (path: string) => new URL(path, base).toString();

  // E2E-002: the accounts the steps are made by, each with a page of its own.
  const actors = [...new Set([...wf.moves, ...wf.refusals].map(s => s.by).filter((b): b is string => Boolean(b)))];
  if (actors.length > 0 && !pageAs) {
    throw new InconclusiveError(`Not evaluated: ${wf.id} has steps made by ${actors.map(a => `"${a}"`).join(', ')}, and this test carries no other account to sign in as. `
      + 'Configure those accounts on the application and regenerate the tests.');
  }
  const pageFor = async (by: string | undefined): Promise<Page> => {
    if (!by) return page;
    const got = await pageAs!(by);
    if (typeof got === 'string') throw new InconclusiveError(`Not evaluated: ${wf.id} could not act as ${by} — ${got}.`);
    return got;
  };

  const readState = async (field = wf.status): Promise<string> => {
    const response = await page.goto(at(wf.record), { waitUntil: 'domcontentloaded' });
    const status = response?.status() ?? 0;
    if (status === 0 || status >= 400) {
      throw new InconclusiveError(`Not evaluated: ${wf.id}'s record ${wf.record} answered ${status || 'nothing'}, so its state could not be read.`);
    }
    const { texts } = namedValuesFrom(await readNamedValues(page));
    const text = texts.get(normaliseName(field));
    if (text === undefined) {
      throw new InconclusiveError(`Not evaluated: ${wf.record} does not show '${field}'. What it shows by name: `
        + `${[...texts.keys()].sort().map(k => `'${k}'`).join(', ') || 'nothing'}.`);
    }
    return text.trim();
  };

  const send = async (step: { screen: string; submit: Array<[string, string]>; press?: string; by?: string }): Promise<SubmissionVerdict> => {
    const page = await pageFor(step.by);
    const response = await page.goto(at(step.screen), { waitUntil: 'domcontentloaded' });
    if ((response?.status() ?? 0) >= 400) {
      throw new InconclusiveError(`Not evaluated: ${step.screen} answered ${response!.status()}, so ${said(step)} could not be sent.`);
    }
    const wanted = step.submit.map(([f]) => normaliseName(f));
    const forms = await page.evaluate(({ wanted, press }) => {
      const folded = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
      return Array.from(document.forms).map((form, index) => {
        const names = new Map<string, string>();
        for (const el of Array.from(form.elements)) {
          const name = (el as HTMLInputElement).name;
          if (name && !names.has(folded(name))) names.set(folded(name), name);
        }
        const buttons = Array.from(form.querySelectorAll('button, input[type=submit]'))
          .map(b => (b.textContent || (b as HTMLInputElement).value || '').replace(/\s+/g, ' ').trim().toLowerCase());
        return { index, holds: wanted.every(w => names.has(w)), names: [...names],
                 pressed: press === null || buttons.some(b => b.includes(press.toLowerCase())) };
      });
    }, { wanted, press: step.press ?? null });
    const candidates = forms.filter(f => f.holds && f.pressed);
    if (candidates.length !== 1) {
      throw new InconclusiveError(`Not evaluated: ${candidates.length === 0 ? 'no form' : `${candidates.length} forms`} on ${step.screen} `
        + `carr${candidates.length === 1 ? 'ies' : 'y'} ${step.submit.map(([f]) => `'${f}'`).join(', ')}`
        + `${step.press ? ` with a button saying '${step.press}'` : ''}, so which one ${wf.id} means is not known`
        + `${candidates.length > 1 ? '. Add "press <the button\'s words>" to the line' : ''}.`);
    }
    const declared = new Map(candidates[0]!.names);
    const overrides: Record<string, string> = {};
    for (const [field, v] of step.submit) overrides[declared.get(normaliseName(field)) ?? field] = v;
    return submitDirectly(page, { form: { strategy: 'css', value: 'form', nth: candidates[0]!.index }, overrides, rule: wf.means || wf.id, browserRefused: false });
  };

  const start = await readState();
  let state = start;
  const failures: string[] = [];
  const taken = new Set<WorkflowMove>();
  const askedIn = new Set<string>();
  const trail: string[] = [`started ${start}`];

  /** The next move to take: an untaken one from here, or the first step of the shortest allowed
   *  route to a state that still has one. */
  const nextMove = (from: string): WorkflowMove | undefined => {
    const here = wf.moves.find(m => !taken.has(m) && fold(m.from) === fold(from));
    if (here) return here;
    const seen = new Set([fold(from)]);
    let frontier: Array<{ state: string; first: WorkflowMove }> = wf.moves.filter(m => fold(m.from) === fold(from) && fold(m.to) !== fold(from))
      .map(m => ({ state: m.to, first: m }));
    while (frontier.length > 0) {
      const found = frontier.find(f => wf.moves.some(m => !taken.has(m) && fold(m.from) === fold(f.state)));
      if (found) return found.first;
      const next: typeof frontier = [];
      for (const f of frontier) {
        if (seen.has(fold(f.state))) continue;
        seen.add(fold(f.state));
        for (const m of wf.moves.filter(m => fold(m.from) === fold(f.state))) next.push({ state: m.to, first: f.first });
      }
      frontier = next;
    }
    return undefined;
  };

  for (let guard = 0; guard < wf.moves.length * 4 + 4; guard++) {
    if (!askedIn.has(fold(state))) {
      askedIn.add(fold(state));
      const allowedHere = wf.moves.filter(m => fold(m.from) === fold(state));
      for (const refusal of wf.refusals.filter(r => fold(r.state) === fold(state))) {
        const outcome = await send(refusal);
        const after = await readState();
        if (outcome.verdict === 'accepted') failures.push(`in ${state}, ${said(refusal)} (line ${refusal.line}) was accepted where the workflow says a ${state} record refuses it. ${outcome.detail}`);
        else if (fold(after) !== fold(state)) failures.push(`in ${state}, ${said(refusal)} (line ${refusal.line}) was ${outcome.verdict} and the record moved to ${after}`);
        if (fold(after) !== fold(state)) { state = after; trail.push(`→ ${after} (a refusal moved it)`); break; }
      }
      for (const move of wf.moves.filter(m => fold(m.from) !== fold(state) && !allowedHere.some(a => sameSubmission(a, m)))) {
        const before = state;
        const outcome = await send(move);
        const after = await readState();
        if (fold(after) !== fold(before)) {
          failures.push(`in ${before}, the move '${move.from} -> ${move.to}' (line ${move.line}, ${said(move)}) was ${outcome.verdict} and the record moved to ${after}; the workflow allows it only from ${move.from}`);
          state = after; trail.push(`→ ${after} (a disallowed move)`);
          break;
        }
      }
    }
    const next = nextMove(state);
    if (!next) break;
    taken.add(next);
    const outcome = await send(next);
    const after = await readState();
    if (outcome.verdict !== 'accepted') {
      failures.push(`in ${state}, the allowed move '${next.from} -> ${next.to}' (line ${next.line}, ${said(next)}) was ${outcome.verdict}. ${outcome.detail}`);
      continue;
    }
    if (fold(after) !== fold(next.to)) {
      failures.push(`the move '${next.from} -> ${next.to}' (line ${next.line}) was accepted and the record shows ${after}, not ${next.to}`);
    } else if (next.then) {
      const shown = await readState(next.then.field).catch(e => e instanceof InconclusiveError ? null : Promise.reject(e));
      if (shown === null || fold(shown) !== fold(next.then.is)) {
        failures.push(`after '${next.from} -> ${next.to}' (line ${next.line}) the record shows ${next.then.field} as ${shown === null ? 'nothing' : `'${shown}'`}, not '${next.then.is}'`);
      }
    }
    state = after;
    trail.push(`→ ${after}`);
  }

  // Put the record back where it started, by allowed moves only.
  for (let guard = 0; guard < wf.moves.length && fold(state) !== fold(start); guard++) {
    const back = wf.moves.find(m => fold(m.from) === fold(state) && fold(m.to) === fold(start))
      ?? wf.moves.find(m => fold(m.from) === fold(state));
    if (!back) break;
    const outcome = await send(back);
    if (outcome.verdict !== 'accepted') break;
    state = await readState();
  }
  const restored = fold(state) === fold(start) ? '' : ` The record was left ${state}, not ${start} as it started.`;

  if (failures.length > 0) {
    throw new OracleError(`${wf.means || wf.id} — ${failures.map(f => f.replace(/\.+$/, '')).join('; ')}. Walk: ${trail.join(' ')}.${restored}`);
  }
  const untaken = wf.moves.filter(m => !taken.has(m));
  if (untaken.length > 0) {
    throw new InconclusiveError(`Not evaluated in full: ${wf.id} never reached ${untaken.map(m => `'${m.from} -> ${m.to}' (line ${m.line})`).join(', ')} `
      + `from ${start}. Walk: ${trail.join(' ')}. A workflow that held on the moves tried was not seen to hold on the rest.${restored}`);
  }
}
