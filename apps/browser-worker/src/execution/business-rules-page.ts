import type { Page } from 'playwright';
import { readNumberOrPercentage } from './calculation-oracles.js';
import { type CalculationRule, type SourceValue,
  cellsForRow, checkRule, fieldsIn, normaliseName, openAddressFor, parseRules, rowIsAskable, rulesFor,
  isoDate, readDate, type RuleOutcome, type SubmissionRule, type TableRule,
  relativeDates
} from './business-rules.js';
import { InconclusiveError, OracleError, submitDirectly } from './form-oracles.js';
import { floatTail } from './broken-values-oracle.js';

/**
 * Reading the values a business rule talks about off a screen.
 *
 * A rule says `surcharge == net * 0.085`. The screen says "Fuel surcharge £93.50" in a summary
 * table, or carries `<input name="netAmount" value="1100">`, or prints
 * `<span data-field="duty">55.00</span>`. Something has to join the two, and the joining is
 * where a tool like this usually starts lying: match too loosely and a rule about the order
 * total gets checked against the line total, which is a false defect report with arithmetic
 * attached and no way for the reader to tell.
 *
 * So the join is deliberately narrow and completely stated:
 *
 * - A name matches on letters and digits only, folded to lower case. `Fuel surcharge`,
 *   `fuelSurcharge`, `fuel_surcharge` and `FUEL-SURCHARGE` are one name. `surcharge` is a
 *   different one, and does **not** match `Fuel surcharge`.
 * - Where two places on the page offer the same name with different figures, the name is
 *   **dropped**, not guessed at. The rule then comes back "could not tell", naming it. A rule
 *   checked against whichever of two candidates happened to be first is worse than no rule.
 * - A value the figure reader will not read is not a value. It refuses "12 of 30", "n/a" and
 *   anything it cannot account for in full, and this inherits the refusal.
 * - A **percentage is a value here**, which is where this parts company with the column
 *   oracles: they sum columns, and a column of percentages sums to nothing, while a stated
 *   rule is more often about a rate than about anything else. `3.60%` reads as **3.6**, the
 *   numeral the screen shows, so a rule meaning a fraction divides by 100.
 */

/** One name and figure as the page offered it, before any judging. */
export interface NamedValue {
  name: string;
  text: string;
  /** Where it came from, for the evidence line: 'label', 'field' or 'attribute'. */
  from: string;
}

// The matching rule itself lives with the rule language, so there is one of it: a page reader
// that folded names differently from the evaluator would make rules pass and fail by accident.
export { normaliseName };

/**
 * Turns what the page offered into the values a rule is checked against.
 *
 * Drops any name two places on the page disagree about, and says which in `ambiguous` so the
 * report can name it. Silence there is how a rule ends up checked against the wrong number.
 */
export function namedValuesFrom(raw: readonly NamedValue[]): {
  values: Map<string, number>;
  ambiguous: string[];
  sources: Map<string, string>;
  /** The text of everything the screen shows by name, number or not, for a `when` line. A
   *  precondition is usually about a word: an incoterm, a status, a yes or no. */
  texts: Map<string, string>;
} {
  const seen = new Map<string, { value: number; from: string }[]>();
  const spelled = new Map<string, Set<string>>();

  for (const candidate of raw) {
    const name = normaliseName(candidate.name);
    if (name === '') continue;

    const text = String(candidate.text ?? '').trim();
    if (text !== '') {
      const already = spelled.get(name) ?? new Set<string>();
      already.add(text);
      spelled.set(name, already);
    }

    // FUN-051: a date is a value too, as a day number, so date arithmetic needs nothing else.
    const value = readNumberOrPercentage(candidate.text) ?? readDate(candidate.text);
    if (value === null) continue;
    const already = seen.get(name) ?? [];
    already.push({ value, from: candidate.from });
    seen.set(name, already);
  }

  // Same refusal as for figures: where the screen gives one name two different texts, it is not
  // a value, and a precondition resting on it must not be decided by whichever came first.
  const texts = new Map<string, string>();
  for (const [name, variants] of spelled) {
    if (variants.size === 1) texts.set(name, [...variants][0]!);
  }

  const values = new Map<string, number>();
  const sources = new Map<string, string>();
  const ambiguous: string[] = [];

  for (const [name, candidates] of seen) {
    const distinct = [...new Set(candidates.map(c => c.value))];
    if (distinct.length > 1) { ambiguous.push(name); continue; }
    values.set(name, distinct[0]!);
    sources.set(name, candidates[0]!.from);
  }

  return { values, ambiguous, sources, texts };
}

/**
 * Collects every name and figure the page offers.
 *
 * Runs in the page, so it sees what a user sees — a figure a script wrote into the DOM counts,
 * and one in markup the browser never rendered does not.
 */
export async function readNamedValues(page: Page): Promise<NamedValue[]> {
  return await page.evaluate(() => {
    const rendered = (element: Element): boolean => {
      if (!(element instanceof HTMLElement)) return true;
      if (element.hidden) return false;
      if (element.getClientRects().length === 0) return false;
      const style = window.getComputedStyle(element);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };
    const textOf = (node: Element): string => (node.textContent ?? '').replace(/\s+/g, ' ').trim();

    const found: Array<{ name: string; text: string; from: string }> = [];

    // 1. Labelled figures: a summary table's rows, a definition list, the "label: amount"
    //    pairs applications build out of divs. This is how an invoice prints its totals.
    document.querySelectorAll('table').forEach(table => {
      if (!rendered(table)) return;
      Array.from(table.querySelectorAll('tr'))
        .filter(row => row.closest('thead') === null && rendered(row))
        .forEach(row => {
          const cells = Array.from(row.children).map(textOf);
          if (cells.length < 2) return;
          found.push({ name: cells[0] ?? '', text: cells[cells.length - 1] ?? '', from: 'label' });
        });
    });

    document.querySelectorAll('dl').forEach(list => {
      if (!rendered(list)) return;
      const terms = Array.from(list.querySelectorAll('dt'));
      const values = Array.from(list.querySelectorAll('dd'));
      terms.forEach((term, index) => {
        const value = values[index];
        if (value === undefined) return;
        found.push({ name: textOf(term), text: textOf(value), from: 'label' });
      });
    });

    // 2. Form fields, by the name the application gave them. A rule about a screen the user
    //    is filling in is about what is in the boxes.
    document.querySelectorAll('input, select, textarea').forEach(field => {
      if (!rendered(field)) return;
      const name = field.getAttribute('name') ?? field.getAttribute('id');
      if (name === null) return;
      const type = (field.getAttribute('type') ?? '').toLowerCase();
      if (type === 'password' || type === 'hidden' || type === 'file') return;
      const value = field instanceof HTMLSelectElement
        ? (field.selectedOptions[0]?.textContent ?? '')
        : (field as HTMLInputElement).value;
      found.push({ name, text: value, from: 'field' });
    });

    // 3. Figures an application marks for exactly this purpose.
    document.querySelectorAll('[data-field], [data-testid], [data-total], [data-amount]')
      .forEach(node => {
        if (!rendered(node)) return;
        const name = node.getAttribute('data-field') ?? node.getAttribute('data-total')
          ?? node.getAttribute('data-amount') ?? node.getAttribute('data-testid');
        if (name === null || name === '') return;
        found.push({ name, text: textOf(node), from: 'attribute' });
      });

    // 4. A labelled field's own label, where the name on the element is opaque.
    document.querySelectorAll('label[for]').forEach(label => {
      if (!rendered(label)) return;
      const target = document.getElementById(label.getAttribute('for') ?? '');
      if (target === null || !rendered(target)) return;
      const value = target instanceof HTMLSelectElement
        ? (target.selectedOptions[0]?.textContent ?? '')
        : (target as HTMLInputElement).value ?? textOf(target);
      found.push({ name: textOf(label).replace(/[:*]\s*$/, ''), text: value, from: 'label' });
    });

    return found;
  });
}

// ---------------------------------------------------------------------------
// The oracle
// ---------------------------------------------------------------------------

/**
 * Checks one stated business rule against the screen the browser is on.
 *
 * The rule arrives as the owner wrote it, in the step's value, and is parsed here. Three
 * outcomes, and each goes to the verdict that is actually true:
 *
 * - it holds → the step passes;
 * - it is broken → `OracleError`, so the step fails with the arithmetic in the message;
 * - a field it names is not on the screen → `InconclusiveError`, so the step is reported
 *   skipped with the reason. Never a pass. A rule that passes because its field was absent is
 *   a rule somebody is relying on and nobody is checking, and this product's own house rule is
 *   that a pass means the expected behaviour was observed.
 *
 * A step whose rule was written for another screen is also inconclusive rather than evaluated.
 * The designer matches rules to pages, so that should not happen; if it ever does — a rule
 * edited after a suite was generated, a redirect landing somewhere else — the run says so
 * rather than checking an invoice rule against a driver record and reporting whatever it finds.
 */
export async function assertBusinessRule(page: Page, ruleText: string | undefined): Promise<void> {
  const { rules, problems } = parseRules(ruleText ?? '');

  if (rules.length === 0) {
    const why = problems.length > 0
      ? problems.map(p => `line ${p.line}: ${p.problem}`).join('; ')
      : 'the step carried no rule';
    throw new InconclusiveError(`Not evaluated: this rule could not be read — ${why}.`);
  }

  const rule = rules[0]!;
  if (problems.length > 0) {
    throw new InconclusiveError(
      `Not evaluated: ${rule.id} could not be read — `
      + `${problems.map(p => `line ${p.line}: ${p.problem}`).join('; ')}.`);
  }

  const here = page.url();
  if (rulesFor([rule], here).length === 0) {
    throw new InconclusiveError(
      `Not evaluated: ${rule.id} is about ${rule.screen} and this step ran on ${here}. `
      + 'A rule is not checked against a screen it was not written for.');
  }

  if (rule.kind === 'submission') return await checkSubmissionRule(page, rule);
  if (rule.kind === 'table') return await checkTableRule(page, rule);
  if (rule.tries !== undefined) return await checkWithEachValue(page, rule, rule.tries);
  return await checkCalculationHere(page, rule);
}

/**
 * FUN-051: puts each value of a `try` line in its field, lets the screen recalculate, and checks
 * the rule against what it then shows. Every value is tried, so a report names each date the
 * arithmetic breaks on rather than the first. A broken value fails the step; a value the screen
 * could not be read for leaves it not evaluated only when nothing broke.
 */
async function checkWithEachValue(page: Page, rule: CalculationRule, tries: { field: string; values: string[] }): Promise<void> {
  const index = await page.evaluate((wanted: string) => {
    const fold = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const fields = Array.from(document.querySelectorAll('input, select, textarea'));
    const names = fields.map(f => {
      const label = f.id ? document.querySelector(`label[for="${CSS.escape(f.id)}"]`)?.textContent ?? '' : (f.closest('label')?.textContent ?? '');
      return [f.getAttribute('name') ?? '', f.id, label.replace(/[:*]\s*$/, '')].map(fold);
    });
    const hits = names.flatMap((n, i) => n.includes(fold(wanted)) && fold(wanted) !== '' ? [i] : []);
    return { hits, shown: names.map(n => n.find(x => x !== '') ?? '').filter(x => x !== '') };
  }, tries.field);
  if (index.hits.length !== 1) {
    throw new InconclusiveError(`Not evaluated: ${rule.id} tries values in '${tries.field}', and this screen has `
      + (index.hits.length === 0 ? `no field by that name (it has ${index.shown.slice(0, 12).map(n => `'${n}'`).join(', ') || 'none'})` : `${index.hits.length} fields by that name`) + '.');
  }
  const field = page.locator('input, select, textarea').nth(index.hits[0]!);
  const broken: string[] = [];
  const untold: string[] = [];
  for (const value of tries.values) {
    try {
      if (await field.evaluate(el => el instanceof HTMLSelectElement)) await field.selectOption({ label: value }).catch(() => field.selectOption(value));
      else await field.fill(value);
      // fill raises input and change; leaving the field raises blur, which some screens wait for.
      await field.press('Tab').catch(() => undefined);
      await page.waitForLoadState('networkidle', { timeout: 2000 }).catch(() => undefined);
    } catch (error) {
      untold.push(`${value}: it could not be put in '${tries.field}' (${(error as Error).message.split('\n')[0]})`);
      continue;
    }
    try {
      await checkCalculationHere(page, rule);
    } catch (error) {
      if (error instanceof OracleError) broken.push(`with ${tries.field} = ${value}: ${error.message}`);
      else untold.push(`${value}: ${(error as Error).message}`);
    }
  }
  if (broken.length > 0) {
    throw new OracleError(`${rule.id} broke on ${broken.length} of ${tries.values.length} values tried. ${broken.join(' ')}`
      + (untold.length > 0 ? ` Not evaluated for ${untold.join('; ')}.` : ''));
  }
  if (untold.length > 0) throw new InconclusiveError(`Not evaluated for ${untold.length} of ${tries.values.length} values: ${untold.join('; ')}.`);
}

async function checkCalculationHere(page: Page, rule: CalculationRule): Promise<void> {
  const { values, ambiguous, texts } = namedValuesFrom(await readNamedValues(page));
  for (const [name, value] of await readSources(page, rule)) {
    values.set(name, value);
    texts.set(name, String(value));
  }
  // NEG-014: a figure the rule names, printed with a floating-point remainder. The rule's own
  // tolerance would call 0.30000000000000004 equal to 0.30, which is right about the sum and
  // wrong about the screen: a customer is being shown a number nobody would write down.
  for (const name of new Set([...fieldsIn(rule.left), ...fieldsIn(rule.right)])) {
    const shown = texts.get(normaliseName(name));
    const tail = shown === undefined ? null : floatTail(shown);
    if (tail !== null) {
      throw new OracleError(`${rule.id}: '${name}' is shown as ${tail}. That is a binary floating-point remainder (0.1 + 0.2 added in doubles), `
        + 'printed instead of a rounded figure, so the screen is wrong whatever the sum is. Round money to its decimals, or keep it in whole minor units.');
    }
  }
  const outcome = checkRule(rule, values, texts);

  if (outcome.outcome === 'held') return;

  // The rule's own `when` line says it is not about this instance of the screen. Not a pass —
  // nothing was checked — and emphatically not a failure.
  if (outcome.outcome === 'notApplicable') throw new InconclusiveError(outcome.detail);

  // A name the screen offered twice with two figures was dropped rather than guessed at. Say
  // so, because otherwise "this screen does not show 'total'" is baffling on a screen that
  // plainly shows one.
  const dropped = ambiguous.length === 0 ? ''
    : ` This screen shows ${ambiguous.map(n => `'${n}'`).join(', ')} more than once with`
      + ' different figures, so it was not used: two places disagreeing is not a value.';

  if (outcome.outcome === 'cannotTell') throw new InconclusiveError(outcome.detail + dropped);
  // FUN-051: a rule about dates works in day numbers, which nobody reads. Say what they are.
  const dated = [...new Set([...fieldsIn(rule.left), ...fieldsIn(rule.right)])]
    .map(name => [name, texts.get(normaliseName(name))] as const)
    .filter(([, shown]) => shown !== undefined && readNumberOrPercentage(shown) === null && readDate(shown) !== null);
  if (dated.length > 0 && outcome.outcome === 'broken') {
    throw new OracleError(`${outcome.detail} In dates: the screen gives ${isoDate(outcome.left)} where the rule gives ${isoDate(outcome.right)} `
      + `(${dated.map(([name, shown]) => `${name} shown as '${shown}'`).join(', ')}).`);
  }
  throw new OracleError(outcome.detail);
}


/**
 * Checks a rule about what a submission must be refused.
 *
 * The commonest serious defect there is: a form disables its own submit button when a value
 * breaks a rule, and the handler behind it has no equivalent check, so anything that is not a
 * browser is accepted. Nothing on the screen is wrong — the screen is doing its job — and no
 * amount of reading figures finds it.
 *
 * Which form is used is decided by the fields the rule names, not by taking the first form on
 * the page. A page with a search box above the form that matters would otherwise have its
 * search submitted instead, and a wrong submission gets refused, which this check would then
 * report as the server enforcing a rule it has never heard of. Where no form holds the named
 * fields, or more than one does, the result is inconclusive naming them.
 *
 * It sends a request. That makes it the one rule kind that changes the application when the
 * application is wrong, which is exactly the case it exists to detect, so it runs only where
 * the run is authorised to interact.
 */
export async function checkSubmissionRule(page: Page, rule: SubmissionRule): Promise<void> {
  const first = rule.first ?? [];
  // One form has to carry every field any submission in the sequence names: a `first` sent to
  // a different form than the rule's is a different sequence from the one written.
  const wanted = [...new Set([...first.flat(), ...rule.submit].map(([field]) => field))];

  const forms = await page.evaluate((names: string[]) => {
    const folded = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
    const target = names.map(folded);
    return Array.from(document.querySelectorAll('form')).map((form, index) => {
      // Folded name → the name the form itself declares. The override has to be keyed by the
      // form's own spelling, or the field keeps its value and the forced one rides along as an
      // extra key: a submission that goes out looking right and carries nothing the rule asked
      // for, which the endpoint then accepts or refuses for reasons of its own.
      const held = new Map<string, string>();
      for (const control of Array.from(form.elements)) {
        const name = (control as HTMLInputElement).name;
        if (name && !held.has(folded(name))) held.set(folded(name), name);
      }
      return { index, holdsAll: target.every(name => held.has(name)),
               declared: [...held], names: [...held.values()] };
    });
  }, wanted);

  const candidates = forms.filter(form => form.holdsAll);

  if (candidates.length === 0) {
    const offered = [...new Set(forms.flatMap(form => form.names))].sort();
    throw new InconclusiveError(
      `Not evaluated: no form on this screen carries ${wanted.map(f => `'${f}'`).join(', ')}, `
      + `which ${rule.id} submits. The fields this screen's forms do carry: `
      + `${offered.length === 0 ? 'none at all' : offered.map(f => `'${f}'`).join(', ')}. `
      + 'A submission cannot be sent to a form that would not accept it.'
    );
  }

  if (candidates.length > 1) {
    throw new InconclusiveError(
      `Not evaluated: ${candidates.length} forms on this screen carry every field `
      + `${rule.id} submits, and sending to the wrong one would be refused for the wrong `
      + 'reason — which would read exactly like the rule being enforced. Name the fields more '
      + 'precisely, or state the rule against a screen with one such form.'
    );
  }

  const declared = new Map(candidates[0]!.declared);
  // `{unique}` is one value made fresh for this evaluation and shared by every submission in it,
  // so a rule that a reference or an email may be used only once can repeat a value no earlier
  // run has used: `first code = R-{unique}` then `submit code = R-{unique}`. `{UNIQUE}` is the
  // same value in capitals, for a rule that the repeat must be caught whatever its case.
  const token = `qanxt${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const withToken = (value: string) => relativeDates(value.replace(/\{unique\}/g, token).replace(/\{UNIQUE\}/g, token.toUpperCase()));
  const overridesFor = (assignments: Array<[string, string]>) => {
    const result: Record<string, string> = {};
    // Keyed by the form's own spelling, which is how the form was matched in the first place.
    for (const [field, value] of assignments) result[declared.get(normaliseName(field)) ?? field] = withToken(value);
    return result;
  };
  const overrides = overridesFor(rule.submit);

  if (rule.together !== undefined) return await checkSimultaneous(page, rule, candidates[0]!.index, overrides);
  if (rule.once !== undefined && rule.once.length > 0) return await checkRetry(page, rule, rule.once, candidates[0]!.index, overrides);

  // The sequence before the submission under test. Each must be accepted, or the situation the
  // rule describes never arose and its last step says nothing: a daily total that was never
  // reached cannot be over the limit.
  const describe = (assignments: Array<[string, string]>) => assignments.map(([f, v]) => `${f}=${v}`).join(', ');
  // A figure the rule cannot read stops it before anything at all is sent, sequence included.
  if (first.length > 0) await readFiguresElsewhere(page, rule);
  for (const [index, assignments] of first.entries()) {
    const prior = await submitDirectly(page, {
      form: { strategy: 'css', value: 'form', nth: candidates[0]!.index },
      overrides: overridesFor(assignments), rule: rule.means || rule.id, browserRefused: false
    });
    if (prior.verdict !== 'accepted') {
      throw new InconclusiveError(
        `Not evaluated: ${rule.id} first submits ${describe(assignments)} (submission ${index + 1} of `
        + `${first.length + 1}), and it was ${prior.verdict} rather than accepted, so the sequence the rule `
        + `describes never happened and its last step would say nothing. ${prior.detail}`);
    }
  }
  const sequence = first.length === 0 ? '' : `after first submitting ${first.map(a => describe(a)).join(', then ')} `
    + `(${first.length === 1 ? 'accepted' : `each accepted`}), `;

  // Read before the submission under test is sent, and after any sequence before it, so the
  // comparison is about that submission alone. A figure the screen does not show stops the rule
  // while it has still changed nothing.
  const before = await readFiguresElsewhere(page, rule);

  const send = () => submitDirectly(page, {
    form: { strategy: 'css', value: 'form', nth: candidates[0]!.index },
    overrides,
    rule: rule.means || rule.id, browserRefused: false
  });
  const outcome = await send();

  const submitted = rule.submit.map(([field, value]) => `${field}=${value}`).join(', ');

  if (outcome.verdict === 'failed') {
    // Neither verdict is true: the application did not accept the value and did not reject it.
    throw new OracleError(
      `${rule.means || rule.id} — submitting ${submitted} made the application fail rather than `
      + `decide. ${outcome.detail}`
    );
  }

  if (outcome.verdict === rule.mustBe) {
    if (before.length === 0) return;
    const after = await readFiguresElsewhere(page, rule);
    const moved = movement(before, after);
    if (moved.length === 0) return;

    // Something else in the same session may have moved the figure between the two readings:
    // another test paying from the same account, a scheduled job, interest posting. So the
    // change counts only where it reproduces — the same submission sent again moves the same
    // figure by the same amount. A false "your refusal still moved money" is the worst report
    // this check could make, and one coincidence is easy where two identical ones are not.
    const againBefore = await readFiguresElsewhere(page, rule);
    const again = await send();
    const againAfter = await readFiguresElsewhere(page, rule);
    const reproduced = again.verdict === outcome.verdict
      && moved.every(change => movement(againBefore, againAfter)
        .some(other => other.field === change.field && other.screen === change.screen
          && Math.abs(other.delta - change.delta) < 0.005));
    if (!reproduced) {
      throw new InconclusiveError(
        `Not evaluated: ${moved.map(m => `'${m.field}' on ${m.screen}`).join(', ')} changed `
        + `after submitting ${submitted}, and sending the same submission again did not change `
        + 'it the same way, so the change cannot be put down to the submission. Something else '
        + 'may have moved it between the readings.');
    }

    throw new OracleError(
      `${rule.means || rule.id} — submitting ${submitted} was ${outcome.verdict}, as the rule `
      + 'says, and it still changed what the application holds: '
      + moved.map(change => `'${change.field}' on ${change.screen} read `
          + `${change.before} before the submission and ${change.after} after it`).join('; ')
      + `. The rule says ${moved.length === 1 ? 'it' : 'they'} must stay unchanged. Sending the `
      + 'same submission again moved it by the same amount, so the change is the submission\'s. '
      + `${outcome.detail}`
    );
  }

  throw new OracleError(
    `${rule.means || rule.id} — ${sequence}submitting ${submitted} was ${outcome.verdict} where the rule `
    + `says it must be ${rule.mustBe}. ${outcome.detail}`
  );
}


/**
 * Sends `together` copies of one submission at the same instant and counts how many the
 * application accepted.
 *
 * A check that reads the balance, decides and then writes lets every copy read the same
 * balance before any of them writes, so two payments the account can afford one at a time are
 * both taken. One submission at a time never shows it. The owner states how many may be
 * accepted; more than that is the defect, with every answer as evidence.
 *
 * None accepted is not a pass: the situation the rule describes (the account paying at all)
 * never arose, so it says nothing. The form is read once and every copy carries the same
 * fields, so the copies differ only in arriving together.
 */
async function checkSimultaneous(page: Page, rule: SubmissionRule, formIndex: number, overrides: Record<string, string>): Promise<void> {
  const copies = rule.together!;
  const allowed = rule.acceptedAtMost!;
  const submitted = rule.submit.map(([field, value]) => `${field}=${value}`).join(', ');
  const outcomes = await Promise.all(Array.from({ length: copies }, () => submitDirectly(page, {
    form: { strategy: 'css', value: 'form', nth: formIndex }, overrides, rule: rule.means || rule.id, browserRefused: false
  })));
  const accepted = outcomes.filter(o => o.verdict === 'accepted').length;
  const failed = outcomes.filter(o => o.verdict === 'failed').length;
  const answers = outcomes.map((o, i) => `copy ${i + 1}: ${o.verdict} (${o.status})`).join('; ');

  if (accepted > allowed) {
    throw new OracleError(
      `${rule.means || rule.id} — ${copies} copies of ${submitted} sent at the same instant and `
      + `${accepted} were accepted, where the rule allows at most ${allowed}. Each copy was decided as if `
      + 'the others had not happened: the check reads, decides and then writes, so simultaneous requests all '
      + `pass it. ${answers}.`);
  }
  if (failed > 0) {
    throw new OracleError(
      `${rule.means || rule.id} — of ${copies} copies of ${submitted} sent at the same instant, ${failed} made the `
      + `application fail rather than decide. ${answers}.`);
  }
  if (accepted === 0) {
    throw new InconclusiveError(
      `Not evaluated: none of ${copies} copies of ${submitted} sent together was accepted, so the application `
      + `never took even one and the rule about how many it may take says nothing. ${answers}.`);
  }
}

/**
 * INT-006: the submission, then the same request again, as a client that never heard the first
 * answer would send it. The first answer is set aside unread, which is what a timeout does to it;
 * the server cannot tell this apart from a real lost answer, because the request is the same,
 * hidden fields included. The submission must move a figure the rule names (or there is nothing
 * to repeat) and the retry must not move it again by the same amount.
 */
async function checkRetry(page: Page, rule: SubmissionRule, once: Array<{ field: string; screen: string }>,
  formIndex: number, overrides: Record<string, string>): Promise<void> {
  const says = 'changes once, retry included';
  const submitted = rule.submit.map(([field, value]) => `${field}=${value}`).join(', ');
  const send = () => submitDirectly(page, { form: { strategy: 'css', value: 'form', nth: formIndex }, overrides, rule: rule.means || rule.id, browserRefused: false });
  const before = await readFiguresElsewhere(page, rule, once, says);
  const first = await send();
  if (first.verdict !== 'accepted') {
    throw new OracleError(`${rule.means || rule.id} — submitting ${submitted} was ${first.verdict} where the rule says it must be accepted. ${first.detail}`);
  }
  const between = await readFiguresElsewhere(page, rule, once, says);
  const moved = movement(before, between);
  if (moved.length === 0) {
    throw new InconclusiveError(`Not evaluated: submitting ${submitted} was accepted and changed none of ${once.map(o => `'${o.field}' on ${o.screen}`).join(', ')}, `
      + 'so whether a retry repeats it cannot be seen.');
  }
  const retry = await send();
  const after = await readFiguresElsewhere(page, rule, once, says);
  const again = movement(between, after);
  const repeated = moved.filter(change => again.some(other => other.field === change.field && other.screen === change.screen && Math.abs(other.delta - change.delta) < 0.005));
  const said = (changes: ReturnType<typeof movement>) => changes.map(c => `'${c.field}' on ${c.screen} ${c.before} → ${c.after}`).join('; ');
  if (repeated.length > 0) {
    throw new OracleError(`${rule.means || rule.id} — submitting ${submitted} was accepted (${said(moved)}), and the same request sent again, `
      + `as a client that never heard the answer would send it, was ${retry.verdict} and made the same change a second time (${said(again)}). `
      + 'A retry after a lost answer takes the action twice; an idempotency key the server remembers, or a token used once, stops it.');
  }
  if (again.length > 0) {
    throw new InconclusiveError(`Not evaluated: after the retry ${said(again)}, which is not the change the submission made, so it cannot be put down to the retry. Something else may have moved it.`);
  }
}

/** The figures that differ between two readings, with how far each moved. */
function movement(before: readonly FigureElsewhere[], after: readonly FigureElsewhere[]) {
  return before.flatMap((figure, index) => {
    const now = after[index]!;
    return figure.value === now.value ? [] : [{
      field: figure.field, screen: figure.screen, before: figure.text, after: now.text,
      delta: now.value - figure.value
    }];
  });
}

/** One figure an `unchanged` line names, as another screen showed it. */
interface FigureElsewhere { field: string; screen: string; text: string; value: number }

/**
 * Reads every figure a rule's `unchanged` lines name, each off its own screen, in a second tab
 * of the same browser session so the page the submission is sent from is left where it was.
 *
 * A figure the screen does not show, or shows twice with two values, stops the rule as
 * inconclusive naming it — before the submission when this is the first reading, so nothing
 * has been sent. A rule that passed because its figure was never found would be a refusal
 * nobody checked the consequences of, which is the exact gap this clause exists to close.
 */
async function readFiguresElsewhere(page: Page, rule: SubmissionRule, lines = rule.unchanged,
  says = 'must stay unchanged'): Promise<FigureElsewhere[]> {
  if (lines.length === 0) return [];
  const figures: FigureElsewhere[] = [];
  const tab = await page.context().newPage();
  try {
    for (const { field, screen } of lines) {
      const address = new URL(screen, page.url()).toString();
      const response = await tab.goto(address, { waitUntil: 'domcontentloaded', timeout: 15000 });
      const status = response?.status() ?? 0;
      if (status >= 400) {
        throw new InconclusiveError(
          `Not evaluated: ${rule.id} says '${field}' on ${screen} ${says}, and that `
          + `screen answered ${status}, so there was nothing to compare.`);
      }
      const raw = await readNamedValues(tab);
      const { values, ambiguous } = namedValuesFrom(raw);
      const name = normaliseName(field);
      const value = values.get(name);
      if (value === undefined) {
        const shown = [...values.keys()].sort();
        throw new InconclusiveError(
          `Not evaluated: ${rule.id} says '${field}' on ${screen} ${says}, and `
          + (ambiguous.includes(name)
            ? 'that screen shows it more than once with different figures.'
            : `that screen does not show it. The figures it does show: `
              + `${shown.length === 0 ? 'none' : shown.map(n => `'${n}'`).join(', ')}.`));
      }
      const text = raw.find(candidate => normaliseName(candidate.name) === name)?.text ?? String(value);
      figures.push({ field, screen, text: text.trim(), value });
    }
  } finally {
    await tab.close().catch(() => undefined);
  }
  return figures;
}


/**
 * FUN-076: the values a calculation rule reads off other screens, by normalised name. Each
 * screen is opened in a tab of its own, so the rule's screen stays as it was read. Anything that
 * keeps a value from being read — another origin, an error answer, no such table, an empty cell
 * in a summed column — is not evaluated with the reason, never a zero.
 */
export async function readSources(page: Page, rule: CalculationRule): Promise<Map<string, number>> {
  const read = new Map<string, number>();
  if (!rule.sources || rule.sources.length === 0) return read;
  const here = new URL(page.url());
  const tab = await page.context().newPage();
  try {
    for (const source of rule.sources) {
      const filled = source.screen.replace(/\{id\}|:id\b/g, () => idFromAddress(rule.screen, here.pathname) ?? '{id}');
      const url = new URL(filled, here);
      const said = `${rule.id} reads '${source.name}' from ${source.screen}`;
      if (source.kind === 'json') { read.set(normaliseName(source.name), await readJsonSource(tab, url, here, source, said)); continue; }
      if (url.origin !== here.origin) throw new InconclusiveError(`Not evaluated: ${said}, which is not on this application.`);
      const response = await tab.goto(url.toString(), { waitUntil: 'domcontentloaded', timeout: 15000 });
      const status = response?.status() ?? 0;
      if (status === 0 || status >= 400) throw new InconclusiveError(`Not evaluated: ${said}, and that screen answered ${status || 'nothing'}.`);
      await tab.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => undefined);
      if (source.kind === 'figure') {
        // INT-003: one value, read the way the rule's own screen is read, with the same refusal of
        // a name the screen gives two different figures.
        const { values, ambiguous } = namedValuesFrom(await readNamedValues(tab));
        const wanted = normaliseName(source.field!);
        if (ambiguous.includes(wanted)) throw new InconclusiveError(`Not evaluated: ${said}, and that screen shows '${source.field}' with two different figures.`);
        const value = values.get(wanted);
        if (value === undefined) {
          throw new InconclusiveError(`Not evaluated: ${said}, and that screen shows no figure called '${source.field}'. `
            + `It shows: ${[...values.keys()].slice(0, 12).map(k => `'${k}'`).join(', ') || 'no named figures'}.`);
        }
        read.set(normaliseName(source.name), value);
        continue;
      }
      const table = await readTable(tab, source.table);
      if ('problem' in table) throw new InconclusiveError(`Not evaluated: ${said} — ${table.problem}.`);
      if (source.kind === 'count') { read.set(normaliseName(source.name), table.rows.length); continue; }
      const column = normaliseName(source.column!);
      if (!table.headings.some(h => normaliseName(h) === column)) {
        throw new InconclusiveError(`Not evaluated: ${said}, and the table '${source.table}' has no column '${source.column}'. `
          + `Its columns: ${table.headings.map(h => `'${h}'`).join(', ')}.`);
      }
      let sum = 0;
      for (const [index, row] of table.rows.entries()) {
        const figure = readNumberOrPercentage(row.get(column) ?? '');
        if (figure === null) {
          throw new InconclusiveError(`Not evaluated: ${said}, and row ${index + 1} of '${source.table}' has no figure in '${source.column}' `
            + `('${row.get(column) ?? ''}'), so the sum is not known.`);
        }
        sum += figure;
      }
      read.set(normaliseName(source.name), Math.round(sum * 1e6) / 1e6);
    }
  } finally {
    await tab.close().catch(() => undefined);
  }
  return read;
}

/**
 * INT-022: the origins of other systems a rule may read a JSON value from, set by the operator
 * (QANXT_RULE_SOURCE_ORIGINS, comma-separated). A rule is written by whoever edits a project; the
 * worker fetching any address a rule names would be a request on their behalf to anywhere, so
 * another system is read only once the operator has named it.
 */
export function allowedRuleOrigins(value = process.env.QANXT_RULE_SOURCE_ORIGINS ?? ''): Set<string> {
  const origins = new Set<string>();
  for (const part of value.split(',')) {
    try { const u = new URL(part.trim()); if (u.protocol === 'http:' || u.protocol === 'https:') origins.add(u.origin); } catch { /* not an address */ }
  }
  return origins;
}

/** The value at a dotted path in a JSON answer: `totals.amount`, `items.0.price`, `items.length` (an array's own property). */
export function valueAtPath(document: unknown, path: string): { value: number } | { problem: string } {
  let at: unknown = document;
  const walked: string[] = [];
  for (const part of path.split('.')) {
    if (at === null || typeof at !== 'object' || !(part in (at as Record<string, unknown>))) {
      return { problem: `the answer has nothing at '${[...walked, part].join('.')}'` };
    }
    at = (at as Record<string, unknown>)[part];
    walked.push(part);
  }
  if (typeof at === 'number' && Number.isFinite(at)) return { value: at };
  if (typeof at === 'string') { const n = readNumberOrPercentage(at); if (n !== null) return { value: n }; }
  return { problem: `the value at '${path}' is ${JSON.stringify(at)?.slice(0, 60) ?? 'undefined'}, which is not a figure` };
}

async function readJsonSource(tab: Page, url: URL, here: URL, source: SourceValue, said: string): Promise<number> {
  if (url.origin !== here.origin && !allowedRuleOrigins().has(url.origin)) {
    throw new InconclusiveError(`Not evaluated: ${said}, which is another system (${url.origin}) the operator has not allowed. `
      + 'Name its origin in QANXT_RULE_SOURCE_ORIGINS on the worker to have it read.');
  }
  // Through the browser context's own request client, so this application's session goes with a
  // request to it and nothing of it goes to another origin.
  const response = await tab.context().request.get(url.toString(), { timeout: 15000, failOnStatusCode: false, maxRedirects: 0 })
    .catch((e: Error) => { throw new InconclusiveError(`Not evaluated: ${said}, and it could not be reached (${e.message.split('\n')[0]}).`); });
  const status = response.status();
  if (status >= 300) throw new InconclusiveError(`Not evaluated: ${said}, and it answered ${status}.`);
  let document: unknown;
  try { document = await response.json(); } catch {
    throw new InconclusiveError(`Not evaluated: ${said}, and its answer is not JSON (${response.headers()['content-type'] ?? 'no content type'}).`);
  }
  const found = valueAtPath(document, source.field!);
  if ('problem' in found) throw new InconclusiveError(`Not evaluated: ${said} — ${found.problem}.`);
  return found.value;
}

/** The `{id}` of a rule's screen, read from the address the rule is being checked on. */
function idFromAddress(pattern: string, path: string): string | null {
  const parts = pattern.split('?')[0]!.split('/');
  const actual = path.split('/');
  const at = parts.findIndex(part => part === '{id}' || part === ':id');
  return at >= 0 && at < actual.length ? decodeURIComponent(actual[at]!) : null;
}

/** One table as the page renders it: its headings, and each body row's cells by heading. */
export interface ReadTable {
  headings: string[];
  rows: Array<Map<string, string>>;
}

/**
 * Finds the one table a rule names, by test id, caption or id, and reads its rows.
 *
 * Exactly one rendered table has to answer to the name. None, or two, is a problem stated rather
 * than a table guessed at: a rate rule checked against the surcharge table beside the rate card
 * is a wrong answer with arithmetic attached.
 */
export async function readTable(page: Page, name: string): Promise<ReadTable | { problem: string }> {
  const found = await page.evaluate((wanted: string) => {
    const folded = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');
    const textOf = (node: Element) => (node.textContent ?? '').replace(/\s+/g, ' ').trim();
    const rendered = (element: Element) => element instanceof HTMLElement
      ? element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden' : true;
    const target = folded(wanted);
    const tables = Array.from(document.querySelectorAll('table')).filter(table => rendered(table) && (
      folded(table.getAttribute('data-testid') ?? '') === target
      || folded(table.id) === target
      || folded(table.querySelector('caption')?.textContent ?? '') === target));
    const names = Array.from(document.querySelectorAll('table'))
      .map(t => t.getAttribute('data-testid') || t.id || textOf(t.querySelector('caption') ?? t).slice(0, 40))
      .filter(Boolean);
    if (tables.length !== 1) return { count: tables.length, names };
    const table = tables[0]!;
    const headRow = table.querySelector('thead tr') ?? table.querySelector('tr');
    const headings = headRow === null ? [] : Array.from(headRow.children).map(textOf);
    const bodyRows = Array.from(table.querySelectorAll('tr'))
      .filter(row => row !== headRow && row.closest('thead') === null && rendered(row));
    return { count: 1, names, headings, rows: bodyRows.map(row => Array.from(row.children).map(textOf)) };
  }, name);

  if (found.count !== 1) {
    return { problem: found.count === 0
      ? `this screen has no table called '${name}'. Tables it does have: `
        + `${found.names.length === 0 ? 'none' : found.names.map(n => `'${n}'`).join(', ')}`
      : `this screen has ${found.count} tables answering to '${name}', so which one the rule means is not known` };
  }
  const headings = found.headings!;
  if (headings.length === 0 || headings.some(h => h === '')) {
    return { problem: `the table '${name}' has a column with no heading, so a cell cannot be named` };
  }
  return {
    headings,
    rows: found.rows!.map(cells => new Map(headings.map((heading, i) => [normaliseName(heading), cells[i] ?? '']))),
  };
}

/**
 * Checks a rule about a table's rows, and across them. See `TableRule`.
 *
 * Every row the rule can be asked of is asked. One broken row fails the step, naming the row and
 * the arithmetic. A row that could not be evaluated — an empty cell, an address that answered
 * 404, a figure the opened screen does not show — keeps the whole rule from passing: a rule that
 * held on three rows of four was not observed to hold.
 */
export async function checkTableRule(page: Page, rule: TableRule): Promise<void> {
  const tableAddress = page.url();
  const table = await readTable(page, rule.table);
  if ('problem' in table) throw new InconclusiveError(`Not evaluated: ${rule.id} — ${table.problem}.`);
  if (table.rows.length === 0) {
    throw new InconclusiveError(`Not evaluated: the table '${rule.table}' has no rows, so ${rule.id} has nothing to be asked of.`);
  }

  const numeric = table.rows.map(row => {
    const figures = new Map<string, number>();
    for (const [column, text] of row) {
      const value = readNumberOrPercentage(text);
      if (value !== null) figures.set(column, value);
    }
    return figures;
  });
  const label = (index: number) => `row ${index + 1} (${[...table.rows[index]!.values()][0] || 'unlabelled'})`;

  let tableScreen: { values: Map<string, number>; texts: Map<string, string> } | null = null;
  const results: Array<{ index: number; outcome: RuleOutcome }> = [];
  try {
    for (let index = 0; index < table.rows.length; index += 1) {
      if (!rowIsAskable(rule, table.rows.length, index)) continue;
      let screen: { values: Map<string, number>; texts: Map<string, string> };
      if (rule.open === null) {
        tableScreen ??= namedValuesFrom(await readNamedValues(page));
        screen = tableScreen;
      } else {
        const target = openAddressFor(rule, table.rows[index]!, tableAddress);
        if ('problem' in target) {
          results.push({ index, outcome: { outcome: 'cannotTell', missing: [], found: [], detail: target.problem } });
          continue;
        }
        const url = new URL(target.address, tableAddress);
        if (url.origin !== new URL(tableAddress).origin) {
          results.push({ index, outcome: { outcome: 'cannotTell', missing: [], found: [],
            detail: `${target.address} is not on this application` } });
          continue;
        }
        const response = await page.goto(url.toString(), { waitUntil: 'domcontentloaded' });
        const status = response?.status() ?? 0;
        if (status === 0 || status >= 400) {
          results.push({ index, outcome: { outcome: 'cannotTell', missing: [], found: [],
            detail: `${url.pathname}${url.search} answered ${status || 'nothing'}` } });
          continue;
        }
        screen = namedValuesFrom(await readNamedValues(page));
      }
      results.push({ index, outcome: checkRule(rule, screen.values, screen.texts, cellsForRow(numeric, index)) });
    }
  } finally {
    if (rule.open !== null && page.url() !== tableAddress) {
      await page.goto(tableAddress, { waitUntil: 'domcontentloaded' }).catch(() => undefined);
    }
  }

  const broken = results.filter(r => r.outcome.outcome === 'broken');
  if (broken.length > 0) {
    throw new OracleError(`${rule.means || rule.id} does not hold on ${broken.length} of `
      + `${results.length} row(s) of '${rule.table}': `
      + broken.map(r => `${label(r.index)}: ${r.outcome.detail}`).join(' '));
  }
  const untold = results.filter(r => r.outcome.outcome === 'cannotTell');
  if (untold.length > 0) {
    throw new InconclusiveError(`Not evaluated in full: ${rule.id} could not be asked of `
      + `${untold.length} of ${results.length} row(s) of '${rule.table}' — `
      + untold.map(r => `${label(r.index)}: ${r.outcome.detail}`).join(' ')
      + ' A rule that held on some rows and was not asked of the rest was not observed to hold.');
  }
  const held = results.filter(r => r.outcome.outcome === 'held');
  if (held.length === 0) {
    throw new InconclusiveError(`Not evaluated: ${rule.id} applies to no row of '${rule.table}'`
      + (results.length > 0 ? ` (${results.map(r => r.outcome.detail).join(' ')})` : '') + '.');
  }
}
