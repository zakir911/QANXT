# Mutation report: do the checks' tests notice a check going wrong?

Produced by `make verify-mutations` (`scripts/mutation-run.mjs`). Each mutant flips one comparison,
boundary, boolean, return value or dropped finding in a check's source, runs the tests that reach
that check, and puts the original back. A killed mutant is a test that noticed. A survivor is a
question, not a verdict: either a test that would not notice the check going wrong, or a change
nothing can observe. Every survivor is listed below so a person can tell which.

**Combined: 262 of 344 mutants killed (76.2%).** The release minimum `make verify-mutations` holds
the run to is 75%, and both halves meet it on their own: the security engine at 105 of 140
(75.0%) and the worker's execution oracles at 157 of 204 (77.0%). The engine run was held to the
75% gate; the worker run was made with `--min 0`, so its section prints a 0% minimum, which is how
it was run and not the gate.

Measured 2026-12-24: the engine at ten mutants per file on commit 56d8b0a7f, the worker at six per
file on commit 83ee31efd (`make verify-mutations` uses six). A few mutants per file is a sample: it
measures how sharp the tests are, not that every branch is guarded.

The first worker run was killed partway through, which left one oracle file holding a mutant.
Since a killed process runs no handler, the runner now writes the original to
`.mutation-run.journal.json` before each mutant. The next run restores whatever that journal
holds before it does anything else (`test/mutation-run.test.mjs` asserts the recovery). These
results come from the run after that change, which finished and left the tree clean.

## Security engine

| File | Killed | Survivors |
| --- | --- | --- |
| engine: src/checks-api.mjs | 10 of 10 | none |
| engine: src/checks-auth.mjs | 8 of 10 | line 91 strict-equal-flipped: `keys: typeof body === 'object' && body !== null ? keyPaths(body) : [],`<br>line 236 and-to-or: `evaluatesCredentials = good.allowed && good.status >= 200 && good.status < 400;` |
| engine: src/checks-authz.mjs | 7 of 10 | line 97 or-to-and: `if (typeof body !== 'string' \|\| body === '') return false;`<br>line 515 return-false-to-true: `if (bare === '' \|\| bare === '/') return false;`<br>line 1043 boundary-ge-to-gt: `return visible.length >= MINIMUM_VISIBLE_CHARACTERS` |
| engine: src/checks-injection.mjs | 8 of 10 | line 85 or-to-and: `if (body === null \|\| body === undefined) return null;`<br>line 268 boundary-ge-to-gt: `const baselineFailed = baseline.status >= 400;` |
| engine: src/checks-limits.mjs | 8 of 10 | line 104 and-to-or: `const body = sample && typeof sample === 'object' ? sample : {};`<br>line 189 and-to-or: `if (ok2xx(r) && typeOf(r).split(';')[0] === kind && text !== originalText && !(ok2xx(control) && text === textOf(control))) served.push({ pa` |
| engine: src/checks-logic.mjs | 6 of 10 | line 274 and-to-or: `.flatMap(f => Object.keys(f.fields).filter(n => !f.hidden.has(n) && AMOUNT_NAME.test(n) && ['text', 'number', 'tel'].includes(f.types[n])).m`<br>line 337 strict-equal-flipped: `detail: mine.status === 200 ? 'no form on this page changes an email, phone or bank detail on file without a password' : 'the page answered `<br>line 641 or-to-and: `if (!credential \|\| r.status >= 400) return { failed: 'the password step answered ${r.status}${credential ? '' : ' and handed out no session'`<br>line 878 strict-equal-flipped: `override: f => Object.fromEntries(Object.keys(f.types).filter(n => f.types[n] !== 'hidden' && (f.types[n] === 'email' \|\| /e-?mail\|user/i.tes` |
| engine: src/checks-oauth.mjs | 6 of 10 | line 48 or-to-and: `if (!params.response_type \|\| !params.client_id) continue;`<br>line 96 boundary-ge-to-gt: `} else if (control.status >= 400) {`<br>line 131 or-to-and: `if (!body \|\| typeof body !== 'object') return null;`<br>line 136 boundary-ge-to-gt: `? ['access_token', 'accessToken', 'token', 'id_token'].map(k => body[k]).find(v => typeof v === 'string' && v.length >= 8) ?? null : null);` |
| engine: src/checks-passive.mjs | 7 of 10 | line 759 and-to-or: `if (result.status === 200 && /<script/i.test(text)) {`<br>line 2188 boundary-ge-to-gt: `if (path.length >= 3) continue;`<br>line 2356 and-to-or: `const asControl = controlBody !== null && body === controlBody;` |
| engine: src/checks-request.mjs | 7 of 10 | line 178 or-to-and: `if (status < 300 \|\| status >= 400) return null;`<br>line 749 boundary-ge-to-gt: `if (executable.status >= 200 && executable.status < 300) {`<br>line 1459 boundary-ge-to-gt: `if (write.status >= 400) { notes.push(''${name}' could not be stored (${write.status})'); continue; }` |
| engine: src/checks-scripts.mjs | 9 of 10 | line 160 strict-equal-flipped: `const missing = forPage.filter(e => !read.scripts.some(s => (s.id.startsWith('inline:') ? 'inline' : s.id) === e.script && s.digest === e.sh` |
| engine: src/checks-tls.mjs | 9 of 10 | line 69 boundary-ge-to-gt: `if (Number.isFinite(notAfter) && notAfter >= now && notAfter - now < EXPIRY_WARNING_DAYS * 86_400_000) {` |
| engine: src/checks-variants.mjs | 7 of 10 | line 126 or-to-and: `if (!v \|\| v.version < 2 \|\| /[{}]/.test(v.rest)) continue;`<br>line 308 and-to-or: `if (r.status === 401 \|\| ([400, 200, 422].includes(r.status) && AUTH_ANSWER.test(body) && !/<html/i.test(body))) found.push({ path, first: r `<br>line 326 or-to-and: `if (r.status === 429 \|\| r.status === 423 \|\| /locked\|too many\|try again later/i.test(textOf(r))) { slowed = true; break; }` |
| engine: src/checks-websocket.mjs | 7 of 10 | line 93 negation-removed: `for (const a of socketAddressesIn(root.responseText, root.url ?? at(baseUrl, '/'))) if (!named.includes(a)) named.push(a);`<br>line 221 negation-removed: `request.on('error', error => { if (!settled) { settled = true; resolve({ status: 0, replies: [], closed: null, error: String(error.code ?? e`<br>line 246 or-to-and: `if (v && typeof v === 'object' && (v.ok === false \|\| v.success === false \|\| v.status === 'error' \|\| v.status === 'denied' \|\| v.status === 'f` |
| engine: src/checks-xss.mjs | 6 of 10 | line 112 boundary-ge-to-gt: `const unreachable = verdicts.filter(v => v.status >= 300 && v.status < 400).length;`<br>line 191 and-to-or: `const fields = [field, ...alsoTry.filter(f => f && f !== field)].slice(0, 4);`<br>line 193 and-to-or: `.filter(path => path && path !== readPath && path !== writePath).slice(0, 15);`<br>line 215 boundary-ge-to-gt: `if (write.status >= 400) {` |

## Worker execution oracles

| File | Killed | Survivors |
| --- | --- | --- |
| worker: src/execution/authorization-oracles.ts | 5 of 6 | line 250 or-to-and: `if (!check.state \|\| (check.form === undefined && check.request?.url === undefined)) {` |
| worker: src/execution/broken-values-oracle.ts | 6 of 6 | none |
| worker: src/execution/calculation-oracles.ts | 4 of 6 | line 365 or-to-and: `if (stated === null \|\| !Number.isInteger(stated) \|\| stated === shown) continue;`<br>line 543 boundary-le-to-lt: `if (text.length > 0 && text.length <= 160) statements.push(text);` |
| worker: src/execution/consent-oracle.ts | 5 of 6 | line 112 and-to-or: `if (given.requests.length === 0 && given.cookies.length === 0)` |
| worker: src/execution/currency-oracle.ts | 6 of 6 | none |
| worker: src/execution/custom-control-oracle.ts | 4 of 6 | line 43 or-to-and: `if (el.getClientRects().length === 0 \|\| getComputedStyle(el).visibility === 'hidden' \|\| el.getAttribute('aria-disabled') === 'true' \|\| (el a`<br>line 62 or-to-and: `const keyFor = (role: string) => role === 'slider' \|\| role === 'spinbutton' ? 'ArrowRight' : role === 'tab' ? 'ArrowRight' : role === 'expan` |
| worker: src/execution/data-extremes-oracle.ts | 6 of 6 | none |
| worker: src/execution/data-states-oracle.ts | 3 of 6 | line 45 boundary-ge-to-gt: `if (lost.length >= 3 \|\| (before.length > 0 && lost.length / before.length >= 0.3))`<br>line 45 or-to-and: `if (lost.length >= 3 \|\| (before.length > 0 && lost.length / before.length >= 0.3))`<br>line 98 boundary-ge-to-gt: `if (missing.length >= 3 \|\| (lines(normal).length > 0 && missing.length / lines(normal).length >= 0.3))` |
| worker: src/execution/delete-oracle.ts | 6 of 6 | none |
| worker: src/execution/disabled-oracle.ts | 3 of 6 | line 62 boundary-ge-to-gt: `if (out.length >= max) break;`<br>line 104 or-to-and: `if (STATE_CHANGING.test(candidate.label) \|\| (candidate.href && STATE_CHANGING.test(candidate.href))) {`<br>line 137 or-to-and: `const sentence = describeEffects(candidate.label \|\| candidate.href \|\| 'control ${candidate.index + 1}', how, effects);` |
| worker: src/execution/disclosure-oracle.ts | 6 of 6 | none |
| worker: src/execution/edit-isolation-oracle.ts | 4 of 6 | line 37 strict-equal-flipped: `if (type === 'checkbox' \|\| type === 'radio') {`<br>line 38 and-to-or: `if (type === 'radio' && !c.checked) { if (!(c.name in out)) out[c.name] = ''; continue; }` |
| worker: src/execution/error-wording-oracle.ts | 4 of 6 | line 29 and-to-or: `return style.display !== 'none' && style.visibility !== 'hidden' && node.getBoundingClientRect().height > 0;`<br>line 44 and-to-or: `if (native && control.validationMessage) messages.push(control.validationMessage);` |
| worker: src/execution/export-oracle.ts | 4 of 6 | line 34 strict-equal-flipped: `if (c === '\r' && body[i + 1] === '\n') i++;`<br>line 80 or-to-and: `if (head.startsWith('%PDF') \|\| head.startsWith('PK') \|\| /\.(pdf\|xlsx?\|ods)$/i.test(name)) {` |
| worker: src/execution/field-widths-oracle.ts | 4 of 6 | line 29 or-to-and: `if (r0.width === 0 \|\| r0.height === 0 \|\| cs.visibility === 'hidden' \|\| cs.display === 'none') continue;`<br>line 45 and-to-or: `if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;` |
| worker: src/execution/filter-oracle.ts | 5 of 6 | line 71 and-to-or: `const options = (await optionsOf(page, name)).filter(o => o.value !== '' && o.label !== '' && !IS_ALL.test(o.label));` |
| worker: src/execution/focus-oracles.ts | 4 of 6 | line 57 or-to-and: `\|\| el.getAttribute('placeholder') \|\| el.getAttribute('name') \|\| el.tagName.toLowerCase()).replace(/\s+/g, ' ').trim().slice(0, 40);`<br>line 140 or-to-and: `if (!el \|\| el === document.body \|\| el === document.documentElement) return null;` |
| worker: src/execution/form-oracles.ts | 3 of 6 | line 503 strict-equal-flipped: `return a === b;`<br>line 745 strict-equal-flipped: `code !== undefined && accepted.some(a => typeof a === 'number' ? a === code : new RegExp('^${String(a).replace(/x/g, '\\d')}$').test(String(`<br>line 1418 strict-equal-flipped: `if (findings.length === 0) return;` |
| worker: src/execution/locale-oracle.ts | 5 of 6 | line 114 or-to-and: `const lost = readings.filter(r => r.signInShown !== baseline.signInShown \|\| new URL(r.url).pathname !== new URL(baseline.url).pathname);` |
| worker: src/execution/owner-behaviour-oracle.ts | 6 of 6 | none |
| worker: src/execution/owner-expectations-oracle.ts | 5 of 6 | line 108 strict-unequal-flipped: `if (label !== target && text !== target) continue;` |
| worker: src/execution/permission-oracle.ts | 5 of 6 | line 40 boundary-ge-to-gt: `if (granted.textLength >= 80 && refused.textLength < granted.textLength * 0.25)` |
| worker: src/execution/repeatable-group-oracle.ts | 3 of 6 | line 45 or-to-and: `if (sibling === name \|\| skeletonOf(sibling) !== skeletonOf(name)) continue;`<br>line 141 and-to-or: `if (error instanceof OracleError && /no named fields/.test(error.message)) return null;`<br>line 174 strict-unequal-flipped: `if (/checkbox\|radio\|hidden\|file/.test(tag) \|\| current !== '') return;` |
| worker: src/execution/resources-oracle.ts | 3 of 6 | line 108 return-false-to-true: `try { url = new URL(load.url); } catch { return false; }`<br>line 170 or-to-and: `.filter(img => img.complete && img.naturalWidth === 0 && (img.currentSrc \|\| img.src) && !(img.currentSrc \|\| img.src).startsWith('data:'))`<br>line 193 or-to-and: `wired: el.hasAttribute('data-method') \|\| el.hasAttribute('data-confirm') \|\| el.hasAttribute('onclick') \|\| el.hasAttribute('download')` |
| worker: src/execution/slow-network-oracle.ts | 6 of 6 | none |
| worker: src/execution/status-message-oracle.ts | 4 of 6 | line 67 or-to-and: `const focusHere = Boolean(active && (el === active \|\| el.contains(active) \|\| active.contains(el)));`<br>line 70 strict-unequal-flipped: `return { messages, focusedOn: active && active !== document.body ? active.tagName.toLowerCase() : 'the page' };` |
| worker: src/execution/structure-oracles.ts | 5 of 6 | line 27 strict-unequal-flipped: `if (!visible(el) && el.tagName !== 'AREA') continue;` |
| worker: src/execution/text-expansion-oracle.ts | 3 of 6 | line 28 or-to-and: `if (r.width === 0 \|\| r.height === 0 \|\| !(el.textContent ?? '').trim()) continue;`<br>line 54 and-to-or: `acceptNode: n => (n.parentElement && !['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEXTAREA'].includes(n.parentElement.tagName) && (n.textContent ?? '')`<br>line 72 boundary-le-to-lt: `if (after.pageOverflow > 8 && before.pageOverflow <= 8) problems.push('the page now scrolls sideways by ${after.pageOverflow}px');` |
| worker: src/execution/timezone-oracle.ts | 6 of 6 | none |
| worker: src/execution/touch-oracle.ts | 5 of 6 | line 36 strict-equal-flipped: `const hidden = (a: Element) => { const r = (a as HTMLElement).getBoundingClientRect(); return r.width === 0 \|\| r.height === 0 \|\| getComputed` |
| worker: src/execution/truncation-oracle.ts | 5 of 6 | line 35 or-to-and: `if (!e?.entered \|\| !e.truncated \|\| !e.rounded) throw new OracleError('The truncation check needs the entered, truncated and rounded figures.` |
| worker: src/execution/url-oracle.ts | 5 of 6 | line 16 return-false-to-true: `try { at = new URL(href); } catch { return false; }` |
| worker: src/execution/visible-labels-oracle.ts | 3 of 6 | line 28 or-to-and: `if (r.width === 0 \|\| r.height === 0) return false;`<br>line 34 and-to-or: `return !(r.width <= 1 && r.height <= 1);`<br>line 66 boundary-le-to-lt: `const above = r.bottom <= own.top + 4 && overlapsH && own.top - r.bottom <= 48;` |
| worker: src/execution/workflow-oracle.ts | 6 of 6 | none |
