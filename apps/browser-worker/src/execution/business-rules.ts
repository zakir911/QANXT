/**
 * Business rules an application's owner states, so the product can check them.
 *
 * ## The gap this closes
 *
 * An invoice adds a fuel surcharge to the gross amount. The company's rule is that it goes on
 * the net. Nothing on the page is broken, no error appears, every field validates, and the
 * arithmetic is internally consistent — the total really is the sum of its lines. The only
 * way to know it is wrong is to have been told the rule.
 *
 * Five of the defects planted in the freight lab are that shape: a surcharge on gross rather
 * than net, a rate band boundary off by one, duty computed without freight, a credit note
 * exceeding the invoice it credits, a credit limit that does not hold. No testing tool finds
 * any of them unaided, and the product's own measurement has carried them as misses for weeks
 * without being able to say why in one sentence.
 *
 * So the owner writes them down, and this reads what they wrote.
 *
 * ## What a rule looks like
 *
 *     rule SURCHARGE_ON_NET
 *       on      /billing/invoices/new
 *       means   The fuel surcharge applies to the net amount, not the gross.
 *       expect  surcharge == net * 0.085
 *       within  0.01
 *
 * `on` is the screen. `means` is for the person reading the report, never parsed. `expect` is
 * the rule itself, and `within` is the rounding it tolerates.
 *
 * ## Three outcomes, not two
 *
 * A rule holds, or it is broken, or **it could not be told** — and the third is the one that
 * makes this honest. If the page does not show a field the rule names, the answer is not a
 * pass and not a failure: it is "I could not find `net` on this screen", with the names it
 * did find. A rule that quietly passes because its field was missing is worse than no rule,
 * because somebody is relying on it.
 *
 * ## No eval
 *
 * The expression is tokenised and parsed into a tree, and the tree is walked. Running a
 * customer's text through `eval` would be a remote code execution hole in a product whose job
 * is finding them, and there is no version of that trade that is worth making.
 */

// ---------------------------------------------------------------------------
// The parsed shape
// ---------------------------------------------------------------------------

export type Comparison = '==' | '!=' | '<=' | '>=' | '<' | '>';

/**
 * How a field name in a rule is matched to a name on a screen: letters and digits only, folded
 * to lower case.
 *
 * `Fuel surcharge`, `fuelSurcharge`, `fuel_surcharge` and `FUEL-SURCHARGE` are one name, so the
 * owner can write the rule the way the screen reads or the way the code reads and get the same
 * answer. `surcharge` is a **different** name and does not match `Fuel surcharge`: matching on
 * a fragment is how a rule about the order total silently gets checked against the line total.
 */
export const normaliseName = (name: string): string =>
  String(name ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');

export type Expression =
  | { kind: 'number'; value: number }
  | { kind: 'field'; name: string }
  | { kind: 'binary'; operator: '+' | '-' | '*' | '/'; left: Expression; right: Expression }
  | { kind: 'negate'; of: Expression }
  /** One of a fixed set of functions, see {@link RULE_FUNCTIONS}. Never a name the rule invents. */
  | { kind: 'call'; fn: RuleFunction; args: Expression[] };

/**
 * The functions a rule may use, each with how many arguments it takes.
 *
 * Policies are written in these words: chargeable weight is the higher of actual and
 * volumetric (max), a payout is capped at the limit (min), weight is rounded up to the
 * carrier's half kilo (ceil with a step), overtime is paid only above the threshold
 * (max(0, hours - threshold)). Without them each of those needed two rules with `when` lines
 * or could not be written at all. A fixed table and not a lookup of any name, so a rule
 * cannot reach anything that is not arithmetic.
 */
export const RULE_FUNCTIONS = {
  max: { min: 2, max: 20, means: 'the largest of its arguments' },
  min: { min: 2, max: 20, means: 'the smallest of its arguments' },
  abs: { min: 1, max: 1, means: 'the size of a figure, ignoring its sign' },
  ceil: { min: 1, max: 2, means: 'rounded up, to a whole number or to the step given second' },
  floor: { min: 1, max: 2, means: 'rounded down, to a whole number or to the step given second' },
  round: { min: 1, max: 2, means: 'rounded to the nearest whole number or step given second, halves up' },
  roundeven: { min: 1, max: 2, means: 'rounded to the nearest whole number or step, halves to the even neighbour (banker\'s rounding)' },
  truncate: { min: 1, max: 2, means: 'cut to a whole number or step, towards zero' },
  // FUN-051: dates. A date the screen shows is read as a day number, so `due == start + 30` and
  // these need nothing else. A month or year added to a day the target month lacks lands on that
  // month's last day: 31 January plus one month is 28 or 29 February, never 3 March.
  addmonths: { min: 2, max: 2, means: 'the date the given number of months later, kept inside a shorter month' },
  addyears: { min: 2, max: 2, means: 'the date the given number of years later; 29 February becomes 28 February' },
  endofmonth: { min: 1, max: 1, means: 'the last day of the date\'s month' }
} as const;

const DAY_MS = 86_400_000;
/** A calendar date as a day number: days since 1 January 1970. */
export const dayNumber = (year: number, month: number, day: number): number | null => {
  const at = Date.UTC(year, month - 1, day);
  const back = new Date(at);
  return back.getUTCFullYear() === year && back.getUTCMonth() === month - 1 && back.getUTCDate() === day ? at / DAY_MS : null;
};
/** A day number as 2027-01-31. */
export const isoDate = (days: number): string => new Date(days * DAY_MS).toISOString().slice(0, 10);

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const monthOf = (word: string): number | null => {
  const at = MONTHS.indexOf(word.toLowerCase().slice(0, 3));
  return at < 0 || !/^[a-z]+\.?$/i.test(word) || (word.replace('.', '').length > 3 && !/^(january|february|march|april|may|june|july|august|september|sept|october|november|december)$/i.test(word.replace('.', ''))) ? null : at + 1;
};

/**
 * FUN-051: a date a screen shows, as a day number, or null when the text is not one date that can
 * be read only one way. 2027-01-31, 31 Jan 2027, 31 January 2027 and January 31, 2027 are read.
 * 01/02/2027 is not: it is the 1st of February in one country and the 2nd of January in another,
 * and a rule checked against the wrong one would report a correct screen as broken.
 */
export function readDate(text: string | undefined): number | null {
  const t = String(text ?? '').trim().replace(/\s+/g, ' ');
  let m = /^(\d{4})-(\d{2})-(\d{2})(?:T[\d:.]+Z?)?$/.exec(t);
  if (m) return dayNumber(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /^(?:[A-Za-z]+,? )?(\d{1,2})(?:st|nd|rd|th)? ([A-Za-z]+\.?),? (\d{4})$/.exec(t);
  if (m) { const month = monthOf(m[2]!); return month === null ? null : dayNumber(Number(m[3]), month, Number(m[1])); }
  m = /^(?:[A-Za-z]+,? )?([A-Za-z]+\.?) (\d{1,2})(?:st|nd|rd|th)?,? (\d{4})$/.exec(t);
  if (m) { const month = monthOf(m[1]!); return month === null ? null : dayNumber(Number(m[3]), month, Number(m[2])); }
  return null;
}

const addMonths = (days: number, months: number): number => {
  if (!Number.isInteger(days) || !Number.isInteger(months)) return Number.NaN;
  const d = new Date(days * DAY_MS);
  const total = d.getUTCFullYear() * 12 + d.getUTCMonth() + months;
  const year = Math.floor(total / 12);
  const month = total - year * 12;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return Date.UTC(year, month, Math.min(d.getUTCDate(), last)) / DAY_MS;
};
export type RuleFunction = keyof typeof RULE_FUNCTIONS;
const isRuleFunction = (name: string): name is RuleFunction => Object.prototype.hasOwnProperty.call(RULE_FUNCTIONS, name);

/** A condition that decides whether a rule applies to the screen in front of it. */
export interface RulePrecondition {
  /** The name of something the screen shows, as the owner wrote it. */
  field: string;
  /** The text it must read, compared without case. */
  is: string;
  /** True for `is not`. */
  negated: boolean;
}

/** What every rule carries, whatever kind it is. */
export interface RuleIdentity {
  id: string;
  /** The screen the rule is about, as the owner wrote it. */
  screen: string;
  /** What the rule means, in the owner's words. Printed in reports, never parsed. */
  means: string;
  /**
   * What has to be true of the screen for the rule to apply at all. Null when the rule applies
   * to every instance of its screen.
   *
   * Customs duty is the case that forced this. On a shipment whose incoterm includes freight,
   * the value for duty is goods plus freight; on one where it does not, goods alone is correct.
   * The same screen renders both, so a rule without a precondition would report every FOB
   * declaration as a defect — a false failure, which is the one outcome this product cannot
   * afford.
   */
  when: RulePrecondition | null;
  /** The line the rule started on, so a problem can be pointed at. */
  line: number;
  /** The rule as written, for the report. */
  expression: string;
}

/**
 * A rule about the figures a screen shows: `expect fuelSurcharge == invoiceNet * 0.115`.
 *
 * Checked by reading the screen, with no submission and nothing changed. The great majority of
 * stated rules are this kind.
 */
export interface CalculationRule extends RuleIdentity {
  kind: 'calculation';
  comparison: Comparison;
  left: Expression;
  right: Expression;
  /** Rounding this rule tolerates. Money needs it; a count does not. */
  within: number;
  /** FUN-076: values read off other screens, named for the expectation. */
  sources: SourceValue[];
  /**
   * FUN-051: values to put in a field one after another, the rule checked after each:
   * `try start = 2027-01-31, 2028-02-29, 2027-02-28, 2027-12-31`. Month ends, leap days and the
   * turn of a year are where date arithmetic breaks, and a screen showing whatever date it was
   * opened with may never land on one.
   */
  tries?: { field: string; values: string[] };
}

/**
 * FUN-076: a value read off another screen of the same application —
 * `from openOrders = count of orders on /orders?status=Open`, or
 * `from unpaid = sum Amount of invoices on /invoices?status=unpaid` — so a dashboard widget
 * can be compared with the records behind it.
 */
export interface SourceValue {
  name: string;
  /**
   * `count` and `sum` read a table. INT-003: `figure` reads one value another screen shows by
   * name, so a module's total can be held to another's (`from billed = figure Total on
   * /invoices/{id}`). INT-022: `json` reads a value from a JSON answer, on this application or on
   * another system the operator has allowed, so two systems' counts and totals can be compared.
   */
  kind: 'count' | 'sum' | 'figure' | 'json';
  /** The column summed, by heading; absent for a count. */
  column?: string;
  /** The table, for `count` and `sum`; empty otherwise. */
  table: string;
  /** For `figure`, the name the value goes by on that screen; for `json`, its dotted path. */
  field?: string;
  /** The address read. For `json` it may be another system's absolute address. */
  screen: string;
}

/**
 * A rule about what a submission must be refused:
 *
 *     rule CREDIT_NOTE_CAP
 *       on      /billing/credit-notes/new
 *       means   A credit note can never be raised for more than the invoice it credits.
 *       submit  amount = 50000
 *       expect  refused
 *
 * A different shape entirely, and the one that reaches the commonest serious defect there is:
 * the form disables its own submit button and the handler behind it has no equivalent check, so
 * anything that does not go through the browser is accepted. Nothing on the screen is wrong —
 * the screen is doing its job — and no amount of reading figures finds it.
 *
 * This kind **sends a request**, so it only runs where the run is authorised to interact.
 */
export interface SubmissionRule extends RuleIdentity {
  kind: 'submission';
  /** Field name → the value to force, in the order written. */
  submit: Array<[string, string]>;
  /** What the application must do with it. */
  mustBe: 'refused' | 'accepted';
  /**
   * Figures that must read the same on another screen after the submission as before it:
   * `unchanged clearedbalance on /accounts/acc-1001`. This is how a refusal is checked for what
   * it left behind. An endpoint that debits the account and then refuses the payment answers
   * exactly as one that refuses first, and only the account screen tells them apart.
   */
  unchanged: Array<{ field: string; screen: string }>;
  /**
   * INT-006: figures the submission may change once, and its retry must not change again:
   * `once balance on /accounts/acc-1001`. A client that hears nothing back (a timeout, a dropped
   * connection) sends the same request again, and an application without an idempotency check
   * takes the payment twice. The submission is sent, its answer set aside as a lost one would be,
   * and the identical request sent again, hidden fields and all.
   */
  once?: Array<{ field: string; screen: string }>;
  /**
   * Submissions sent, in order, before the one the rule is about, each of which must be
   * accepted: `first payeeId = pay-1, amount = 700.00`. A limit on a day's total is a rule about
   * a sequence — three payments of £700 against a £2,000 daily limit, where the third must be
   * refused — and a single submission cannot ask it. Every `first` being accepted is also the
   * control: it shows this account can pay and that the amount alone is acceptable, so a refusal
   * of the last one is about what the sequence added up to.
   */
  first: Array<Array<[string, string]>>;
  /**
   * How many copies of the submission to send at the same instant: `together 2`. A balance
   * check that reads, decides and then writes lets two simultaneous payments both pass it, and
   * one submission at a time can never show that. With it the verdict is a count,
   * `expect accepted at most 1`, because the question is how many of the simultaneous copies
   * the application let through.
   */
  together?: number;
  /** With `together`: the most copies the business allows to be accepted. */
  acceptedAtMost?: number;
}

/**
 * A rule about the rows of a table, and across them:
 *
 *     rule BOUNDARY_WEIGHT_TAKES_THE_UPPER_BAND
 *       on      /carriers/{id}/rates
 *       means   A weight exactly on a band boundary belongs to the upper band.
 *       each    row of rate-bands
 *       open    /carriers/{id}/quote?weight={row.To (kg)}
 *       expect  ratePerKg == next.ratePerKg
 *
 * The third shape, and the one a rate card, a tax table or a fee schedule needs: the statement
 * compares one row with another (`next.`, `previous.`), or puts a row's own figure to another
 * screen and compares what comes back (`open`). A per-screen rule cannot say either, and bending
 * one to fit a particular table would be fitting the tool to the answer.
 *
 * `row.<column>`, `next.<column>` and `previous.<column>` name a cell by its column heading,
 * folded like every other name. A bare name is a figure on the screen the rule is checked on:
 * the opened one where there is an `open` line, the table's own screen where there is not.
 *
 * Read-only. `open` is a navigation to an address on the same application, never a submission.
 */
export interface TableRule extends RuleIdentity {
  kind: 'table';
  /** The table, by its test id, its caption or its id. */
  table: string;
  /** An address on the same application to open once per row, with `{row.<column>}` filled. */
  open: string | null;
  comparison: Comparison;
  left: Expression;
  right: Expression;
  within: number;
}

export type BusinessRule = CalculationRule | SubmissionRule | TableRule;

/** Which row a name in a table rule refers to, and which column. Null for a screen figure. */
export function rowReference(name: string): { scope: 'row' | 'next' | 'previous'; column: string } | null {
  const match = /^(row|next|previous)\.(.+)$/i.exec(String(name ?? ''));
  if (match === null) return null;
  return { scope: match[1]!.toLowerCase() as 'row' | 'next' | 'previous', column: normaliseName(match[2]!) };
}

/**
 * The key a name is looked up under. A row's cell and a screen figure never share one: a
 * screen that happens to show "Next rate" must not answer for `next.rate`.
 */
export const valueKey = (name: string): string => {
  const reference = rowReference(name);
  return reference === null ? normaliseName(name) : `${reference.scope}:${reference.column}`;
};

export interface RuleProblem {
  line: number;
  /** What was wrong, in terms the person who wrote the file can act on. */
  problem: string;
  /** The text that could not be read. */
  text: string;
}

/** The default rounding for a money comparison: a penny. */
const DEFAULT_WITHIN = 0.01;

// ---------------------------------------------------------------------------
// The expression language
// ---------------------------------------------------------------------------

type Token =
  | { type: 'number'; value: number; at: number }
  | { type: 'field'; name: string; at: number }
  | { type: 'operator'; value: string; at: number };

const OPERATORS = ['==', '!=', '<=', '>=', '<', '>', '+', '-', '*', '/', '(', ')', ','];

/** Splits an expression into tokens, refusing anything it does not recognise. */
export function tokenise(text: string): { tokens: Token[]; problem: string | null } {
  const tokens: Token[] = [];
  let i = 0;

  while (i < text.length) {
    const char = text[i]!;
    if (/\s/.test(char)) { i += 1; continue; }

    // Two-character operators first, so '<=' is not read as '<' then '='.
    const two = text.slice(i, i + 2);
    if (OPERATORS.includes(two)) { tokens.push({ type: 'operator', value: two, at: i }); i += 2; continue; }
    if (OPERATORS.includes(char)) { tokens.push({ type: 'operator', value: char, at: i }); i += 1; continue; }

    const number = /^\d+(\.\d+)?/.exec(text.slice(i));
    if (number) {
      tokens.push({ type: 'number', value: Number(number[0]), at: i });
      i += number[0].length;
      continue;
    }

    // A field name: a letter, then letters, digits, underscores, dashes or dots.
    const name = /^[A-Za-z][A-Za-z0-9_.-]*/.exec(text.slice(i));
    if (name) {
      tokens.push({ type: 'field', name: name[0], at: i });
      i += name[0].length;
      continue;
    }

    return { tokens, problem: `'${char}' is not something a rule can contain (at character ${i + 1})` };
  }

  return { tokens, problem: null };
}

/**
 * Parses `left <comparison> right` into two trees.
 *
 * Recursive descent, so multiplication binds tighter than addition and parentheses work. No
 * `eval`, no `new Function`, nothing that turns the customer's text into code.
 */
export function parseExpression(text: string):
  { comparison: Comparison; left: Expression; right: Expression } | { problem: string } {
  const { tokens, problem } = tokenise(text);
  if (problem !== null) return { problem };
  if (tokens.length === 0) return { problem: 'the rule is empty' };

  let at = 0;
  const peek = () => tokens[at];
  const take = () => tokens[at++];

  const parsePrimary = (): Expression | { problem: string } => {
    const token = peek();
    if (token === undefined) return { problem: 'the rule stops in the middle of a calculation' };

    if (token.type === 'number') { take(); return { kind: 'number', value: token.value }; }
    if (token.type === 'field') {
      take();
      const next = peek();
      if (next?.type === 'operator' && next.value === '(') {
        const fn = token.name.toLowerCase();
        if (!isRuleFunction(fn)) {
          return { problem: `'${token.name}' is not a function a rule can use (it can use ${Object.keys(RULE_FUNCTIONS).join(', ')})` };
        }
        take();
        const args: Expression[] = [];
        for (;;) {
          const arg = parseSum();
          if ('problem' in arg) return arg;
          args.push(arg);
          const separator = peek();
          if (separator?.type === 'operator' && separator.value === ',') { take(); continue; }
          if (separator?.type === 'operator' && separator.value === ')') { take(); break; }
          return { problem: `${fn}( was opened and never closed` };
        }
        const arity = RULE_FUNCTIONS[fn];
        if (args.length < arity.min || args.length > arity.max) {
          const wanted = arity.min === arity.max ? `${arity.min}` : arity.max >= 20 ? `at least ${arity.min}` : `${arity.min} or ${arity.max}`;
          return { problem: `${fn} takes ${wanted} ${arity.max === 1 ? 'figure' : 'figures'}, and was given ${args.length}` };
        }
        return { kind: 'call', fn, args };
      }
      return { kind: 'field', name: token.name };
    }

    if (token.value === '-') {
      take();
      const of = parsePrimary();
      if ('problem' in of) return of;
      return { kind: 'negate', of };
    }
    if (token.value === '(') {
      take();
      const inner = parseSum();
      if ('problem' in inner) return inner;
      const closing = peek();
      if (closing === undefined || closing.type !== 'operator' || closing.value !== ')') {
        return { problem: 'a bracket was opened and never closed' };
      }
      take();
      return inner;
    }
    return { problem: `'${token.type === 'operator' ? token.value : ''}' cannot start a calculation` };
  };

  const parseProduct = (): Expression | { problem: string } => {
    let left = parsePrimary();
    if ('problem' in left) return left;
    for (;;) {
      const token = peek();
      if (token === undefined || token.type !== 'operator') break;
      if (token.value !== '*' && token.value !== '/') break;
      take();
      const right = parsePrimary();
      if ('problem' in right) return right;
      left = { kind: 'binary', operator: token.value as '*' | '/', left, right };
    }
    return left;
  };

  const parseSum = (): Expression | { problem: string } => {
    let left = parseProduct();
    if ('problem' in left) return left;
    for (;;) {
      const token = peek();
      if (token === undefined || token.type !== 'operator') break;
      if (token.value !== '+' && token.value !== '-') break;
      take();
      const right = parseProduct();
      if ('problem' in right) return right;
      left = { kind: 'binary', operator: token.value as '+' | '-', left, right };
    }
    return left;
  };

  const left = parseSum();
  if ('problem' in left) return left;

  const operator = peek();
  if (operator === undefined || operator.type !== 'operator'
      || !['==', '!=', '<=', '>=', '<', '>'].includes(operator.value)) {
    return { problem: 'a rule has to compare two things, with ==, !=, <=, >=, < or >' };
  }
  take();

  const right = parseSum();
  if ('problem' in right) return right;

  if (at !== tokens.length) {
    return { problem: 'there is more after the comparison than the rule can read' };
  }

  return { comparison: operator.value as Comparison, left, right };
}

/** Every field name a rule depends on, so a caller knows what to read off the page. */
export function fieldsIn(expression: Expression): string[] {
  switch (expression.kind) {
    case 'field': return [expression.name];
    case 'number': return [];
    case 'negate': return fieldsIn(expression.of);
    case 'binary': return [...new Set([...fieldsIn(expression.left), ...fieldsIn(expression.right)])];
    case 'call': return [...new Set(expression.args.flatMap(fieldsIn))];
  }
}

// ---------------------------------------------------------------------------
// The file
// ---------------------------------------------------------------------------

/**
 * Reads a rules file.
 *
 * Forgiving about layout and strict about mistakes: every problem names the line and says what
 * was expected, because a rule nobody noticed was malformed is a rule nobody is checking.
 */
export function parseRules(text: string): { rules: BusinessRule[]; problems: RuleProblem[] } {
  const rules: BusinessRule[] = [];
  const problems: RuleProblem[] = [];

  const lines = String(text ?? '').split(/\r?\n/);
  // `sawExpect` is separate from `expression` so that an unreadable expect line draws one
  // complaint (what was wrong with it) and not a second saying the rule has no expectation.
  /**
   * A rule being read, before its kind is known.
   *
   * The kind is decided by what follows `expect`: a comparison makes a calculation rule, the
   * words `refused` or `accepted` make a submission rule. Reading into one loose draft and
   * deciding at the end beats guessing from the first line, because the lines may come in any
   * order and an owner who writes `expect` before `submit` means the same thing.
   *
   * `sawExpect` is separate from the expectation so that an unreadable `expect` line draws one
   * complaint — what was wrong with it — and not a second saying the rule has no expectation.
   */
  interface Draft {
    id: string;
    screen: string;
    means: string;
    within: number;
    when: RulePrecondition | null;
    line: number;
    sawExpect: boolean;
    expression: string;
    comparison?: Comparison;
    left?: Expression;
    right?: Expression;
    submit: Array<[string, string]>;
    mustBe?: 'refused' | 'accepted';
    unchanged: Array<{ field: string; screen: string }>;
    once: Array<{ field: string; screen: string }>;
    first: Array<Array<[string, string]>>;
    together?: number;
    acceptedAtMost?: number;
    table?: string;
    open?: string;
    sources: SourceValue[];
    tries?: { field: string; values: string[] };
  }

  let current: Draft | null = null;
  /** The key of the last line read, so an indented line after `means` continues it. */
  let lastKey = '';

  const finish = () => {
    if (current === null) return;
    const draft = current;
    current = null;

    const { id, screen, line } = draft;
    const identity = { id, screen, means: draft.means, when: draft.when, line,
                       expression: draft.expression };

    if (!screen) {
      problems.push({ line, text: '',
        problem: `rule ${id} does not say which screen it is about (expected an 'on' line)` });
      return;
    }

    const rowNames = draft.comparison === undefined ? []
      : [...fieldsIn(draft.left!), ...fieldsIn(draft.right!)].filter(name => rowReference(name) !== null);

    if (draft.sources.length > 0 && (draft.mustBe !== undefined || draft.table !== undefined || draft.open !== undefined)) {
      problems.push({ line, text: '',
        problem: `rule ${id} reads a value from another screen, which a rule about the figures on a screen can use; `
          + 'a submission or table rule cannot, so write the comparison as a rule of its own' });
      return;
    }

    if (draft.tries !== undefined && (draft.mustBe !== undefined || draft.submit.length > 0 || draft.table !== undefined || draft.open !== undefined)) {
      problems.push({ line, text: '',
        problem: `rule ${id} tries values in a field, which a rule about the figures on a screen can do; `
          + 'a submission or table rule cannot, so write it as a rule of its own' });
      return;
    }

    if (draft.table !== undefined || draft.open !== undefined) {
      if (draft.table === undefined) {
        problems.push({ line, text: '',
          problem: `rule ${id} says what to open for each row but not which table's rows `
            + "(expected an 'each row of <table>' line)" });
        return;
      }
      if (draft.mustBe !== undefined || draft.submit.length > 0 || draft.first.length > 0 || draft.unchanged.length > 0) {
        problems.push({ line, text: '',
          problem: `rule ${id} is about a table's rows, which is read-only; a table rule cannot also `
            + 'submit, so write the submission as a rule of its own' });
        return;
      }
      if (draft.comparison === undefined) {
        if (!draft.sawExpect) {
          problems.push({ line, text: '',
            problem: `rule ${id} does not say what to expect (expected an 'expect' line)` });
        }
        return;
      }
      const opened = draft.open ?? null;
      const fills = opened === null ? [] : [...opened.matchAll(/\{([^}]*)\}/g)].map(m => m[1]!.trim());
      const badFill = fills.find(fill => rowReference(fill)?.scope !== 'row' && !/^[a-z0-9_]+$/i.test(fill));
      if (badFill !== undefined) {
        problems.push({ line, text: '',
          problem: `rule ${id}: '{${badFill}}' in the 'open' line is neither a route parameter like {id} `
            + 'nor a cell of the row like {row.To (kg)}' });
        return;
      }
      if (opened !== null && (!opened.startsWith('/') || opened.startsWith('//'))) {
        problems.push({ line, text: '',
          problem: `rule ${id}: an 'open' line is an address on this application starting with '/', `
            + `and '${opened}' is not; a rule never takes the browser somewhere else` });
        return;
      }
      if (rowNames.length === 0 && fills.every(fill => rowReference(fill) === null)) {
        problems.push({ line, text: '',
          problem: `rule ${id} is about the rows of ${draft.table} but names nothing in a row `
            + "(expected 'row.<column>', 'next.<column>' or 'previous.<column>')" });
        return;
      }
      rules.push({ ...identity, kind: 'table', table: draft.table, open: opened,
                   within: draft.within, comparison: draft.comparison, left: draft.left!, right: draft.right! });
      return;
    }

    if (rowNames.length > 0) {
      problems.push({ line, text: '',
        problem: `rule ${id} names ${rowNames.map(n => `'${n}'`).join(', ')}, which only means something `
          + "for the rows of a table (expected an 'each row of <table>' line)" });
      return;
    }

    if (draft.mustBe !== undefined) {
      if (draft.submit.length === 0) {
        problems.push({ line, text: '',
          problem: `rule ${id} says a submission must be ${draft.mustBe} but does not say what to `
            + "submit (expected a 'submit <field> = <value>' line)" });
        return;
      }
      if ((draft.together === undefined) !== (draft.acceptedAtMost === undefined)) {
        problems.push({ line, text: '',
          problem: draft.together !== undefined
            ? `rule ${id} sends ${draft.together} copies together but does not say how many may be accepted `
              + "(expected 'expect accepted at most <number>')"
            : `rule ${id} says how many may be accepted, which only means something for copies sent at once `
              + "(expected a 'together <number>' line)" });
        return;
      }
      if (draft.together !== undefined && (draft.first.length > 0 || draft.unchanged.length > 0)) {
        problems.push({ line, text: '',
          problem: `rule ${id} sends copies together, and a 'first' or 'unchanged' line beside it would make the `
            + 'result impossible to put down to the simultaneous copies; write those as a rule of their own' });
        return;
      }
      if (draft.once.length > 0 && (draft.mustBe !== 'accepted' || draft.together !== undefined)) {
        problems.push({ line, text: '',
          problem: `rule ${id} says a retry must not repeat the submission, which only means something for a submission `
            + "that is accepted and sent one at a time (expected 'expect accepted' and no 'together' line)" });
        return;
      }
      if (draft.together !== undefined && draft.acceptedAtMost! >= draft.together) {
        problems.push({ line, text: '',
          problem: `rule ${id} allows ${draft.acceptedAtMost} of ${draft.together} copies to be accepted, so no `
            + 'outcome could break it' });
        return;
      }
      rules.push({ ...identity, kind: 'submission', submit: draft.submit, mustBe: draft.mustBe,
                   unchanged: draft.unchanged, first: draft.first, ...(draft.once.length > 0 ? { once: draft.once } : {}),
                   ...(draft.together !== undefined ? { together: draft.together, acceptedAtMost: draft.acceptedAtMost } : {}) });
      return;
    }

    if (draft.first.length > 0) {
      problems.push({ line, text: '',
        problem: `rule ${id} says what to submit first, which only means something before the `
          + "submission the rule is about (expected 'submit' and 'expect refused' or 'expect accepted')" });
      return;
    }

    if (draft.once.length > 0) {
      problems.push({ line, text: '',
        problem: `rule ${id} says a retry must not repeat a change, which only means something beside a submission `
          + "(expected 'submit' and 'expect accepted')" });
      return;
    }

    if (draft.unchanged.length > 0) {
      // A calculation rule reads one screen and sends nothing, so there is no before and after
      // for a figure to stay the same across. Saying so beats ignoring the line.
      problems.push({ line, text: '',
        problem: `rule ${id} says a figure must stay unchanged, which only means something `
          + "beside a submission (expected 'submit' and 'expect refused' or 'expect accepted')" });
      return;
    }

    if (draft.submit.length > 0 && !draft.sawExpect) {
      problems.push({ line, text: '',
        problem: `rule ${id} says what to submit but not what must happen to it `
          + "(expected 'expect refused' or 'expect accepted')" });
      return;
    }

    if (draft.comparison === undefined) {
      // An `expect` line that could not be read has already been reported against its own line.
      if (!draft.sawExpect) {
        problems.push({ line, text: '',
          problem: `rule ${id} does not say what to expect (expected an 'expect' line)` });
      }
      return;
    }

    const named = new Set([...fieldsIn(draft.left!), ...fieldsIn(draft.right!)].map(normaliseName));
    const unused = draft.sources.find(source => !named.has(normaliseName(source.name)));
    if (unused !== undefined) {
      problems.push({ line, text: '',
        problem: `rule ${id} reads '${unused.name}' from ${unused.screen} and its 'expect' line never uses it` });
      return;
    }
    rules.push({ ...identity, kind: 'calculation', within: draft.within,
                 comparison: draft.comparison, left: draft.left!, right: draft.right!, sources: draft.sources,
                 ...(draft.tries !== undefined ? { tries: draft.tries } : {}) });
  };

  lines.forEach((raw, index) => {
    const lineNumber = index + 1;
    const line = raw.replace(/#.*$/, '').trim();
    if (line === '') return;

    const ruleStart = /^rule\s+(\S+)$/i.exec(line);
    if (ruleStart) {
      finish();
      current = { id: ruleStart[1]!, screen: '', means: '', within: DEFAULT_WITHIN, when: null,
                  line: lineNumber, sawExpect: false, expression: '', submit: [], unchanged: [], once: [], first: [], sources: [] };
      lastKey = 'rule';
      return;
    }

    // An owner's sentence wrapped onto an indented second line. It used to be reported as a
    // line of no known shape and dropped, so the report quoted "leaves the account it" and
    // stopped. Only after `means`, and only indented: anything else is still a mistake to name.
    if (current !== null && lastKey === 'means' && /^\s/.test(raw)
        && !/^(on|means|expect|within|when|submit|unchanged|once|first|together|each|open|from|try|rule)\b/i.test(line)) {
      current.means = `${current.means} ${line}`.trim();
      return;
    }

    const keyed = /^(on|means|expect|within|when|submit|unchanged|once|first|together|each|open|from|try)\s*:?\s+(.+)$/i.exec(line);
    if (!keyed) {
      problems.push({ line: lineNumber, text: raw.trim(),
        problem: "expected 'rule <name>', or an 'on', 'means', 'when', 'first', 'submit', 'expect', "
          + "'unchanged', 'once', 'together', 'each', 'open', 'from', 'try' or 'within' line" });
      return;
    }
    if (current === null) {
      problems.push({ line: lineNumber, text: raw.trim(),
        problem: `'${keyed[1]}' appears before any 'rule <name>' line` });
      return;
    }

    const key = keyed[1]!.toLowerCase();
    const value = keyed[2]!.trim();
    lastKey = key;

    if (key === 'on') current.screen = value;
    else if (key === 'means') current.means = value;
    else if (key === 'each') {
      const each = /^row\s+(?:of|in)\s+(.+)$/i.exec(value);
      if (!each) {
        problems.push({ line: lineNumber, text: raw.trim(),
          problem: `rule ${current.id}: an 'each' line reads 'row of <table>', and '${value}' is not that shape` });
      } else current.table = each[1]!.trim();
    }
    else if (key === 'open') current.open = value;
    else if (key === 'try') {
      // `try <field> = <value>, <value>, ...`
      const tried = /^(.+?)\s*=\s*(.+)$/.exec(value);
      const values = tried ? tried[2]!.split(',').map(v => v.trim()).filter(v => v !== '') : [];
      if (!tried || values.length === 0 || values.length > 12) {
        problems.push({ line: lineNumber, text: raw.trim(),
          problem: `rule ${current.id}: a 'try' line reads '<field> = <value>, <value>, ...' with one to twelve values, and '${value}' is not that shape` });
      } else current.tries = { field: tried[1]!.trim(), values };
    }
    else if (key === 'from') {
      // `from <name> = count of <table> on <address>` or `from <name> = sum <column> of <table> on <address>`.
      const source = /^([A-Za-z][A-Za-z0-9_]*)\s*=\s*(?:(count)|sum\s+(.+?))\s+of\s+(.+?)\s+on\s+(\S+)$/i.exec(value);
      // INT-003: `from <name> = figure <what that screen calls it> on <address>`.
      const figure = source ? null : /^([A-Za-z][A-Za-z0-9_]*)\s*=\s*figure\s+(.+?)\s+on\s+(\S+)$/i.exec(value);
      // INT-022: `from <name> = json <path> of <address>`, the address on this application or absolute.
      const json = source || figure ? null : /^([A-Za-z][A-Za-z0-9_]*)\s*=\s*json\s+(\S+)\s+of\s+(\S+)$/i.exec(value);
      if (figure) {
        if (!figure[3]!.startsWith('/') || figure[3]!.startsWith('//')) {
          problems.push({ line: lineNumber, text: raw.trim(),
            problem: `rule ${current.id}: a 'from' line reads an address on this application starting with '/', `
              + `and '${figure[3]}' is not; a rule never takes the browser somewhere else` });
        } else current.sources.push({ name: figure[1]!, kind: 'figure', field: figure[2]!.trim(), table: '', screen: figure[3]! });
      } else if (json) {
        const path = json[2]!;
        const address = json[3]!;
        if (!/^[A-Za-z0-9_$-]+(\.[A-Za-z0-9_$-]+)*$/.test(path)) {
          problems.push({ line: lineNumber, text: raw.trim(),
            problem: `rule ${current.id}: a 'json' path is names and indexes joined by dots, such as 'totals.amount' or 'items.length', and '${path}' is not` });
        } else if (!(address.startsWith('/') && !address.startsWith('//')) && !/^https?:\/\/[^/\s]+/i.test(address)) {
          problems.push({ line: lineNumber, text: raw.trim(),
            problem: `rule ${current.id}: a 'json' source reads an address on this application starting with '/', or another system's http(s) address, and '${address}' is neither` });
        } else current.sources.push({ name: json[1]!, kind: 'json', field: path, table: '', screen: address });
      } else if (!source) {
        problems.push({ line: lineNumber, text: raw.trim(),
          problem: `rule ${current.id}: a 'from' line reads '<name> = count of <table> on <address>', `
            + `'<name> = sum <column> of <table> on <address>', '<name> = figure <field> on <address>' or `
            + `'<name> = json <path> of <address>', and '${value}' is not that shape` });
      } else if (!source[5]!.startsWith('/') || source[5]!.startsWith('//')) {
        problems.push({ line: lineNumber, text: raw.trim(),
          problem: `rule ${current.id}: a 'from' line reads an address on this application starting with '/', `
            + `and '${source[5]}' is not; a rule never takes the browser somewhere else` });
      } else {
        current.sources.push({ name: source[1]!, kind: source[2] ? 'count' : 'sum',
          ...(source[3] ? { column: source[3].trim() } : {}), table: source[4]!.trim(), screen: source[5]! });
      }
    }
    else if (key === 'together') {
      const copies = /^(\d+)$/.exec(value);
      const n = copies ? Number(copies[1]) : NaN;
      if (!(n >= 2 && n <= 10)) {
        problems.push({ line: lineNumber, text: raw.trim(),
          problem: `rule ${current.id}: 'together' takes how many copies to send at once, from 2 to 10, and '${value}' is not that` });
      } else {
        current.together = n;
        current.expression = current.expression === '' ? `${n} together` : `${current.expression}; ${n} together`;
      }
    }
    else if (key === 'when') {
      // `when <something the screen shows> is <text>`, or `is not <text>`.
      const condition = /^(.+?)\s+is\s+(not\s+)?(.+)$/i.exec(value);
      if (!condition) {
        problems.push({ line: lineNumber, text: raw.trim(),
          problem: `rule ${current.id}: a 'when' line reads '<what the screen shows> is <text>', `
            + `and '${value}' is not that shape` });
      } else {
        current.when = {
          field: condition[1]!.trim(),
          is: condition[3]!.trim(),
          negated: condition[2] !== undefined
        };
      }
    }
    else if (key === 'within') {
      const within = Number(value);
      if (!Number.isFinite(within) || within < 0) {
        problems.push({ line: lineNumber, text: raw.trim(),
          problem: `'within' needs a number that is not negative, and '${value}' is not one` });
      } else current.within = within;
    }
    else if (key === 'once') {
      // `once <what a screen shows> on <address>`.
      const clause = /^(.+?)\s+on\s+(\/\S*)$/i.exec(value);
      if (!clause) {
        problems.push({ line: lineNumber, text: raw.trim(),
          problem: `rule ${current.id}: a 'once' line reads '<what a screen shows> on <address>', and '${value}' is not that shape` });
      } else {
        current.once.push({ field: clause[1]!.trim(), screen: clause[2]! });
        current.expression = `${current.expression}; ${clause[1]!.trim()} changes once on ${clause[2]}, retry included`;
      }
    }
    else if (key === 'unchanged') {
      // `unchanged <what a screen shows> on <address>`.
      const clause = /^(.+?)\s+on\s+(\/\S*)$/i.exec(value);
      if (!clause) {
        problems.push({ line: lineNumber, text: raw.trim(),
          problem: `rule ${current.id}: an 'unchanged' line reads '<what a screen shows> on `
            + `<address>', and '${value}' is not that shape` });
      } else {
        current.unchanged.push({ field: clause[1]!.trim(), screen: clause[2]! });
        current.expression = `${current.expression}; ${clause[1]!.trim()} unchanged on ${clause[2]}`;
      }
    }
    else if (key === 'submit' || key === 'first') {
      // `submit amount = 50000, invoice = INV-2026-5000`. Values are text, sent as the form
      // would send them; nothing here is evaluated. A `first` line is one whole submission of
      // its own, sent before the rule's.
      const into: Array<[string, string]> = key === 'first' ? [] : current.submit;
      if (key === 'first') current.first.push(into);
      for (const pair of value.split(',')) {
        const assignment = /^\s*([^=]+?)\s*=\s*(.*?)\s*$/.exec(pair);
        if (!assignment) {
          problems.push({ line: lineNumber, text: raw.trim(),
            problem: `rule ${current.id}: a '${key}' line reads `
              + `'<field> = <value>, <field> = <value>', and '${pair.trim()}' is not that shape` });
          continue;
        }
        into.push([assignment[1]!, assignment[2]!]);
      }
      current.expression = current.expression === ''
        ? `${key} ${value}` : `${current.expression}; ${key} ${value}`;
    }
    else {
      current.sawExpect = true;

      // `expect refused` and `expect accepted` make this a rule about a submission rather than
      // about the figures on a screen.
      const atMost = /^accepted\s+at\s+most\s+(\d+)$/i.exec(value);
      if (atMost) {
        current.mustBe = 'accepted';
        current.acceptedAtMost = Number(atMost[1]);
        current.expression = `${current.expression} — at most ${current.acceptedAtMost} accepted`;
        return;
      }
      const verdict = /^(refused|rejected|accepted|allowed)$/i.exec(value);
      if (verdict) {
        const word = verdict[1]!.toLowerCase();
        current.mustBe = word === 'refused' || word === 'rejected' ? 'refused' : 'accepted';
        current.expression = current.expression === ''
          ? `must be ${current.mustBe}` : `${current.expression} — must be ${current.mustBe}`;
        return;
      }

      const parsed = parseExpression(value);
      if ('problem' in parsed) {
        problems.push({ line: lineNumber, text: raw.trim(),
          problem: `rule ${current.id} cannot be read: ${parsed.problem}` });
      } else {
        current.comparison = parsed.comparison;
        current.left = parsed.left;
        current.right = parsed.right;
        current.expression = value;
      }
    }
  });

  finish();

  // A duplicate id means one rule's result overwrites another's in any report keyed by it.
  const seen = new Set<string>();
  for (const rule of rules) {
    if (seen.has(rule.id)) {
      problems.push({ line: rule.line, text: `rule ${rule.id}`,
        problem: `two rules are both called ${rule.id}, so one would hide the other` });
    }
    seen.add(rule.id);
  }

  return { rules, problems };
}

// ---------------------------------------------------------------------------
// Checking one
// ---------------------------------------------------------------------------

export type RuleOutcome =
  | { outcome: 'held'; detail: string; left: number; right: number }
  | { outcome: 'broken'; detail: string; left: number; right: number; by: number }
  | { outcome: 'cannotTell'; detail: string; missing: string[]; found: string[] }
  /** The rule's `when` line says it is not about this instance of the screen. */
  | { outcome: 'notApplicable'; detail: string };

/**
 * A rule function applied to figures already read. A step of zero or below is not a step, and
 * the answer is NaN, which the comparison reports as a rule that cannot be evaluated rather
 * than one that held. The 1e-9 nudge keeps 2.675 / 0.005 from landing a hair under a whole
 * number and rounding the wrong way, which is binary fractions and not the rule.
 */
export function callRuleFunction(fn: RuleFunction, args: number[]): number {
  const step = args[1] ?? 1;
  if ((fn === 'ceil' || fn === 'floor' || fn === 'round' || fn === 'roundeven' || fn === 'truncate') && !(step > 0)) return Number.NaN;
  const nudge = 1e-9;
  switch (fn) {
    case 'max': return Math.max(...args);
    case 'min': return Math.min(...args);
    case 'abs': return Math.abs(args[0]!);
    case 'ceil': return Math.ceil(args[0]! / step - nudge) * step;
    case 'floor': return Math.floor(args[0]! / step + nudge) * step;
    case 'round': return Math.floor(args[0]! / step + 0.5 + nudge) * step;
    case 'roundeven': {
      // A half, in steps, goes to whichever neighbour is even: 0.125 to 0.12, 0.135 to 0.14.
      const q = args[0]! / step;
      const below = Math.floor(q);
      if (Math.abs(q - below - 0.5) < nudge) return (below % 2 === 0 ? below : below + 1) * step;
      return Math.floor(q + 0.5 + nudge) * step;
    }
    case 'truncate': {
      const q = args[0]! / step;
      return Math.trunc(q + Math.sign(q) * nudge) * step;
    }
    case 'addmonths': return addMonths(args[0]!, args[1]!);
    case 'addyears': return addMonths(args[0]!, Number.isInteger(args[1]) ? args[1]! * 12 : Number.NaN);
    case 'endofmonth': {
      if (!Number.isInteger(args[0])) return Number.NaN;
      const d = new Date(args[0]! * DAY_MS);
      return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0) / DAY_MS;
    }
  }
}

const evaluate = (expression: Expression, values: Map<string, number>): number => {
  switch (expression.kind) {
    case 'number': return expression.value;
    case 'field': return values.get(valueKey(expression.name))!;
    case 'negate': return -evaluate(expression.of, values);
    case 'call': return callRuleFunction(expression.fn, expression.args.map(arg => evaluate(arg, values)));
    case 'binary': {
      const left = evaluate(expression.left, values);
      const right = evaluate(expression.right, values);
      switch (expression.operator) {
        case '+': return left + right;
        case '-': return left - right;
        case '*': return left * right;
        case '/': return right === 0 ? Number.NaN : left / right;
      }
    }
  }
};

const holds = (comparison: Comparison, left: number, right: number, within: number): boolean => {
  switch (comparison) {
    case '==': return Math.abs(left - right) <= within;
    case '!=': return Math.abs(left - right) > within;
    case '<=': return left <= right + within;
    case '>=': return left >= right - within;
    case '<': return left < right + within;
    case '>': return left > right - within;
  }
};

const round = (value: number) => Math.round(value * 1e6) / 1e6;

/**
 * Checks one rule against the values read off a screen.
 *
 * Returns `cannotTell` rather than a verdict whenever a field the rule names is not among the
 * values, naming what was missing and what was there. That is the whole reason this is
 * trustworthy: a rule that passes because its field was absent is a rule somebody is relying
 * on and nobody is checking.
 *
 * The incoming names are folded here rather than assumed to be folded already. A caller that
 * passed `{ orderTotal: 9000 }` against a rule reading `orderTotal <= creditLimit` would
 * otherwise get a confident "could not tell" for a screen that plainly showed both figures —
 * silence that looks exactly like honesty and is not.
 */
export function checkRule(
  rule: CalculationRule | TableRule,
  supplied: Map<string, number>,
  /** The text of everything the screen shows by name, for a `when` line. Numbers are in
   *  `supplied`; a precondition is usually about a word — an incoterm, a status, a flag. */
  texts: Map<string, string> = new Map(),
  /** A table rule's cells, already keyed by {@link valueKey}: `row:tokg`, `next:rateperkg`. */
  cells: Map<string, number> = new Map()
): RuleOutcome {
  const values = new Map<string, number>();
  for (const [name, value] of supplied) values.set(normaliseName(name), value);
  for (const [key, value] of cells) values.set(key, value);

  // `?? null` rather than `!== null`: a rule built by hand, or read from an older stored test,
  // may carry no precondition field at all, and that must mean "applies always" rather than
  // throwing halfway through a run.
  const when = rule.when ?? null;
  if (when !== null) {
    const folded = new Map<string, string>();
    for (const [name, text] of texts) folded.set(normaliseName(name), text.trim());
    // A number the screen shows is also a text for this purpose, so `when status is 0` works.
    for (const [name, value] of values) if (!folded.has(name)) folded.set(name, String(value));

    const key = normaliseName(when.field);
    const actual = folded.get(key);
    if (actual === undefined) {
      return {
        outcome: 'cannotTell', missing: [when.field], found: [...texts.keys()].sort(),
        detail: `Not evaluated: ${rule.id} applies only when '${when.field}' reads `
          + `'${when.is}', and this screen does not show '${when.field}' at all. `
          + 'A precondition that cannot be read is not a precondition that was met.'
      };
    }

    const same = actual.toLowerCase() === when.is.trim().toLowerCase();
    if (same === when.negated) {
      return {
        outcome: 'notApplicable',
        detail: `Not applicable: ${rule.id} applies when '${when.field}' is `
          + `${when.negated ? 'not ' : ''}'${when.is}', and here it reads '${actual}'.`
      };
    }
  }

  const needed = [...new Set([...fieldsIn(rule.left), ...fieldsIn(rule.right)])];
  // Reported as the owner wrote them, matched as names fold.
  const missing = needed.filter(name => {
    const key = valueKey(name);
    return !values.has(key) || !Number.isFinite(values.get(key)!);
  });

  const missingCells = missing.filter(name => rowReference(name) !== null);
  if (missingCells.length > 0) {
    return {
      outcome: 'cannotTell', missing: missingCells, found: [...cells.keys()].sort(),
      detail: `Not evaluated: ${missingCells.map(m => `'${m}'`).join(', ')} is not a figure in this row `
        + `of the table ${rule.id} is about, so nothing was compared.`
    };
  }

  if (missing.length > 0) {
    const found = [...supplied.keys()].sort();
    return {
      outcome: 'cannotTell',
      missing,
      found,
      detail: `Not evaluated: this screen does not show ${missing.map(m => `'${m}'`).join(', ')}, `
        + `which ${rule.id} is about. What the screen does show: `
        + `${found.length === 0 ? 'no numbered values at all' : found.map(f => `'${f}'`).join(', ')}. `
        + 'A rule whose fields cannot be found is not a rule that passed.'
    };
  }

  const left = round(evaluate(rule.left, values));
  const right = round(evaluate(rule.right, values));

  if (!Number.isFinite(left) || !Number.isFinite(right)) {
    return {
      outcome: 'cannotTell', missing: [], found: [...supplied.keys()].sort(),
      detail: `Not evaluated: ${rule.id} works out to something that is not a number — `
        + 'most often a division by zero on this screen\'s values.'
    };
  }

  const shape = `${rule.expression} → ${left} ${rule.comparison} ${right}`;

  if (holds(rule.comparison, left, right, rule.within)) {
    return { outcome: 'held', left, right,
             detail: `${rule.means || rule.id} holds: ${shape}.` };
  }

  const by = round(Math.abs(left - right));
  return {
    outcome: 'broken', left, right, by,
    detail: `${rule.means || rule.id} does not hold: ${shape}, which is out by ${by}`
      + `${rule.within > 0 ? ` and the rule allows ${rule.within}` : ''}.`
  };
}

/**
 * The cells of one row of a table rule, keyed as the evaluator looks them up: `row:`, and
 * `next:` and `previous:` from the neighbouring rows where there are any. A row with no next
 * row simply has no `next:` cells, and a rule naming one comes back not evaluated for that row.
 */
export function cellsForRow(rows: ReadonlyArray<ReadonlyMap<string, number>>, index: number): Map<string, number> {
  const cells = new Map<string, number>();
  const add = (scope: string, row: ReadonlyMap<string, number> | undefined) => {
    if (row === undefined) return;
    for (const [column, value] of row) cells.set(`${scope}:${normaliseName(column)}`, value);
  };
  add('row', rows[index]);
  add('next', rows[index + 1]);
  add('previous', index > 0 ? rows[index - 1] : undefined);
  return cells;
}

/** Whether a table rule can be asked of a row at all: one naming `next.` has nothing to say
 *  about the last row, and one naming `previous.` nothing about the first. */
export function rowIsAskable(rule: TableRule, rowCount: number, index: number): boolean {
  const scopes = [...fieldsIn(rule.left), ...fieldsIn(rule.right)]
    .map(name => rowReference(name)?.scope).filter(Boolean);
  if (scopes.includes('next') && index >= rowCount - 1) return false;
  if (scopes.includes('previous') && index === 0) return false;
  return true;
}

/**
 * The address a table rule opens for one row: `{row.<column>}` from the row's own text, and
 * route parameters like `{id}` from the address the table was read on, matched against the
 * rule's `on` line. Returns a problem rather than guessing when a cell is missing or empty, or a
 * route parameter cannot be found.
 */
export function openAddressFor(
  rule: TableRule, rowTexts: ReadonlyMap<string, string>, tableAddress: string
): { address: string } | { problem: string } {
  if (rule.open === null) return { problem: `${rule.id} opens nothing` };
  let path = tableAddress;
  try { path = new URL(tableAddress).pathname; } catch { /* already a path */ }
  const screenSegments = (rule.screen.split('?')[0] ?? '').split('/');
  const hereSegments = path.split('/');
  const params = new Map<string, string>();
  screenSegments.forEach((segment, i) => {
    const named = /^\{([^}]+)\}$|^:([a-z0-9_]+)$/i.exec(segment);
    if (named !== null && hereSegments[i] !== undefined) params.set((named[1] ?? named[2])!.toLowerCase(), hereSegments[i]!);
  });

  let problem: string | null = null;
  const address = rule.open.replace(/\{([^}]*)\}/g, (_whole, inner: string) => {
    const reference = rowReference(inner.trim());
    if (reference !== null) {
      const text = rowTexts.get(reference.column)?.trim() ?? '';
      if (text === '') problem ??= `this row has no '${inner.trim()}' to put in the address`;
      return encodeURIComponent(text);
    }
    const value = params.get(inner.trim().toLowerCase());
    if (value === undefined) problem ??= `'{${inner.trim()}}' is not a parameter of ${rule.screen}`;
    return value ?? '';
  });
  return problem === null ? { address } : { problem };
}

/** The rules that apply to one screen, matched on the address the owner wrote. */
export function rulesFor(rules: readonly BusinessRule[], route: string): BusinessRule[] {
  const normalise = (value: string) => {
    let path = String(value ?? '').trim();
    try { path = new URL(path).pathname; } catch { /* already a path */ }
    return (path.split('?')[0] ?? '').replace(/\/+$/, '').toLowerCase() || '/';
  };
  const wanted = normalise(route);
  const templated = (screen: string) => /\{[^}]+\}|\/:[a-z0-9_]+/i.test(screen);

  // A template must not swallow a segment another rule names outright. /billing/invoices/{id}
  // is about one invoice; /billing/invoices/new is the blank form, and a rule about the one is
  // not a rule about the other. Where some rule claims this exact address, the templates stand
  // aside — the owner has already said what this screen is.
  const claimedByName = rules.some(rule => normalise(rule.screen) === wanted);

  return rules.filter(rule => {
    const screen = normalise(rule.screen);
    if (screen === wanted) return true;
    if (!templated(screen) || claimedByName) return false;
    const pattern = screen.replace(/\{[^}]+\}|:[a-z0-9_]+/gi, '[^/]+');
    return new RegExp(`^${pattern}$`).test(wanted);
  });
}

const RELATIVE_DATE = /\{today((?:\s*[+-]\s*\d+\s*[dwmy])*)\s*(?:\|\s*(yyyy-mm-dd|dd\/mm\/yyyy|mm\/dd\/yyyy|dd\.mm\.yyyy|dd-mm-yyyy))?\s*\}/gi;

/**
 * CMP-013, LOC-011: a date relative to the day the test runs, so a rule about an age limit stays
 * true next year. `{today - 18y}` is eighteen years ago today, `{today - 18y + 1d}` the day after
 * (someone one day short of eighteen), `{today + 2w}`, `{today - 3m}`; units d, w, m, y. A date a
 * month or year away that does not exist (29 February in a common year, 31 April) is the last day
 * of that month. The format defaults to yyyy-mm-dd, the value a date input sends; after a bar it
 * may be dd/mm/yyyy, mm/dd/yyyy, dd.mm.yyyy or dd-mm-yyyy for a text box. Worked in UTC.
 */
export function relativeDates(value: string, now: Date = new Date()): string {
  return value.replace(RELATIVE_DATE, (_all, moves: string, format: string | undefined) => {
    let y = now.getUTCFullYear(); let m = now.getUTCMonth(); let d = now.getUTCDate();
    const days: number[] = [];
    for (const step of moves.matchAll(/([+-])\s*(\d+)\s*([dwmy])/gi)) {
      const n = Number(step[2]) * (step[1] === '-' ? -1 : 1);
      const unit = step[3]!.toLowerCase();
      if (unit === 'y') y += n;
      else if (unit === 'm') { const total = y * 12 + m + n; y = Math.floor(total / 12); m = total - y * 12; }
      else days.push(unit === 'w' ? n * 7 : n);
    }
    // Years and months first, clamped to the month's last day, then days: "18 years ago, plus a day".
    const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const date = new Date(Date.UTC(y, m, Math.min(d, last)));
    for (const n of days) date.setUTCDate(date.getUTCDate() + n);
    const dd = String(date.getUTCDate()).padStart(2, '0'); const mm = String(date.getUTCMonth() + 1).padStart(2, '0'); const yyyy = String(date.getUTCFullYear()).padStart(4, '0');
    switch ((format ?? 'yyyy-mm-dd').toLowerCase()) {
      case 'dd/mm/yyyy': return `${dd}/${mm}/${yyyy}`;
      case 'mm/dd/yyyy': return `${mm}/${dd}/${yyyy}`;
      case 'dd.mm.yyyy': return `${dd}.${mm}.${yyyy}`;
      case 'dd-mm-yyyy': return `${dd}-${mm}-${yyyy}`;
      default: return `${yyyy}-${mm}-${dd}`;
    }
  });
}
