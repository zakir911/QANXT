/**
 * Northwind Retail Bank — the data the application serves.
 *
 * Synthetic throughout. Every name is invented, every card number is in a test range that no
 * scheme issues, and no value here resembles a real person's. Read METHOD.md before this file.
 *
 * The figures are chosen so that the planted money defects are *checkable*: a stated rule has
 * to be able to compute the right answer from what a screen shows, so the inputs are round
 * enough to be reasoned about and not so round that a wrong formula coincides with a right one.
 */

export const USERS = [
  { id: 'u-okafor', username: 'a.okafor', password: 'Northwind!2026', displayName: 'Adaeze Okafor',
    role: 'customer', customerId: 'cus-1', dateOfBirth: '1984-03-19' },
  { id: 'u-brandt', username: 'm.brandt', password: 'Northwind!2026', displayName: 'Mikkel Brandt',
    role: 'customer', customerId: 'cus-2', dateOfBirth: '1977-11-02' },
  { id: 'u-duarte', username: 't.duarte', password: 'Northwind!2026', displayName: 'Tomás Duarte',
    role: 'teller', customerId: null, dateOfBirth: '1990-06-24' },
  { id: 'u-sima', username: 'x.sima', password: 'Northwind!2026', displayName: 'Xu Sima',
    role: 'auditor', customerId: null, dateOfBirth: '1981-01-30' },
  { id: 'u-vance', username: 's.vance', password: 'Northwind!2026', displayName: 'Sloane Vance',
    role: 'supervisor', customerId: null, dateOfBirth: '1972-09-08' }
];

export const CUSTOMERS = [
  { id: 'cus-1', name: 'Adaeze Okafor', since: '2016-04-02' },
  { id: 'cus-2', name: 'Mikkel Brandt', since: '2011-08-17' }
];

/**
 * `cleared` and `pending` are separate on purpose: NB_D02 accrues interest on the wrong one,
 * and the two differ only on acc-1002, so a rule can tell which was used.
 */
export const ACCOUNTS = [
  { id: 'acc-1001', customerId: 'cus-1', kind: 'current', name: 'Everyday Current',
    sortCode: '04-29-11', number: '41028837', currency: 'GBP',
    cleared: 2450.00, pending: 2450.00, arrangedOverdraft: 500.00, buffer: 50.00,
    status: 'open', interestRate: 0 },
  { id: 'acc-1002', customerId: 'cus-1', kind: 'savings', name: 'Reserve Saver',
    sortCode: '04-29-11', number: '41028845', currency: 'GBP',
    cleared: 18000.00, pending: 19200.00, arrangedOverdraft: 0, buffer: 0,
    status: 'open', interestRate: 0.036 },
  { id: 'acc-2001', customerId: 'cus-2', kind: 'current', name: 'Everyday Current',
    sortCode: '04-29-11', number: '55310294', currency: 'GBP',
    cleared: 870.25, pending: 870.25, arrangedOverdraft: 250.00, buffer: 50.00,
    status: 'open', interestRate: 0 },
  { id: 'acc-2002', customerId: 'cus-2', kind: 'savings', name: 'Holiday Fund',
    sortCode: '04-29-11', number: '55310318', currency: 'GBP',
    cleared: 4300.00, pending: 4300.00, arrangedOverdraft: 0, buffer: 0,
    status: 'open', interestRate: 0.028 }
];

export const CARDS = [
  { id: 'card-1', accountId: 'acc-1001', number: '4000 0012 3456 7899', expiry: '09/29',
    status: 'active', dailyLimit: 500 },
  { id: 'card-2', accountId: 'acc-2001', number: '4000 0098 7654 3210', expiry: '02/28',
    status: 'active', dailyLimit: 300 }
];

/**
 * The opening balance and these rows are what NB_D08 breaks: the statement's closing figure is
 * computed independently and does not equal opening + sum(amount).
 */
export const TRANSACTIONS = [
  { id: 'txn-1', accountId: 'acc-1001', date: '2026-11-02', description: 'Salary — Halvorsen Ltd', amount: 2890.00, kind: 'credit', cleared: true },
  { id: 'txn-2', accountId: 'acc-1001', date: '2026-11-03', description: 'Rent — Marchmont Estates', amount: -1150.00, kind: 'debit', cleared: true },
  { id: 'txn-3', accountId: 'acc-1001', date: '2026-11-07', description: 'Card — Fennwick Groceries', amount: -82.44, kind: 'debit', cleared: true },
  { id: 'txn-4', accountId: 'acc-1001', date: '2026-11-11', description: 'Transfer to Reserve Saver', amount: -400.00, kind: 'debit', cleared: true },
  { id: 'txn-5', accountId: 'acc-1001', date: '2026-11-18', description: 'Card — Thistle Pharmacy', amount: -27.10, kind: 'debit', cleared: true },
  { id: 'txn-6', accountId: 'acc-1001', date: '2026-11-24', description: 'Refund — Fennwick Groceries', amount: 19.54, kind: 'credit', cleared: true },
  { id: 'txn-7', accountId: 'acc-1002', date: '2026-11-11', description: 'Transfer from Everyday Current', amount: 400.00, kind: 'credit', cleared: true },
  { id: 'txn-8', accountId: 'acc-1002', date: '2026-11-28', description: 'Deposit — cheque 004218', amount: 1200.00, kind: 'credit', cleared: false },
  { id: 'txn-9', accountId: 'acc-2001', date: '2026-11-05', description: 'Salary — Kestrel Design', amount: 2100.00, kind: 'credit', cleared: true },
  { id: 'txn-10', accountId: 'acc-2001', date: '2026-11-09', description: 'Rent — Brackenhill', amount: -1290.00, kind: 'debit', cleared: true }
];

/** Statement periods, with the opening figure a rule can reconcile against. */
export const STATEMENTS = [
  { id: 'stm-1001-11', accountId: 'acc-1001', period: '2026-11', opening: 700.00 },
  { id: 'stm-1002-11', accountId: 'acc-1002', period: '2026-11', opening: 17600.00 },
  { id: 'stm-2001-11', accountId: 'acc-2001', period: '2026-11', opening: 60.25 },
  // The current period, so a payment made during a run appears on a statement and the stored
  // reference NB_D27 carries is rendered somewhere a reader would see it.
  { id: 'stm-1001-12', accountId: 'acc-1001', period: '2026-12', opening: 2450.00 }
];

export const PAYEES = [
  { id: 'pay-1', customerId: 'cus-1', nickname: 'Marchmont Estates', sortCode: '20-44-901', number: '70114592' },
  { id: 'pay-2', customerId: 'cus-1', nickname: 'Oyelaran Family', sortCode: '09-01-28', number: '33820471' },
  { id: 'pay-3', customerId: 'cus-2', nickname: 'Brackenhill Lettings', sortCode: '23-05-80', number: '18402255' }
];

/**
 * A 24-month loan at a nominal 7.2%. NB_D06 dumps the rounding into the final instalment and
 * NB_D07 quotes the full remaining interest on settlement rather than rebating it.
 */
export const LOANS = [
  { id: 'loan-1', customerId: 'cus-1', principal: 12000.00, annualRate: 0.072, termMonths: 24,
    startedOn: '2026-02-01', paidInstalments: 9 }
];

/** GBP is the base. NB_D04 applies these inverted. */
export const FX_RATES = [
  { currency: 'EUR', perGbp: 1.1740, feePercent: 0.9 },
  { currency: 'USD', perGbp: 1.2615, feePercent: 0.9 },
  { currency: 'NGN', perGbp: 1960.00, feePercent: 1.4 }
];

/** The published limits a stated rule can check against. NB_D09 applies the daily one wrongly. */
/**
 * Published limits, and the reason they are shaped like this: the per-payment limit has to be
 * low enough that a customer can make several payments the account can afford, and the daily
 * limit low enough that those payments breach it. Otherwise NB_D09 — the daily limit checked
 * per payment rather than cumulatively — cannot be observed at all.
 */
export const LIMITS = { perTransaction: 1000.00, perDay: 2000.00, unarrangedFee: 8.00 };

/**
 * The opening state, kept so a reset can restore it.
 *
 * Without this, balances and account statuses drift across a run and never come back: the
 * verifier read four defects as absent because an earlier payment had left the account
 * overdrawn, and a stated calculation rule would have been evaluated against a balance no
 * screen was designed around. A lab that cannot return to a known state cannot be measured
 * twice.
 */
const OPENING = {
  accounts: ACCOUNTS.map(a => ({ ...a })),
  transactions: TRANSACTIONS.map(t => ({ ...t })),
  payees: PAYEES.map(p => ({ ...p })),
  cards: CARDS.map(c => ({ ...c }))
};

export function restoreOpeningState() {
  ACCOUNTS.length = 0; OPENING.accounts.forEach(a => ACCOUNTS.push({ ...a }));
  TRANSACTIONS.length = 0; OPENING.transactions.forEach(t => TRANSACTIONS.push({ ...t }));
  PAYEES.length = 0; OPENING.payees.forEach(p => PAYEES.push({ ...p }));
  CARDS.length = 0; OPENING.cards.forEach(c => CARDS.push({ ...c }));
}

export const findUser = (username) => USERS.find(u => u.username === String(username ?? '').trim());
export const findUserById = (id) => USERS.find(u => u.id === id);
export const findAccount = (id) => ACCOUNTS.find(a => a.id === id);
export const accountsFor = (customerId) => ACCOUNTS.filter(a => a.customerId === customerId);
export const payeesFor = (customerId) => PAYEES.filter(p => p.customerId === customerId);
export const transactionsFor = (accountId) => TRANSACTIONS.filter(t => t.accountId === accountId);
export const statementFor = (accountId, period) =>
  STATEMENTS.find(s => s.accountId === accountId && s.period === period);
export const cardFor = (accountId) => CARDS.find(c => c.accountId === accountId);
export const loanFor = (customerId) => LOANS.find(l => l.customerId === customerId);
export const rateFor = (currency) => FX_RATES.find(r => r.currency === String(currency ?? '').toUpperCase());
