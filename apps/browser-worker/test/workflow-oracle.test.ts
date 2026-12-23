import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertWorkflow, parseWorkflow } from '../src/execution/workflow-oracle.js';

/**
 * FUN-073/074/075 against an approval record, one copy per mode:
 *
 *   good    every move checked on the server                                  pass
 *   skip    approve is accepted from draft (a skipped step)                   fail
 *   leak    an approved record still accepts an edit                         fail
 *   stuck   reopen is refused although the workflow allows it                 fail
 *   owner   delegate is accepted and does not change the assignee            fail
 *   wrong   approve is accepted and lands on rejected                         fail
 *   moves   the refused edit still reopens the record                         fail
 */
type Mode = 'good' | 'skip' | 'leak' | 'stuck' | 'owner' | 'wrong' | 'moves';
const records = new Map<string, { status: string; assignee: string }>();
const fresh = () => ({ status: 'draft', assignee: 'lee' });

const WORKFLOW = (mode: string, extra = '') => `workflow APPROVAL
  means   A request is submitted, approved, reopened or delegated, and an approved one is not edited.
  record  /m/${mode}/record
  status  Status
  move    draft -> pending     on /m/${mode}/actions  submit action = submit   press Submit
  move    pending -> approved  on /m/${mode}/actions  submit action = approve  press Approve
  move    pending -> pending   on /m/${mode}/actions  submit action = delegate, assignee = kim  press Delegate  then Assignee is kim
  move    approved -> draft    on /m/${mode}/actions  submit action = reopen   press Reopen
  refuse  approved  on /m/${mode}/edit  submit note = late change
${extra}`;

describe('a stated workflow is walked', () => {
  let server: Server;
  let base: string;
  let pool: BrowserPool;
  let context: BrowserContext;
  let pg: Page;
  const logger = new Logger('error', {}, () => {});
  const ask = async (mode: string, text = WORKFLOW(mode)) => {
    records.set(mode, fresh());
    await pg.goto(`${base}/m/${mode}/record`);
    return assertWorkflow(pg, text);
  };

  beforeAll(async () => {
    server = createServer((req, res) => {
      const [, , mode, page] = (req.url ?? '/').split('?')[0]!.split('/') as [string, string, Mode, string];
      const rec = records.get(mode) ?? fresh();
      records.set(mode, rec);
      const html = (status: number, body: string) => { res.writeHead(status, { 'content-type': 'text/html' }); res.end(`<!doctype html>${body}`); };
      if (mode === ('toggle' as Mode)) {
        if (req.method === 'POST') { rec.status = rec.status === 'draft' ? 'frozen' : 'draft'; return html(200, 'Done'); }
        if (page === 'record') return html(200, `<dl><dt>Status</dt><dd>${rec.status}</dd></dl>`);
        return html(200, `<form method="post"><input type="hidden" name="account" value="a-1"><button>Freeze or unfreeze</button></form>`);
      }
      if (req.method === 'POST') {
        let raw = '';
        req.on('data', c => { raw += c; });
        req.on('end', () => {
          const form = new URLSearchParams(raw);
          if (page === 'edit') {
            if (rec.status === 'approved' && mode === 'moves') { rec.status = 'draft'; return html(409, 'Approved requests cannot be edited'); }
            return rec.status === 'approved' && mode !== 'leak' ? html(409, 'Approved requests cannot be edited') : html(200, 'Saved');
          }
          const action = form.get('action');
          const allowed: Record<string, string> = { submit: 'draft', approve: 'pending', delegate: 'pending', reopen: 'approved', sendback: 'approved' };
          const from = allowed[action ?? ''];
          const permitted = from === rec.status || (mode === 'skip' && action === 'approve' && rec.status === 'draft');
          if (!permitted || (mode === 'stuck' && action === 'reopen')) return html(409, 'Not allowed now');
          if (action === 'submit') rec.status = 'pending';
          if (action === 'approve') rec.status = mode === 'wrong' ? 'rejected' : 'approved';
          if (action === 'sendback') rec.status = 'pending';
          if (action === 'reopen') rec.status = 'draft';
          if (action === 'delegate' && mode !== 'owner') rec.assignee = form.get('assignee') ?? rec.assignee;
          return html(200, 'Done');
        });
        return;
      }
      if (page === 'record') return html(200, `<h1>Request</h1><dl><dt>Status</dt><dd>${rec.status}</dd><dt>Assignee</dt><dd>${rec.assignee}</dd></dl>`);
      if (page === 'edit') return html(200, `<form method="post"><input name="note"><button>Save</button></form>`);
      if (page === 'actions') return html(200, ['Submit', 'Approve', 'Reopen', 'Sendback'].map(b =>
        `<form method="post"><input type="hidden" name="action" value="${b.toLowerCase()}"><button>${b}</button></form>`).join('')
        + `<form method="post"><input type="hidden" name="action" value="delegate"><input name="assignee"><button>Delegate</button></form>`);
      html(404, 'no');
    });
    await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
  }, 60_000);
  beforeEach(async () => {
    await context?.close().catch(() => undefined);
    context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 });
    pg = await context.newPage();
  });
  afterAll(async () => {
    await context?.close().catch(() => undefined);
    await pool?.close().catch(() => undefined);
    await new Promise(done => server?.close(done));
  });

  test('a workflow the server enforces passes, every move taken, and the record is put back', async () => {
    await expect(ask('good')).resolves.toBeUndefined();
    expect(records.get('good')).toMatchObject({ status: 'draft', assignee: 'kim' });
  }, 120_000);

  test('a skipped step that moves the record fails, naming the move and the state', async () => {
    const result = ask('skip');
    await expect(result).rejects.toThrow(OracleError);
    await expect(result).rejects.toThrow(/in draft, the move 'pending -> approved' \(line 6.*moved to approved; the workflow allows it only from pending/);
  }, 120_000);

  test('a refusal the record does not make fails', async () => {
    const result = ask('leak');
    await expect(result).rejects.toThrow(OracleError);
    await expect(result).rejects.toThrow(/in approved, note=late change on \/m\/leak\/edit \(line 9\) was accepted/);
    await expect(result).rejects.not.toThrow(/browser refused it|enforced in the browser/);
  }, 120_000);

  test('an allowed move the server refuses fails, and the record left out of place is said', async () => {
    const result = ask('stuck');
    await expect(result).rejects.toThrow(OracleError);
    await expect(result).rejects.toThrow(/the allowed move 'approved -> draft' \(line 8.*was refused/);
    await expect(result).rejects.toThrow(/left approved, not draft/);
  }, 120_000);

  test('a move that lands on the right state without the stated owner fails', async () => {
    const result = ask('owner');
    await expect(result).rejects.toThrow(OracleError);
    await expect(result).rejects.toThrow(/shows Assignee as 'lee', not 'kim'/);
  }, 120_000);

  test('an allowed move that lands on a different state fails, naming both', async () => {
    const result = ask('wrong');
    await expect(result).rejects.toThrow(OracleError);
    await expect(result).rejects.toThrow(/'pending -> approved' \(line 6\) was accepted and the record shows rejected, not approved/);
  }, 120_000);

  test('a refusal that still moves the record fails', async () => {
    const result = ask('moves');
    await expect(result).rejects.toThrow(OracleError);
    await expect(result).rejects.toThrow(/in approved, note=late change on \/m\/moves\/edit \(line 9\) was refused and the record moved to draft/);
  }, 120_000);

  test('the walk routes back to reach a move, and ends by putting the record where it started', async () => {
    // Sending back leaves the record pending. Reaching it needs the walk to go draft -> pending ->
    // approved a second time, and putting the record back needs pending -> approved -> draft.
    await expect(ask('good', `workflow SEND_BACK
  record  /m/good/record
  status  Status
  move    draft -> pending     on /m/good/actions  submit action = submit    press Submit
  move    pending -> approved  on /m/good/actions  submit action = approve   press Approve
  move    approved -> draft    on /m/good/actions  submit action = reopen    press Reopen
  move    approved -> pending  on /m/good/actions  submit action = sendback  press Sendback`)).resolves.toBeUndefined();
    expect(records.get('good')!.status).toBe('draft');
  }, 120_000);

  test('a toggle whose two moves send the same form is not tried as a disallowed move', async () => {
    // Freezing and unfreezing are one button. In draft, the unfreeze move is the same submission
    // as the freeze move, so sending it "as disallowed" would freeze the record and read as a defect.
    await expect(ask('toggle', `workflow FREEZE
  record  /m/toggle/record
  status  Status
  move    draft -> frozen  on /m/toggle/form  submit account = a-1
  move    frozen -> draft  on /m/toggle/form  submit account = a-1`)).resolves.toBeUndefined();
    expect(records.get('toggle')!.status).toBe('draft');
  }, 120_000);

  test('a move from a state the walk never reaches keeps it from passing', async () => {
    const result = ask('good', WORKFLOW('good', '  move    archived -> draft   on /m/good/actions  submit action = reopen  press Reopen'));
    await expect(result).rejects.toThrow(InconclusiveError);
    await expect(result).rejects.toThrow(/never reached 'archived -> draft' \(line 10\)/);
  }, 120_000);

  test('the reader names what it cannot use', () => {
    expect(parseWorkflow('workflow X\n  record /orders/{id}\n  status Status\n  move a -> b on /x submit f = 1').problems[0]).toMatch(/one record/);
    expect(parseWorkflow('workflow X\n  record /o/1\n  move a -> b on /x submit f = 1').problems[0]).toMatch(/'status <name>'/);
    expect(parseWorkflow('workflow X\n  record /o/1\n  status S').problems[0]).toMatch(/states no move/);
    expect(parseWorkflow('workflow X\n  record /o/1\n  status S\n  move a b on /x').problems[0]).toMatch(/a 'move' line reads/);
    expect(parseWorkflow('workflow X\n  record /o/1\n  status S\n  move a -> b on /x submit f = 1\n  refuse b on /y submit g = 2 then S is c').problems[0]).toMatch(/no 'then'/);
  });
});
