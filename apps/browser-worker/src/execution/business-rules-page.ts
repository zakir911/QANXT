import type { Page } from 'playwright';
import { readNumberOrPercentage } from './calculation-oracles.js';
import {
  checkRule, normaliseName, parseRules, rulesFor, type SubmissionRule
} from './business-rules.js';
import { InconclusiveError, OracleError, submitDirectly } from './form-oracles.js';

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

    const value = readNumberOrPercentage(candidate.text);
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

  const { values, ambiguous, texts } = namedValuesFrom(await readNamedValues(page));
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
  const overridesFor = (assignments: Array<[string, string]>) => {
    const result: Record<string, string> = {};
    // Keyed by the form's own spelling, which is how the form was matched in the first place.
    for (const [field, value] of assignments) result[declared.get(normaliseName(field)) ?? field] = value;
    return result;
  };
  const overrides = overridesFor(rule.submit);

  // The sequence before the submission under test. Each must be accepted, or the situation the
  // rule describes never arose and its last step says nothing: a daily total that was never
  // reached cannot be over the limit.
  const describe = (assignments: Array<[string, string]>) => assignments.map(([f, v]) => `${f}=${v}`).join(', ');
  // A figure the rule cannot read stops it before anything at all is sent, sequence included.
  if (first.length > 0) await readFiguresElsewhere(page, rule);
  for (const [index, assignments] of first.entries()) {
    const prior = await submitDirectly(page, {
      form: { strategy: 'css', value: 'form', nth: candidates[0]!.index },
      overrides: overridesFor(assignments), rule: rule.means || rule.id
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
    rule: rule.means || rule.id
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
async function readFiguresElsewhere(page: Page, rule: SubmissionRule): Promise<FigureElsewhere[]> {
  if (rule.unchanged.length === 0) return [];
  const figures: FigureElsewhere[] = [];
  const tab = await page.context().newPage();
  try {
    for (const { field, screen } of rule.unchanged) {
      const address = new URL(screen, page.url()).toString();
      const response = await tab.goto(address, { waitUntil: 'domcontentloaded', timeout: 15000 });
      const status = response?.status() ?? 0;
      if (status >= 400) {
        throw new InconclusiveError(
          `Not evaluated: ${rule.id} says '${field}' on ${screen} must stay unchanged, and that `
          + `screen answered ${status}, so there was nothing to compare.`);
      }
      const raw = await readNamedValues(tab);
      const { values, ambiguous } = namedValuesFrom(raw);
      const name = normaliseName(field);
      const value = values.get(name);
      if (value === undefined) {
        const shown = [...values.keys()].sort();
        throw new InconclusiveError(
          `Not evaluated: ${rule.id} says '${field}' on ${screen} must stay unchanged, and `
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
