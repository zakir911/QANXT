# QA NXT user manual

How to use the platform, screen by screen.

This assumes QA NXT is installed and running. If it is not, start with
**[the installation guide](installation.md)**.

Every screenshot here is of the real product, holding real results. They were captured by
driving a live installation, not assembled by hand — see
[About these screenshots](#about-these-screenshots) at the end.

---

## Contents

1. [What QA NXT does](#1-what-qanxt-does)
2. [Getting around](#2-getting-around)
3. [Setting up a workspace](#3-setting-up-a-workspace)
4. [Discovery: teaching QA NXT the application](#4-discovery-teaching-qanxt-the-application)
5. [Getting tests](#5-getting-tests)
6. [Running tests](#6-running-tests)
7. [Reading a result](#7-reading-a-result)
8. [When a test fails](#8-when-a-test-fails)
9. [When the application changes: self-healing](#9-when-the-application-changes-self-healing)
10. [Security testing](#10-security-testing)
11. [The autonomous agent](#11-the-autonomous-agent)
12. [Asking questions](#12-asking-questions)
13. [The Verification Center](#13-the-verification-center)
14. [Settings: people, providers and quality gates](#14-settings-people-providers-and-quality-gates)
15. [Running from a pipeline](#15-running-from-a-pipeline)
16. [Glossary](#16-glossary)
17. [What QA NXT will not do](#17-what-qanxt-will-not-do)

---

## 1. What QA NXT does

QA NXT tests a web application by driving a real browser, and keeps the evidence.

The loop it runs, and which section of this manual covers each part:

```
   Register an application  ──▶  Discover it        ──▶  Get tests        ──▶  Run them
        (§3)                       (§4)                    (§5)                 (§6)
                                                                                  │
   Approve or reject a repair ◀──  Understand why  ◀──  Read the evidence  ◀──────┘
        (§9)                          (§8)                  (§7)
```

The same application model also feeds **security testing** (§10) — once somebody has authorized
it in writing, which is the one part of the product that starts switched off.

You can also hand the whole loop to the **autonomous agent** (§11), which walks it inside
bounds you set, stops to show you its plan before it writes anything, and writes up what it
found along with what it could not establish. It proposes; it has no authority to change
anything.

**What you need to run it.** Any current browser for the console. The machine QA NXT itself runs
on wants 8 GB of memory and 10 GB of free disk at a minimum, 16 GB and 20 GB comfortably, and
every requirement is in [the installation guide](installation.md#hardware-requirements).

Two ideas run through all of it, and the product is easier to use if you know them:

- **A pass means it ran.** The action executed, the expected behaviour was observed, the
  assertion held, and there is evidence. QA NXT would rather tell you it could not check
  something than tell you it passed.
- **Nothing changes itself without asking.** The agent proposes; a repaired locator is a
  suggestion until you approve it; the platform never edits your tests behind your back.

A third applies wherever security is involved: **untested is not the same as clean**, and QA NXT
reports the difference rather than rounding it down to a green tick.

---

## 2. Getting around

Sign in at `http://localhost:5173`.

![The QA NXT sign-in page with an email and password filled in](images/manual/01-sign-in.png)

Once you are in, two controls in the top bar matter more than anything else:

| | |
| --- | --- |
| **Project** | Almost every page shows one project at a time. If a page looks empty, check this first. |
| Your name / **Sign out** | Your account and role live under **Settings**. |

The **dashboard** is the landing page. It computes everything from stored executions — there
are no estimates on it — and says so plainly when nothing has run yet.

![The quality dashboard showing pass rate and execution counts from real runs](images/manual/02-dashboard.png)

---

## 3. Setting up a workspace

### Create a project

**Projects → New project.** A project groups applications, tests and runs, and carries
settings such as the healing policy and what evidence to capture.

The **key** you choose (`BANK`, `RETAIL`) appears in every test reference and in the CLI, so
keep it short.

The **domain** says what business the application belongs to: banking, logistics,
healthcare and about thirty others, or **Other**. The form asks for it, and you can change it
later under the project's **Settings**.

Test design uses it to add the checks a tester from that business makes without being told,
each named with the domain, for example *"refuses a negative amount in Transfer amount
(Banking)"*:

| Domain | Fields recognised by their label | Must refuse |
| --- | --- | --- |
| Banking, payments, lending, investments, accounting, insurance, e-commerce, travel, food delivery, real estate | amount, payment, transfer, deposit, price, fee, premium, loan | a negative amount; for a payment, transfer or deposit in banking, payments, lending or investments also zero |
| Healthcare, pharma, insurance, identity, HR, banking, lending, education, government, travel | date of birth, age | a date of birth in the future, a negative age, an age of 200 |
| Logistics, transportation, e-commerce, manufacturing, agriculture, food delivery | weight, kg, volume, length, width, height | a negative or zero weight or size |
| Logistics, e-commerce, manufacturing, pharma, healthcare and others moving goods | quantity, qty, units, dosage | a negative quantity |
| Identity, cybersecurity | threshold, score, confidence, already holding a number above 1 | a value above 100 |

In banking, payments, lending and accounting, a box labelled IBAN, SWIFT/BIC, sort code,
account number or routing number is also filled with a value of that shape rather than with
generic text.

Only what is true of practically every application in the business is checked. A field whose
label says it can legitimately go the other way (adjustment, refund, credit, discount,
balance, change) is left alone, and a field that already declares its minimum or maximum gets
the ordinary boundary tests instead. Anything that is your company's policy, such as a limit,
a fee or a rate, belongs in the business rules file (section 5). With no domain, or **Other**,
none of this is added.

![The projects page listing a project with its key](images/manual/03-projects.png)

### Register the application under test

**Applications → Add an application.**

| Field | What to put in it |
| --- | --- |
| **Name** | What your team calls it. |
| **Base URL** | Where the crawl starts. **Point this at a page behind the sign-in**, such as `/dashboard` — see the warning below. |
| **Login URL** | The sign-in page. |
| **Credentials** | A test account. Encrypted before storage; the API never returns them, and a password typed during a run is stored as `***REDACTED***`. |
| **Second step after sign-in (one-time code)** | For an application that asks for a code after the password — see below. |
| **Allowed domains** | Where QA NXT may go. Anything else is refused, and a test that tries is reported `blocked` rather than failed. |
| **Excluded paths** | Paths the crawler must never open. Defaults to `/logout,/signout,/delete`. |
| **Routes to explore** | Optional. Discovery follows links by itself; list a page here only when nothing links to it — see below. |
| **Read the application's sitemap** | On by default. Discovery reads `/sitemap.xml` and explores what it lists. |
| **Respect robots.txt** | On by default — see below. |

![The applications page listing the registered Demo Bank application](images/manual/04-applications.png)

> **Choose the base URL with care.** QA NXT crawls outward from it. If the root of your
> application bounces every visitor to the sign-in page, a crawl starting there can reach
> exactly one page. Give it a page a signed-in user would land on.

#### If sign-in fails

The worker finds the sign-in form the way a person would: it waits for a form that renders
after the page loads, looks inside frames, and handles a user id on one screen and the
password (or a one-time code) on the next. A sign-in with a mobile number and a code and no
password works too.

When it still cannot sign in, the message lists the fields and buttons it saw on the page —
type, name, id and label, never their values — for example
`input[type=text] name="loginId" "Login ID"; button "Proceed"`. Use that to fill in
**Sign-in page fields** under Authentication: a CSS selector for the user name field, the
password field and the sign-in button. Anything left blank is still found automatically.

#### Applications that ask for a one-time code

If the application asks for a code after the password, set **Second step after sign-in**:

- **Fixed test code** — a code the test environment always accepts for the test account
  (many identity providers and in-house MFA services have a test mode for this).
- **Authenticator app secret (TOTP)** — the base32 key behind the QR code shown when the
  test account's authenticator was set up, such as `JBSWY3DPEHPK3PXP`. The worker computes
  the current six-digit code at every sign-in, exactly as the authenticator app would, so
  every discovery and every test run gets a fresh code without anyone being asked.

The worker finds the code field itself (`autocomplete="one-time-code"`, a field named or
labelled otp, code, verification or passcode, or a row of single-digit boxes) and types
the code key by key. A screen with no button, which moves on by itself once the code is
complete, is simply waited for; otherwise the button beside the code (Verify, Continue,
Submit — never Resend) is pressed, or Enter. It then checks the prompt has gone. A code that is
refused fails the sign-in with a reason; so does a prompt for a code when none is set,
rather than exploring the code page and calling it the application. The code or secret is
encrypted with the password and masked in all evidence.

Codes sent by **SMS or email** cannot be read automatically. Ask for a fixed test code for
the test account, or an authenticator secret instead.

#### Reaching pages nothing links to

You do not have to list your pages. Discovery starts at the base URL and follows every link
it finds, page after page, within the crawl depth and page budget.

Discovery follows links. That is enough for a site with a navigation bar of `<a href>`
elements, and not enough for a lot of real admin applications, where the menu is a set of
buttons that route in JavaScript, or lives behind a hamburger, or is built from the signed-in
user's permissions after the page loads. Point discovery at one of those and it maps one
page: the one it landed on.

Three things get you the rest of the application, in the order worth trying:

1. **List the routes.** Put them in **Routes to explore**, one per line. `/users` and
   `https://admin.example.com/users` both work, so a path from your router config or a URL
   pasted from the address bar are equally fine. Each one still has to pass the allowed
   domains, the excluded paths and robots.txt — listing a route grants no exemption.
2. **Leave the sitemap on.** If your application publishes `/sitemap.xml`, discovery reads it
   and explores what it lists, up to 500 URLs. It is read through the signed-in session, so a
   sitemap behind the login works. A sitemap index is followed one level.
3. **Set "How discovery explores" to navigation.** Discovery then clicks navigation controls —
   links, menu items, tabs, buttons that look like navigation — instead of only following
   `href`s. It will not click anything that looks like it changes data: nothing matching
   delete, remove, submit, pay, send, cancel and the like. This finds menus you did not know
   to list, and costs more of the action budget per page.

A run that mapped a single page says so and says why, in the exploration log, rather than
reporting "completed" and leaving you to guess. If it names navigation controls it did not
follow, option 3 is your answer. If it found no links at all and no routes were listed,
option 1 is.

#### Mapping your application does not change it

Discovery will not follow a link that performs an operation, not only decline to click a
button that does. That matters on an application that changes state through links, which is
normal in anything written before anti-forgery tokens were: a crawl of a permit register
approved all three permits in it before this rule existed.

A link is left alone when its own words say it acts **and** it names a particular record —
`Approve` pointing at `/approve.asp?id=1`, `Cancel` pointing at `/orders/99/cancel`. A
narrow set of words acts on arrival with nothing to act on at all — delete, clear, reset,
revoke, sign out — and those are left alone wherever they appear.

A link that opens a screen is followed, even when it reads like an act. `New application`,
`Fund transfer`, `Checkout`, `Save a draft` and `Upload a document` all name where you are
going; the change happens when you submit the form they open, and that submit control is a
button, which was never clicked. A link inside a navigation region is followed for the same
reason.

Every link discovery declines is named in the exploration log, counted in a line at the end,
and **recorded as a security gap on the application** — because a `GET` that approves
something can be triggered by anyone who gets one of your users to open a URL, and that is
worth your attention whether or not we tested it. The gap says plainly that discovery saw
the link and did not establish what it does, and what would let it: authorize destructive
testing for the application so the scan may follow it, or open it once by hand and check
that the operation needs a `POST` and an anti-forgery token.

To map those links anyway, turn on state-changing interaction for the application. Do that
against a disposable environment, not one holding data you care about.

#### Respect robots.txt

Left on, discovery reads `robots.txt` from each host it crawls and will not open a path the
file disallows for the browser's user-agent. `Allow` rules are honoured, so a path carved
back out of a broader `Disallow` is still explored. A `Crawl-delay` is honoured too, up to
ten seconds — a longer one would spend the whole exploration budget waiting, and the
exploration log says when the cap applied.

Two cases are worth knowing before you point it at a site you do not run:

- **If `robots.txt` cannot be read at all** — the request fails, or the server answers 429 or
  5xx — nothing on that host is explored. Rules nobody can see are not permission. The
  exploration log says exactly this, so a run that maps nothing does not look like an empty
  application.
- **If there is no `robots.txt`** (a 404), the site publishes no rules and everything within
  your allowed domains and budgets is explored.

Each application's card on the Applications page says which way the setting is: "robots.txt is
respected" in passing when it is on, and a **robots.txt is ignored** badge when it is not, so
you can see it across a list without opening anything. The checkbox beside **Run discovery**
changes it, and turning it off asks you to confirm first. Somebody without
`application:write` still sees the state; they just cannot change it.

Turning it off is a deliberate choice about somebody else's application, so it is written to
the audit log with who made it. Turn it off for an application you are responsible for.

---

## 4. Discovery: teaching QA NXT the application

Everything downstream works from a model of your application, and discovery is what builds
it. **Discovery → run it** against an application.

QA NXT signs in with the credentials you stored, crawls within the bounds you set, and records
each page, the elements on it, how pages link to each other, and the API calls the pages make
while it drives them.

![The discovery page showing a completed crawl](images/manual/06-discovery.png)

Open the model from **Applications → (your application) → map**:

![The application map: nine pages grouped by depth, each with its kind, element count and whether it needs authentication](images/manual/05-application-model.png)

Worth understanding here:

- **Pages are grouped by how many clicks they are from the entry point.** Depth is what the
  crawl bounds limit.
- **Each page has a kind** — login, list, form, dashboard, settings. The test generator uses
  this to decide what kind of test is worth writing.
- **`authenticated`** marks pages only reachable when signed in.
- **Elements carry a preferred locator** — a test id, a role and name, or a label — rather
  than a position in the page structure. This is what makes a test survive a redesign, and
  what self-healing later reasons about.

Re-run discovery whenever the application changes shape. It does not overwrite your tests.

When a re-run finds that a form changed, it files a task for a person, titled *Confirm what
changed on* the form. The task lists each change:

- a field added, with any default and whether it is required;
- a field removed;
- a default value or checked state that changed;
- a field that became required, or stopped being required.

Check each change against what the release was meant to do, and record Passed or Failed. Values
that change on every load are left out: a hidden field's value, and a date default that moved to
another date. These tasks do not count as human checks in coverage.

### What a map leaves out, and how to tell

A crawl stops when it runs out of budget, not when it runs out of application, and on a
large application those are different moments. When a budget stops it, the run says how
many URLs were still queued and names some of them, so a map of 150 pages that left four
hundred behind does not read the same as one that left four. Raise the budget on the
application, or list the routes that matter, and run it again.

Discovery also opens only a few instances of each route: three `/orders/{id}` pages teach
what one does, and without that cap a list of a thousand records becomes a thousand
near-identical pages. The run reports how many pages that cap kept closed, per route.
The number is the application's **Pages per route** setting: 3 unless you change it, and 0 maps
every page. Raise it when records in different states render differently, for example an
order that is open and one that is closed, because a defect on a state none of the sampled
pages is in will not be reached.

Discovery also says what it **could not read**. It does not go inside shadow roots or frames,
it cannot read what is drawn on a canvas, and it maps a list that loads as you scroll only as
far as it had loaded. Each page holding one of these is listed, one gap per kind, marked
**unsupported** with a way to cover it by hand. A list is called scroll-loaded only if it grows
after the scroll and not while nobody scrolls, so a live feed is not mistaken for one.

Each of these limits is also recorded as a **coverage gap**, so it appears in the coverage view
and counts against coverage instead of living only in the run's log: one gap per route the cap
kept closed (with up to ten of the addresses not opened), one when the budget stopped the crawl
(with what was still waiting), and one per route from your route list or the sitemap that
discovery did not map, with the reason. That last kind needs a person to say whether the route
still exists, and it is added to the page count, so a listed page nothing reached lowers page
coverage. The next discovery replaces these gaps with its own.

Each mapped page also records which sources found it: the start address, links or controls on
other pages, the sitemap, your route list, or another account. The application map shows them on
every page. A page that only the sitemap or the route list names, with no mapped page linking to
it, is marked "not linked from any page", because a user cannot navigate there. When a sitemap
was read, the run's log also lists pages that links reach and the sitemap leaves out.

The map also lists the **states** each page was seen in while it was mapped: a loading
indicator as the page arrived (or one still showing three seconds after it settled), a line
saying there is nothing to show, and an error, either an error status or an error alert outside
a form. Hover a state to see what showed it. Only what was seen is listed: a page with no state
listed may still have one. In coverage, these states count in the States row. A loading or error
state counts as tested where its page has the test that forces its data requests to fail and to
be slow. No check yet reads an empty state, so each one counts as untested, and the row says so.

Applications built with a bundler and CSS-in-JS are mapped the same way. Discovery never stores
a locator that leans on a hashed class name or an element id a framework generated (React's
`:r1:`, MUI, Ember, Ext JS, Headless UI, Radix, react-select and ids carrying a hash or a long
counter), because those change between builds and the test would break without the screen
changing. A hand-written id such as `email` is still used.

You can **correct the map**. Select a page on the application map to give it a name of your own
or to remove it. Removing needs a reason, is written to the audit trail, and takes the page and
its forms out of test design, the security scan and the page count in coverage. A removed page
stays on the map, struck through, so you can restore it. A later discovery keeps both
corrections: it updates the page's own title underneath your name, and it does not put back a
page you removed. A wizard step you removed is still driven through to reach the steps after it.

Every discovery after the first also ends its log with a comparison against the previous
completed one: the pages it found that no discovery had seen before, the pages the previous one
saw and this one did not, and the pages whose title, kind or answer changed (a page that started
answering 500 is in that list). A page an older discovery saw that comes back is listed as back,
not as new.

**Which instances it opens matters more than it sounds.** Where a list shows a column its
records differ in by a few values — a status, a type, an owner — discovery takes one record
of each value before a second of any, instead of the first three rows. This is why: a rule
that only applies to a cancelled order can only be tested on a cancelled order, and an
application usually stops linking to the very pages where such a rule lives. Taking the
first three rows of a list tends to find three records in the same state. The run names the
column it spread across and the values it took.

Discovery works this out from the shape of the column and not from what it means: a column
every row agrees on says nothing, a column where every row differs is a reference or a date,
and a column taking a handful of values across many rows is the one worth covering —
whatever your application calls it.

**And a map is one identity's view, which is the limit that catches people.** Discovery signs
in as the account you configured and walks the application as that account sees it. A control
your application does not render for that role is on no page in the map, so it was never
followed — not declined, not skipped, simply absent, with nothing left behind to count. The
run says so at the end, and it deliberately does not put a number on it, because a control
that was never drawn leaves no trace to count and any number would be invented.

This is worth acting on rather than noting. On this project's own 137-screen lab, the account
the measurements used held `shipment:cancel` and not `claim:settle`: the crawl reached the
cancel screen three times over and never once reached the settle screen, because there was no
Settle button on the page for that role. Mapping again as an account holding the other
permissions found it on the first pass. If your application hides controls by role — and most
do — then one map is one role's worth of coverage, and the honest way to cover the rest is to
map again as the other roles.

---

## 5. Getting tests

Two ways in, and they coexist.

### Generate them from a requirement

**Test cases → Generate.** Write the requirement in plain English — *"Customer can sign in
and view their account balance"* — and QA NXT plans tests against the model discovery built.

![The test case list, showing generated and imported tests](images/manual/07-test-cases.png)

Open one to see exactly what it will do. A generated test is not a black box: every step
names its action, its target and its expectation, and you can edit it.

![A generated test case showing its steps, targets and assertions](images/manual/08-generated-test.png)

> **Read generated tests before you trust them.** They are a first draft written from the
> model, not from your intent. Where QA NXT cannot tell what a success looks like, it says so
> in the expected result rather than inventing an assertion — a test that cannot fail is
> worse than no test.

**With no model provider configured**, generation uses QA NXT's built-in deterministic rules,
and every result is labelled as such. To use a hosted model instead, see
[§14](#14-settings-people-providers-and-quality-gates).

### Record a journey

Drive the application yourself with the browser extension and import what you did. This is
the right tool when the test is *"the thing our customers actually do"* rather than something
derivable from the page structure.

![A test case imported from a recorded journey](images/manual/09-recorded-test.png)

A recorded password is never stored as text — it becomes a `${secret:…}` reference resolved
at run time.

**Journeys QA NXT inferred.** Where discovery reached a page by clicking, the designer writes a
journey test that clicks the same way ("Orders: is reached from Home through "Orders""). By default
these count and run straight away. Tick **Confirm inferred journeys before they count** in the
testing configuration to file each new one as a **draft** instead: it does not run or count until
someone confirms it. In the test repository, filter by Lifecycle: Draft, then confirm (Active),
edit, or reject (Archived) each one. A rejected journey stays rejected when tests are generated
again, and generation says how many journeys it filed as drafts.

**The email an action sends.** Point the application's email at a test mailbox (Mailpit or
MailHog) and set `QANXT_INBOX_URL` on the worker to its address. Then write
`notify /orders/o-1 press "Approve" sends to "buyer@shop.test" containing "o-1", "approved"`.
The test notes which messages to that address are already in the mailbox, so only new ones count
and the clocks never have to agree. Then it presses the control (confirmations are accepted). It
fails if no new email reaches the address within 15 seconds, if more than one arrives for the one
press, or if the email does not carry every stated word in its subject or body (read as text, with
the markup removed). It also fails on a 5xx answer. A refused press is not evaluated, and so is a
run with no mailbox configured. With no `notify` line, the coverage plan lists notifications as
needing review. SMS, push and in-app messages are not read. It runs only when the run allows
destructive actions.

`notify /settings press "Post a comment" sends nothing to "c@shop.test"` states that an action sends
nothing, for example a notification the account opted out of. The mailbox is watched for the whole
15 seconds, and any email to that address fails it. Pair it with a `notify ... sends to` line for a
type the account still receives. Otherwise a mailbox that receives nothing at all would pass it.
The words a `notify` line requires are read as written, so writing them in the user's language
checks that the email is in that language.

**Where a created record must appear.** Write
`follow /orders/new "Customer" with "Amount" = "12.50" press "Save order" shows on /orders, /orders?q={value}, /invoices`.
The test types a unique marker into the named field, fills the other values, and saves. The screen
it lands on must show the marker. Then each listed screen must open and show it: the list, a
search (`{value}` is replaced by the marker), a report, or a screen in another module. It fails
naming each screen that does not open or does not show the record, and says how many did. A crash
fails; a refused save is not evaluated. With no `follow` line, the coverage plan lists this as
needing review. It runs only when the run allows destructive actions.

**Records made on an earlier build.** Write
`keep a kept order /orders/new "Customer" press "Save order" edit "Edit" save "Save order"`.
The first run creates the record and remembers its address and marker. Every later run, on
whatever build is deployed then, opens it and fails if it no longer opens or no longer shows its
marker. With `edit ... save ...` it also changes the marked field, checks the change is shown, and
puts the value back. So an upgrade that breaks old records is caught on the first run after it.
With no `keep` line, the coverage plan lists this as needing review.

**Importing files.** Write
`import /customers/import "Customer file" press "Import" columns "Name", "Email", "Amount" shows on /customers`.
The test builds files from those columns, with a unique marker in the first column of each row:

- a valid file of two rows: both rows must show on the listing;
- the same file a second time: a row shown twice means a duplicate file made duplicate records;
- a file whose second row has one wrong value: the answer must name that row ("row 2" or
  "line 3") and the row must not be imported;
- a file of headings only, and a file of bytes that are not CSV: neither may crash, and the
  malformed one must be reported.

A value is only called wrong where it is known to be: an address with no @ in an email column, a
word in a number column, the thirteenth month in a date column. Add `bad "Column" = "value"` to
name one yourself; with neither, the bad-row case is not evaluated and says so. A valid file that
is refused means the columns are wrong, so the test is not evaluated. What should happen to a file
that arrives late depends on a schedule, so it is always listed for a person to check. With no
`import` line, the coverage plan lists imports as needing review. It runs only when the run allows
destructive actions.

**What a journey does to another screen, and what a refusal leaves behind.** Write
`effect /payments/new "Reference" with "Amount" = "10" press "Pay" changes "Balance" on /accounts/acc-1 by -10`.
The test reads the figure, makes the submission, and reads the figure again: it must have moved by
exactly the stated amount, whatever the confirmation message said. To force a failure part-way,
give a value a later step refuses:
`effect /payments/new "Reference" with "Payee" = "nobody" press "Pay" refused leaves "Balance" on /accounts/acc-1 unchanged and nothing on /transactions`.
The submission must be refused, the figure must be as it was, and the marker typed into the first
field must show on none of the named screens. Another test or a job may move the same figure, so a
wrong reading is taken again from a fresh start and only counts if it happens twice. A crash fails;
a submission that was accepted is not evaluated, because no failure was forced. Without each kind
of line, the coverage plan lists it as needing review.

**Defects found before.** Each time a defect is fixed, record it by the kind of field it was in:
`past-defect "amount" "-0.01" because "a negative amount was accepted in release 3.2"`. Every
field carrying all of those words (in its label, name or id), on every form, is then given that
value and must refuse it. So the same fix regressing, or the same mistake on a new form, fails.
A line whose words match no field on any form is listed so it can be corrected. With no
`past-defect` line, the coverage plan says the library is empty.

**Policies the business has.** When the project names its business domain, the coverage plan
lists each policy every application in that domain has (for a bank: limits, approvals, fees, rates,
rounding, refunds, eligibility, data retention) that no stated rule mentions. Each one is for a
person: state the rule, or confirm with the owner that it does not apply.

**Exploring.** Every generation adds one exploratory walk of 25 steps from the home screen. Write
`explore /dashboard steps 40 seed 3` to choose where it starts, how long it is and which walk it
takes; with an `explore` line the default walk is left out. Each step is one of: follow a link,
type unusual data into a field (`null`, a very long value, an emoji, an impossible date, markup),
submit that form (only when the run allows changes), go Back, reload, open the screen in three
more tabs, or jump straight to a screen seen earlier, skipping the steps between. After every step,
and in every extra tab, the walk checks four rules: no 5xx answer from the application, no uncaught
script error and no console error from the application's own scripts, no sideways scrolling at a
desktop width, and no sign-in form where the walk started signed in. A failure names the step,
the rule, the last steps taken and the seed; the same seed repeats the same walk. Sign out,
delete, remove, reset and close-account controls are never pressed.

**Personal data in what the browser sends elsewhere.** Write
`private /signup "Email", "Full name" press "Sign up" then /welcome`. The test types recognisable
synthetic values into those fields (an `@example.test` address, a made-up name), submits, opens the
`then` screen, and reads every request the page made: to other hosts, and to the application's own
collection addresses (`/collect`, `/track`, `/log`, `/errors` and the like). If a typed value
appears in an address or a body, plain or URL-encoded, the test fails naming the field and the
host. The form's own submission is where the data should go, so it is not checked. Server logs
cannot be seen from the browser, so they are always listed for a person to check.

**Removing what tests create.** Tests that create records (`follow`, `lifecycle`, `dates`,
`import`, `effect`) mark each one with a `QANXT-…` value. Write
`cleanup /orders?q={value} press "Delete"` and every such test, pass or fail, opens that listing for
each marker it used and presses the control beside the record, accepting a confirmation. A
test that passed but whose records could not be removed fails, saying which record and why. A
failing test is still cleaned up, and its own failure is what is reported. Without a `cleanup`
line the plan counts the tests that leave records behind.

**Correcting and erasing data.** Write
`correct /customers/new "Name" press "Save" edit "Edit" save "Save" shows on /customers, /search?q={value}`.
The test creates a record with a marker, changes the marked field to a second marker and saves.
The record's page and every named screen must then show the new value and no longer the old one;
`{value}` in an address is the value being looked for. A search index or report still holding the
old value fails, naming it. Write
`erase /customers/new "Name" press "Save" then "Delete" gone from /customers, /report`, and the test
first requires each named screen to show the new record (otherwise its absence later would prove
nothing), presses the control on the record's page, and requires the record gone from its page and
from every named screen. `close-account` covers erasing an account. Without these lines the plan
says correction and erasure are not checked.

**What a change request expects.** Write
`change "CR-42" /quote with "Amount" = "120", "Term" = "12" press "Get quote" shows "Monthly £10.00" on /quotes`.
The test fills the valid data, presses the control and requires each quoted text on the named screen
(or, without `on`, on the screen the application moves to). Each text must be absent beforehand:
a text that was already there proves nothing about the change, and the test says so instead of
passing. The test is tagged `change:CR-42`, so a change-impact rule of kind Tag selects it whenever
the files of that change are touched.

**Layout across browsers.** Write `browsers /orders tolerance 8px` (add `reference firefox` to
compare against another browser than Chromium). Run the suite in the reference browser first: that
run records where the screen's headings, controls, fields, images, tables and landmarks are, at a
1280 by 800 window. Every run after it, in any browser, fails if one of those is missing, or moved
or resized by more than the tolerance, and names it. Images are not compared pixel by pixel,
because every browser draws fonts differently. A recorded layout is kept until a person clears it.

**The health address.** Write `health /healthz`. Every generation asks the application once
whether that address answers 2xx and, where it lists its parts as JSON, whether any is down. With
no line, `/health`, `/healthz`, `/api/health`, `/actuator/health`, `/status` and `/health/ready`
are tried in turn. Each is compared with a request to an address that cannot exist, so a
single-page application that answers every address with the same page is not read as healthy.
The same generation also asks once what an address that does not exist shows, whether an
environment of the project marked as anything but production can be indexed by search engines,
and, where the application declares a web app manifest, whether it opens offline.

**Response times and request size.** Write `response-time GET /api/orders 500ms` (or `2s`; the
method defaults to GET). Each line becomes one performance test that calls the address once to
warm up and then twenty times in a row as the signed-in account, and fails when the 95th
percentile is above the limit. Only GET and HEAD can be timed, because timing repeats the call:
a write would be made twenty times. An answer that is not 2xx stops the test without a verdict.
This measures one person's wait, not the server under load.

Write `request-limit 1MB` (or `256KB`, or bytes) for the largest request body the application is
meant to accept. Where destructive testing is authorised, the security scan's payload check then
sends each write a body 1 KB under the limit, which has to be accepted, and one 1 KB over, which
has to be refused. A body refused at both sizes reaches no verdict, since a field-length rule can
refuse both. With no line, the check only asks whether a 12 MB body is refused.

**What the application should look like and say, stated once.** Each of these lines designs one
test for the whole application. None is guessed: without the line, nothing is checked.

```
version 2.4.1 at /api/version                  # the build meant to be deployed; a page works too
page-budget 1500KB 60 requests 40% unused      # any of the three; up to eight mapped pages are weighed
clicks /payments/new 3                         # reachable from the start page in 3 clicks on visible links
glossary "Sign in" not "Log in", "Login"       # a name the glossary rules out, on any page read
style fonts "Inter", "Arial"                   # the first font of every element with text
style colours 0a2540, ffffff, 111              # hex without # (a space then # starts a comment)
logo img.site-logo                             # not stretched, and not drawn larger than its pixels
default /customers/new "Country" "United Kingdom"
default /customers/new "Middle name" ""        # "" means the field opens empty
cookies session, csrftoken, _ga*               # the cookie policy; * covers a family of names
service https://maps.example.com/health 200    # each third-party service and the status it should give
```

The build check reads the address's text with scripts left out, so a library version inside a
script is not mistaken for the build. When the build is not found, it names any version numbers it
did find. The unused-script share uses the browser's own coverage of which functions ran.
`clicks` follows only links a person can see and never a sign-out link. It stops after 120 pages
without a verdict. A field is found by its label; a label used by two fields reaches no verdict.
A feature that should be shown to one account and not another is stated with
`access <account> /path "Control" offered|withheld`, described below.

`smoke-time 5m` (or `90s`) states how long the smoke tests may take. Each run's page then shows
the time from the first smoke test starting to the last one finishing, and marks it when it is over
the limit. When a run covers several applications, the strictest limit applies. A smoke test is
one in the Smoke category or tagged `smoke`.

More lines of the same kind:

```
reading-level 8                     # Flesch-Kincaid grade of the paragraphs, lists and hints
units metric                        # or imperial; a quantity in the other system fails
minified-scripts                    # own scripts over 2 KB minified, and no source map served
production https://app.example.com  # this environment's response settings must match production
```

`reading-level` measures paragraphs, list items and hints on up to twelve pages. It leaves out
navigation, headers and footers, and skips pages with fewer than 30 words. `units` reads page text
and field values, and only counts a number followed by a unit: `5 lbs` fails a metric application,
`2.5 kg` fails an imperial one. `production` requests the same addresses from both environments,
read-only and without following redirects, and lists each difference in status, security headers,
cache headers, server headers and cookie flags.

**Checks every application gets on its mapped pages.** These need no statement. Each one is
designed when its category is in the testing profile, and each says *not evaluated* when a page has
nothing for it to look at (no table, no video):

- A control that has keyboard focus is never hidden under a fixed or sticky bar (WCAG 2.4.11).
- Video and audio have controls and play, and videos have captions.
- In a 390px window, wide tables, charts and code blocks scroll in a box of their own.
- Every table column has a header, each column of numbers is aligned one way, and no cell spills.
- Help is in the same place on every page (WCAG 3.2.6). A form's confirm and cancel buttons are
  the same way round on every page. Each control in the header, navigation and footer is drawn the
  same way on every page.
- A disabled control looks different from an enabled one of the same kind.
- A download link delivers a file with content, a same-site link that opens a new window loads,
  and a *Copy* button puts text on the clipboard.
- A seeded walk of fifteen visible links meets no script error and no server error. It never follows
  sign-out, delete or file links, and never presses a button. The seed comes from the application's
  address, so every run takes the same walk and a failure names the path to reproduce it.

- Three or more repeated items (rows, cards, fields) line up within 2px: a stacked list shares its
  left edge and width, and items side by side keep one gap.
- Charts have a name a screen reader announces. A chart with two or more series has a legend. A chart
  that draws nothing says why. Whether its values are right is a `figures` statement's question.
- No word is spelled differently from the way the application spells it elsewhere. There is no
  dictionary: a word seen once or twice, one letter away from a word seen three times as often, is
  reported. A word the application never spells correctly is not found this way. `spelling allow
  "Qanxt", "Payee"` accepts words as written.

`low-end 5s` adds the start page loaded as a slow phone: CPU four times slower, 1.6 Mbps, 150 ms
latency.

**Three behaviour checks on mapped pages**, each under its own category:

- **Repeated data calls (Performance).** The fetch and XHR calls each page sends while it loads are
  recorded. A GET sent more than once fails, but only if it repeats on a second load. The pass
  message lists the three slowest calls with their timings. Database queries behind those calls
  are not visible to the tool.
- **Autofill (Functional).** The first mapped form is filled twice: typed, then set the way a
  password manager sets values (no keystrokes). It fails if the autofilled values are wiped, or
  the submit stays disabled when typing enables it. Nothing is submitted.
- **Dead clicks (Usability).** Things outside the real controls that have a pointer cursor, or are
  underlined in a link colour, are pressed. One that changes nothing, sends nothing and goes
  nowhere is reported as a possible confusion point. Anything that reads as destructive is not
  pressed. Clicks real users repeat are not visible to the tool without their sessions.

**Missing browser features (Compatibility).** Up to four pages are loaded with
IntersectionObserver, ResizeObserver, clipboard, share, notifications and service workers missing,
and with storage refusing access as in a private window. Each page is first loaded as it is, and
one that throws an error anyway is left out. A new script error fails, naming the missing feature
that causes it. The signed-in session is carried into the stripped browser.

**Session time limit (WCAG 2.2.1).** Every application gets a check that watches the first mapped
page. The page's own clock is moved forward a minute at a time for 30 minutes, or for the length
stated with `time-limit 20m`. The verdict:

- **Passes** if the page warns before the session ends, offers a control to extend it (or a confirm
  to accept), and pressing it keeps the user signed in.
- **Fails** if the user is signed out with no warning, or if the warning has nothing to press, or if
  pressing it does not extend the session.
- **No verdict** if nothing happens. A limit enforced only by the server does not move with the
  page's clock.

Words already on the page when it opened, such as a menu's *Sign out*, are not read as a warning.

**Alerts.** The **Alerts reach the right person in time** checklist takes one line per alert:
`Repeated failed sign-ins | security on-call | 15m`. The person who should be told writes
`alerted after 6m` or `not alerted` in the comment. The summary counts how many arrived within
their agreed time. Run a security scan to set off the security alerts.

**API versions.** State each supported version as allowed and each retired one as refused:
`access customer GET /api/v2/orders allowed` and `access customer GET /api/v1/orders refused`.
A retired version that answers 410 Gone counts as refused, the same as 401, 403 and 404.

**Reference results from an old system.** When a figure must match what the system being
replaced produced, state it as a calculation rule with the old figure on one side:
`expect totalRevenue == 12345.67` on `/reports/monthly?month=2026-03`. Anything else on the
screen fails the rule, naming both figures.

**The wording of a message.** `change` states the exact text a screen must show after an action.
For example, `change "MSG-1" /payees/new with "Sort code" = "12" press "Save" shows "Enter a
6-digit sort code"` requires that sentence after the save, and requires it to be absent beforehand.

**The whole life of a record.** Write
`lifecycle /orders/new "Customer" press "Save" then "Approve" shows "Approved", "Ship" shows "Shipped", "Archive" shows "Archived"`.
The test creates the record, then on the record's own page presses each control in order,
accepting any confirmation, and requires the record to show that state's word afterwards. It fails
naming the step and the states already reached: when a control is missing, refused, ignored, or the
record stops opening. A word already shown before its move is not evaluated, because the move could
not be told apart. A later state is always reached by creating the data and making each earlier
move first. With no `lifecycle` line, the coverage plan lists it as needing review.

**Reports: dates on a boundary.** Write
`dates /orders/new "Customer" date "Order date" press "Save" report /reports/orders?from={from}&to={to}`.
The test creates a record dated 31 March, and where the field takes a time as well, one at 23:59
and one at 00:00. Each must appear once in the report for that day and for 30 March to 1 April,
and not at all for the day before or the day after. That catches an end date that leaves out its
own day, a record counted twice across a month, and a time converted into the next or previous day.

**Reports: totals from the records.** Write
`total "Total" on /reports/sales equals sum of "orders[].amount" in /api/orders`. The test adds up
`amount` over the list at `orders` in the JSON answer (`[].amount` for a bare list), and compares the
figure the screen shows. A difference is read again before it counts. Records at another system
are read only once the operator names its origin in `QANXT_RULE_SOURCE_ORIGINS`.

**A role changed while the account is signed in.** Write
`role-change tester two on /admin/users/u-2 press "Remove ordering" then /orders/new refused` to
name a right the primary account (the administrator) can take from another account, and a screen
that right opens. The account is signed in in a session of its own, and must open the screen
first; if it cannot, the test is not evaluated. The administrator then presses the control
(confirmations are accepted). The account's open session, never signed in again, must now be
refused the screen: a 401, 403, 404 or 410, a password prompt, or being sent elsewhere. The test
fails if the session still opens it, or on a 5xx answer. A refused change is not evaluated. It
checks that the change applies at once. An application whose stated policy is to apply roles at
the next sign-in would fail this test, so write the line only when the change should apply at once.
It runs only when the run allows destructive actions.

**Closing an account.** Write
`close-account tester two on /settings/close press "Close my account"` to name a configured
account that is safe to close and the screen it is closed from. The primary account cannot be
named, because every other test signs in as it. The test signs in as the account first; if that
fails it is not evaluated, since a refused sign-in afterwards would prove nothing. Then the
account closes itself from its own session (confirmations are accepted). The test fails if a new
sign-in as the account still succeeds, or if the session it closed from still opens the screen.
It also fails on a 5xx answer. What happens to the closed account's records is the owner's data
policy, so every `close-account` line also lists that as needing review. It runs only when the run
allows destructive actions and the application signs in with a form.

**A change reaching the screens that depend on it.** Write
`affects /orders/o-1 press "Cancel order" then /invoices/inv-1 shows "Void" and /shipments/s-1 shows "Cancelled"`
to name the screens that depend on a record and what each should show once it changes. The record
must be safe to change. The test reads each dependent screen first, as the browser draws it, and is
not evaluated if one already shows its words or does not open. Then it presses the control
(confirmations are accepted) and reads each dependent screen again. It fails if any dependent
screen does not show its words or no longer opens, and says how many did follow. It also fails on
a 5xx answer. A refused press (4xx) is not evaluated. With no `affects` line, the coverage plan
lists this as needing review. It runs only when the run allows destructive actions.

**Deleting a record others depend on.** Write
`delete-parent /customers/c-9 press "Delete customer" with child /orders/o-77 blocked` (or
`cascade`) to state your rule for deleting a record that another record depends on. Both records
must be safe to delete. The test presses the control on the parent (confirmations are accepted)
and then asks whether each record still opens. With `blocked`, the test fails if the parent was
deleted, if the dependent was deleted instead, or if the refusal was silent. A refusal must come
with a refusal status (400, 403, 409 or 422) or a message saying the record is in use. With
`cascade`, the test fails if the dependent still opens after the parent is gone, because that
record is now an orphan. A 5xx answer fails under either rule. With no `delete-parent` line, the
coverage plan lists this as needing review. It runs only when the run allows destructive actions.

**Bulk actions on the rows you name.** Write
`bulk /orders select "ord-1", "ord-10" press "Approve selected" sets "Status" to "Approved"` to get
one test of a bulk action. Name at least two rows that are safe to change, each by a cell that
reads exactly its name. The test ticks those rows' checkboxes, presses the control (confirmations
are accepted) and reads the listing again. It fails if any row that was not selected changed, if
the action answers 5xx, or if a selected row was left unchanged without the application saying so.
When some rows fail, the message has to name them. When the whole action fails, saying so is
enough. A row that is no longer listed counts as changed, so an action that removes rows instead
of setting the value fails. A selected row already showing the new value, or no other row that could show a change,
is not evaluated. It runs only when the run allows destructive actions.

**A save after the record was deleted.** Write
`deleted-while-open /payees/p-9/edit "Nickname" delete on /payees/p-9 press "Remove payee"` to get
one negative test for a record that is safe to delete. It opens the edit screen and deletes the
record from another tab, then changes the field and saves. Add `by supervisor vance` at the end to
make the delete as another configured account instead (that needs a form sign-in). Browser and
on-page confirmations are accepted. The test fails if the save crashes (a 5xx answer or a server
error on the screen), if the save brings the deleted record back, or if the save is answered as
if it worked while the change went nowhere. It passes when the application answers 404, 409, 410
or 412, or says the record no longer exists. If pressing the control leaves the record in place,
the test is not evaluated. It runs only when the run allows destructive actions.

**Figures held across a migration.** In `business-rules.txt`, write
`snapshot <name> on /listing-path`, for example `snapshot accounts on /accounts`, to get one
data-integrity test for that listing. Its first run records how many rows the listing shows, the
total of every column whose cells are all figures, and up to three sample records with the heading
each one's own page opens with. That run is not evaluated, and its result says what it recorded.
Every later run is held to those figures. It fails if the row count or a column total has moved,
if a column no longer holds only figures, or if a sample record no longer opens or opens with a
different heading. Run it before and after a migration or an upgrade. A run never replaces the
recording. To record new figures after a change that was meant to move them, clear the recording
under the test (`DELETE /api/v1/testcases/{id}/recorded-figures`, needs test write permission,
and it is audited). Point it at a listing nothing else changes while it runs, because tests that
add records would move its count.

**Records a test made, listed once.** Every listing and report screen gets a data-integrity test
that looks for the records QA NXT's own tests made. A value made fresh for one execution (`qanxt-`
and twelve hex digits, or a business rule's `{unique}`) can only have been submitted once, so
finding it on two rows means one submission made two records, and the test fails. A listed test
record whose own link answers 404 or 410 is an orphan, and the test fails. Only links on the
application's own address are opened. The fixed form markers (`QANXT-` and a short code) are the
same every run, so two of them on a listing are two runs and do not fail. A listing that shows no
test record is not evaluated, so run it after the form tests that submit there.

**UI checks as every account.** Tick **Run each screen's UI checks as every account** to repeat
each screen's whole-screen checks (the accessibility scan, layout at every width, text at 200%, and
the resource check) signed in as every other configured account that discovery saw that screen
as. Each copy is its own test, named "(as teller duarte)", with its own result and history. Checks
built from one account's own controls (the content check, focus order, links) are not repeated,
because another account may rightly be shown different controls. Discovery records who saw a
screen only when more than one account is configured. Off by default, because it multiplies those
tests by the number of accounts.

### Generate a full suite for every form

**Testing → Generate tests.** Discovery records every form it finds: each field, the limits the
page declares for it (required, minimum and maximum length, minimum and maximum value, step,
pattern, accepted file types), its options, which wizard step it is on, and — by changing each
select, checkbox and radio group without submitting anything — which fields appear, disappear
or are repopulated by each answer.

From that, QA NXT designs a test suite for every form, category by category: valid
submissions, every required field on its own, declared formats, every boundary
(min−1, min, min+1, max−1, max, max+1), equivalence partitions, awkward input (spaces, tabs,
Unicode, emoji, HTML and encoded characters, very long and null-like values), cross-field rules,
conditional fields, wizards, duplicate submission, error handling, recovery, state transitions,
security indicators, accessibility, API correlation, performance, responsive layouts, browsers,
visual baselines and deterministic exploration. **No AI model is involved**, the count is not
capped, and the same form always produces the same suite.

What it cannot test, it says. A field that declares no maximum length gets an *unknown
boundary* gap, never an invented limit. A rule that exists only on the server, a screen-reader
walkthrough or a stored record becomes a gap or a **human verification task** with steps and an
expected result. See `docs/form-testing.md` for the full taxonomy and how each test decides.

**Every page is also checked for values the program failed to produce**: £NaN, "undefined"
where a figure belongs, `[object Object]`, *Invalid Date*, or a template placeholder such as
`{{ total }}` left unfilled. These are not wrong figures a calculation check could catch; they
are not figures at all. Words that are ordinary English ("the rate is undefined for closed
accounts") are not reported, nor is anything inside code blocks or fields a user types into, and
a value must still be on screen a second later, so one shown for a frame while loading does not
count. A failure names the element and the label beside it. The same check reports a **message
key shown instead of its text** (`checkout.error.card_declined`, `ERROR_CARD_DECLINED`) and a
**missing translation** marker. A key counts only as the whole text of an element with three or
more parts, so `IN_PROGRESS`, `v1.2.3`, `docs.example.com` and `report.pdf` are left alone.

**Every page is also asked five questions that need no knowledge of the application:**

- **Layout:** no control overlaps another, sits under another element (a click at its centre
  would land elsewhere), or runs past the window edge on a page that cannot scroll to it, and no
  text is cut off by a box that hides the rest. An ellipsis or a `title` is the design saying
  "there is more" and is not reported; nor is a skip link parked off screen or text hidden for
  screen readers. Under a layer covering most of the window, such as a dialog, "covered" cannot be
  judged and the test says so rather than passing.
- **Loading ends:** no spinner, skeleton, indefinite progress bar or `aria-busy` region is still
  showing ten seconds after the page loads. A progress bar that states its progress is not stuck.
- **Moving content can be paused** (WCAG 2.2.2): a large animation, autoplaying video or
  self-advancing carousel that runs for more than five seconds needs a pause, stop or hide control.
- **Phone keyboards**, on pages with fields: a field labelled as an email, phone number, code or
  amount must say so in its type, `inputmode` or `autocomplete`, so a phone shows the right keys.
- **Consent**, on pages with checkboxes: no box asking for marketing consent is ticked before the
  person touches it. On the entry page only, no analytics or advertising tracker loads and no
  tracking cookie is set before consent, and no email address is sent to another site in a
  request's address. Only the other site's name is recorded, never the address itself.
- **Lists**, on pages with a table: each column offered as sortable (a button, a link or
  `aria-sort` in its header) is pressed, and a column of numbers or dates must then be in order,
  either way round. A text column that reorders by something the table does not show, such as
  status by priority, is not judged; one whose header changes nothing at all, twice, is reported.
  **Next** must show new rows, not the same page, an empty page or rows already shown, and
  **Previous** must bring the first page back. A page with no sortable header or no Next says so
  rather than passing.

- **Every common width**, where responsive testing is in scope: one test steps the window
  through 320, 360, 390, 430, 768, 1024, 1366 and 1920 pixels and applies the layout rules and
  a sideways-scroll check at each, then puts the window back. 320 is the width WCAG 1.4.10
  requires content to fit. Form suites also turn a phone on its side half-way through filling
  the form, and back, and read every value already typed at both orientations.
- **Core Web Vitals**, where performance is in scope: largest contentful paint, layout shift
  (scored over session windows, as Chrome does) and the time to answer a key press that does
  nothing. A page fails only past Google's "poor" line (LCP over 4 s, CLS over 0.25, INP over
  500 ms) on the better of two loads, because a test machine is not a user's phone; the figures
  are recorded either way.
- **Another site down**, where reliability is in scope: every request to another site is
  refused and the page reloaded. Its own text and headings must still show, and nothing may be
  left loading. A page that loads nothing from elsewhere says so rather than passing.

**Form tests type what a tester types.** Number fields get `1e5`, `007`, `-0` and the 32-bit and
64-bit limits plus one; text boxes that hold numbers also get `+5`, letters, `1,000` and
`1.000,50`. Each is asked only to be handled without a server error, because whether `1,000` is
a thousand is the application's decision. Free text adds Arabic and Hebrew, combining accents and
HTML entities. An email field must accept a plus-tagged address and one on a subdomain; a web
address field must refuse `javascript:` and `data:` addresses, which the browser's own `url`
type lets through.

**Generated API tests ask four more things.** A successful response must not report a failure in
its body (a GraphQL `errors` list, `success: false`, an `error` field), asked only where the
answer discovery saw reported nothing of the kind. With writes authorised, each write endpoint is
sent the body discovery saw with one field left out at a time, and once labelled `text/plain`,
and must answer without a server error. A PUT or DELETE is sent twice: the second must succeed
too, and a second DELETE may say the record is already gone.

**An API document: OpenAPI, Swagger or Postman.** Send the document, JSON or YAML, to
`POST /api/v1/testcases/api-document/{applicationId}/compare` as `{ "document": "..." }`. It
supports OpenAPI 3, Swagger 2 and Postman v2 collections. The comparison lists the documented
operations discovery or a run actually reached, the ones nothing reached, and the endpoints the
application was seen answering that the document does not list. That last list is where
undocumented, and often unprotected, endpoints show up. Pages that answered HTML are left out of
the comparison and counted. A documented `{id}` matches any one segment, so `/accounts/{id}`
matches an observed `/accounts/acc-1003`.

`POST /api/v1/testcases/api-document/{applicationId}/generate` makes tests from the document
alone, and reports, operation by operation, how many tests it made or why it made none. Each
testable operation gets a test that it answers the success status the document declares, with
JSON when the document says JSON, and the fields its example carries. If it requires
authentication, it also gets a test that it refuses a caller with none. If its path takes an
identifier, it gets a test that an identifier nothing owns is a not-found. Only what the
document states is used. An operation whose path parameter has no example in the document is
skipped and named, because an invented identifier tests nothing but a 404. So is one that
declares no success response, and a write, unless writes are allowed. A reference to another file
is not followed, and the result says so.

**A GraphQL schema or a WSDL** goes to the same two addresses.

- **GraphQL.** Send the schema as written (SDL) or the result of an introspection query. Each
  root field becomes a POST of a query to the GraphQL endpoint. A schema names no address, so
  that is `/graphql` unless the first line says otherwise (`# endpoint: /api/graphql`), and the
  result says which was used. The query selects the field's scalar fields, so the request always
  matches the schema. The test expects a 200 with no `errors` list, and the field present
  whenever the schema declares it non-null. A field whose argument is required and has no
  default is skipped and named. Queries are reads. Mutations are writes, though both are POSTs,
  so they wait until writes are allowed.
- **WSDL 1.1** (SOAP 1.1 or 1.2). Each operation of the service's SOAP binding becomes a POST of
  an envelope to the path in the service's address, with its `SOAPAction`. Only the path is used:
  the test always goes to the application under test. The envelope carries each required element
  that has a default or fixed value and leaves optional elements out. An operation with a
  required element that has neither is skipped and named. The test expects a 200 carrying the
  operation's response element, which a SOAP fault does not. SOAP does not say which operations
  change data, so an operation named as a read (`Get…`, `List…`, `Find…`, `Search…` and the like)
  is treated as one, and the rest wait until writes are allowed. The result lists them. The
  document is read with DTDs refused, so it cannot make the platform open a file or fetch an
  address.

**Webhooks the application receives.** Describe one to
`POST /api/v1/testcases/webhooks/{applicationId}/generate`: the path it is delivered to, a
sample payload with `{{event}}` where its event id goes and `{{resource}}` where the record's id
goes, and where its effect can be read (a GET path and the JSON path of a value each delivery
changes, such as a total paid, plus optionally the value two events in sequence leave behind,
such as a status). Add how the provider signs it (the header, an optional prefix such as
`sha256=`, and the name of an environment secret holding the key) and a later event's payload.
You get up to three tests, each judged by the effect rather than the status code. The same event
delivered twice must take effect once, and the first delivery must be seen to change something.
A delivery with a well-formed wrong signature must be refused and change nothing, and the same
delivery signed correctly must then be accepted. Two events about one record delivered in
reverse must leave it as they leave another record delivered in order. Event and record ids are
made new on every run, and the signature is computed at run time over the exact body sent. What
cannot be asked is named with the reason: no signature described, no later event, or an effect
that is not read per record.

**Environment secrets.** A test names a secret as `${secret:name}`. Set one with
`PUT /api/v1/environments/{id}/secrets/{name}` and `{ "value": "..." }` (needs the
*Configure credentials and secrets* permission). It is encrypted at rest. Only names come back
(`GET .../secrets`). `DELETE .../secrets/{name}` removes one.

Every run report states that accessibility is measured against **WCAG 2.2 level AA** and that
the results are test evidence, not a certification. Every security report also says what an
automated scan cannot settle, and recommends a manual penetration test before release, more
firmly when a critical or high finding is open.

**Excel workbooks.** A finished run's page has an *Excel workbook* button
(`GET /api/v1/testruns/{id}/xlsx`). It gives a *Summary* sheet with the run's counts, gate and
build, and a *Tests* sheet with every attempt of every test. The *Counted* column says which
attempt the run's totals and the quality gate use, so a filtered sum agrees with the run. A scan's
page has an *Excel* button (`GET /api/v1/security/scans/{id}/xlsx`) that gives a *Scan* sheet
(checks run and skipped, gate) and a *Findings* sheet: every finding by severity with what was
seen, why it matters, how to fix it, how to see it again, and its status. Numbers are stored as
numbers. Text from the application is stored as text and is never evaluated as a formula, which a
CSV opened in Excel cannot promise. The header row is frozen and filtered.

**A scan as SARIF.** A finished scan's page has a *SARIF* button beside the HTML report and the
CSV (`GET /api/v1/security/scans/{id}/sarif`). The file is SARIF 2.1.0, the format GitHub code
scanning and other pipeline tools read. There is one rule per check that reported and one result
per finding. Critical and High are `error`, Medium is `warning`, and Low and Informational are
`note`. `security-severity` is set in GitHub's bands, so findings sort the same way there. Each
result has a stable fingerprint, so a tool tracks the same finding across scans, and the address
it was made against, relative to the application. A finding set aside as a false positive or an
accepted risk carries a suppression with the note. A resolved finding is left out. The run records
how many checks ran and how many were skipped, so an empty result list is not read as a clean
application. The output validates against the published SARIF 2.1.0 schema.

**Client libraries with published vulnerabilities are named.** Each script the page loads is
read for the library and version it states, in the address it is served from or the licence
banner at the top of the file; another site's script is never fetched. jQuery, AngularJS 1.x,
Bootstrap, lodash, Handlebars, Underscore, Moment and DOMPurify are compared against the
advisories the engine carries, and the finding says the version is established while use of the
affected function is not.

**What hovering reveals, a tap must reach.** Every page where responsive testing is in scope is
asked whether its hover menus work on a touch screen. Each menu that hovering opens is tapped in a
touch-screen browser of the same size carrying the same session. A menu drawn with CSS hover alone
opens on a tap in Chromium and passes. What fails: a menu whose script opens it for a mouse pointer
only, and a menu whose heading is a link the tap follows to a page that does not offer the same
links. A section page that lists its sub-pages is a sound design and passes. A page with no hover
menu passes and says so. Swipes and pinch-zoom are not tested.

**Saving one field changes only that field.** A form whose fields arrive filled with a record
(two or more of them) is an edit form, and gets one test that reads every field, changes a plain
text field to a marked value, saves with the form's own button, opens the form again and reads
every field again. The edited field must hold the new value and the others what they held before;
the old value is then put back. A save the application refused, a save that was not kept, and a
field that now holds a value another test writes (other tests save the same record in parallel)
each give no verdict rather than a defect, and a change must hold on a second reading.

**Every amount carries its currency's decimals.** Each page is asked whether an amount whose
currency is named, by its ISO code or by a symbol that means one currency, shows the decimals ISO
4217 gives it: `JPY 1,200.00` invents a unit the yen does not have, `KWD 12.50` drops the fils a
payment settles in, `$12.5` was formatted without a currency in mind. An amount with no decimals
is not judged, nor three decimals for a two-decimal currency (a fuel price per litre), nor four or
more (a rate), nor anything that reads as an exchange rate; `¥` is skipped because the yuan uses
it with two decimals.

**Serialised objects and open storage are looked for on every page.** A cookie, hidden field or
link parameter carrying a Java, .NET, PHP, Python or Ruby serialised object is reported, recognised
by the format's own header (CWE-502); nothing altered is sent back, and ASP.NET's view state is
left alone because it is serialised by design. A cloud storage bucket the page links to (S3, Google
Cloud Storage, Azure Blob) is asked for its listing without credentials when the storage host is in
the scope; outside the scope it is reported as not checked, never as private.

Altering a signed cookie's signature to see whether it is refused stays a manual test, with the
token-tampering checks.

**An address that edits a record is asked whether a stranger can change it.** Where a PUT or
PATCH address takes a record's identifier, and interaction is authorised, the scan has the owning
account change one text field and read it back, then has another account write a different value
to the same record. It reports CWE-639 only when the owner's record then reads back with the other
account's value, and it writes the original value back afterwards. It needs each account's records
declared (the comma-separated references on the account), and it never uses as the stranger an
account declared to own the same record or an administrator. It never writes to a field named
`username` or `login`, and it uses an email field only when nothing else is text.

**Every page is asked whether it builds addresses from a host the caller supplies.** Each page is
requested twice, the second time with `X-Forwarded-Host` set to a name that cannot resolve. If that
name then appears in the page's redirect or in a link it renders, and did not in the first answer,
the scan reports it: a cache in front of the application could serve the poisoned page to everyone,
and a password-reset link built the same way would point elsewhere. The scan cannot read emails, so
it reports what the page did, not that a reset email was affected.

**A password reset is finished end to end, when a test mailbox is configured.** With
`QANXT_INBOX_URL` set, an account with a known password and destructive testing allowed, the scan
requests a reset, opens the link in the email, sets a new password through the page it leads to,
and then signs in twice. The old password still signing in is reported as High; neither password
signing in is reported as a lockout. A form that only sends you back to sign in and changes
nothing is not called a defect, because it cannot be told from a refused reset. The original
password is put back through a second reset and checked by signing in; if that fails the result
says so in capitals, because the account is left on a password you did not choose. Whether a reset
link expires after a time is not checked: that needs a clock the product cannot move.

**Signing up is followed through its confirmation email, when a test mailbox is configured.**
With `QANXT_INBOX_URL` set and destructive testing allowed, the scan finds the sign-up form,
signs up as a new address at `example.test` (a mail catcher receives mail for any address),
ticks any box the form requires, opens the link in the confirmation email, and signs in. Two
things are reported: a link that does not open, and an account that still cannot sign in after
following it. Whether the new account could sign in *before* confirming is stated in the result,
not reported, because many applications allow that on purpose. If no email arrives, the result
says the application does not appear to confirm addresses. A code to type in, rather than a link,
is not read. The account it creates is not removed, and the result names it, so run this against
a test environment.

**Signing in is asked whether it renews the session.** On a sign-in page served as HTML, the scan
keeps the cookies the page hands an anonymous visitor, signs in through the form carrying exactly
those, and then sends only those old cookies to a page that tells signed-in from anonymous. If they
still read it as the signed-in user, that is session fixation (CWE-384): whoever plants an
identifier before a victim signs in holds their session. A second visitor who never signed in is
the control, so a page that only varies with having a cookie is reported as not testable rather
than as a finding. An application that sets no cookie before sign-in passes; one that serves no
HTML sign-in form is not testable.

**The password-reset form is asked whether it says an account exists.** The reset form is
submitted twice for a configured account and twice for one that cannot exist. A difference is
reported (CWE-204) only when each account's two answers agree with each other, so a page that
prints a new reference or token every time is not mistaken for one. Two of the four submissions ask
the application to send that account a reset, so this runs only where interaction is authorised. A
reset behind a sign-in wall, or nothing at the reset address, is reported as not testable.

**Session identifiers are asked whether they can be guessed.** Six session cookies are collected
from separate visitors to the sign-in page, or, where it issues none, from six sign-ins as the
configured account. A number that rises with each one (CWE-340), or values whose varying part
carries fewer than about 48 bits of randomness (CWE-330), is reported. The values are never written
into the report. An anti-forgery or preference cookie is not a session, and a cookie holding the same
value for everyone, or a session kept in the page rather than a cookie, is reported as not testable.

**What sign-in leaves in the browser's storage is read.** On the sign-in page, the worker signs in as
the configured account in a browser of its own, and reads localStorage and sessionStorage before and
after. A JWT, or a long token under a name such as `access_token`, `session` or `refresh` — including
one inside a stored JSON value — that sign-in put there is reported (CWE-922): every script the page
runs can read it, where an HttpOnly cookie cannot be read. Anything already there before sign-in, and
preferences, are not. The value is never written into the report. Needs a browser and a configured
account; without either it is reported as not testable.

**Three default passwords are tried at the sign-in, and no more.** `admin`/`admin`,
`admin`/`password` and `administrator`/`administrator`. A name you configured as a test account is
never tried, and a production scope refuses all three attempts. A pair is reported only when the
session it hands back reads a protected page as signed in, compared with both an anonymous request
and a deliberately wrong password, so an application that sets a cookie for everyone reports
nothing. If the sign-in cannot be found (it answers 404), this is reported as not testable: declare
the sign-in in the application settings.

**A change-password form is asked whether it needs the old password.** On a page behind a sign-in
that carries a password field, a form that sets a new password without a current-password field is
reported (CWE-620, likely). If a visitor with no session sees the same form, it is a registration
or reset form and is not reported. Nothing is submitted.

**A destination parameter is asked whether a line break can add a header.** Wherever the open
redirect check runs, the parameter is also sent with a line break followed by a harmless marker
header. It is reported (CWE-113) only if that exact header comes back.

**A page's links are read for the account's own session.** On a page behind a sign-in, a link,
image or form address that carries the signed-in account's cookie value, or a `;jsessionid=`
parameter, is reported (CWE-598): an address is kept in history and logs and sent to other sites.
The value itself is never shown in the report.

**The session cookie is also asked where it goes and how long it lasts.** A session cookie with
a `Domain` naming a parent of the host (sent to every sibling host, CWE-1275), and one kept for more
than thirty days on the ordinary sign-in without "remember me" (CWE-613), are each reported. A
`Domain` equal to the host, a cookie that ends with the browser, and the "remember me" branch are
not.

**A page's own scripts are read for credentials.** Up to five scripts a page loads from its own
host are fetched and searched for an AWS access key, a GitHub or Slack token, a Stripe secret key, or
a private key with its body (CWE-798, CWE-321), each reported once per script whichever page loaded
it. The list is stricter than for the page itself, because library code carries the shapes of
secrets as constants; the value is never shown. AWS, GitHub and Slack formats are also looked for in
the page.

**Cross-origin access is asked how its allowlist decides.** Besides an arbitrary origin, an
application that answers cross-origin requests from a list is sent the origin `null` and two
origins built from its own host name with something added before or after it. Any of them trusted
together with credentials is reported (CWE-942). An application with no cross-origin policy, or a
public one without credentials, is not asked further.

**An HTTPS application's handshake is read, once per application.** A server that still completes
a TLS 1.0 or 1.1 handshake (CWE-327), and a certificate that has expired or is not yet valid
(CWE-298), names another host (CWE-297) or is not vouched for by an authority this machine trusts
(CWE-295), are each reported. If your organisation issues its own certificates, add its authority to
the worker with `NODE_EXTRA_CA_CERTS` and the last clears. Nothing is sent after the handshake.
An application served over plain HTTP is not asked; if the worker's own TLS library cannot offer the
old protocols, that is said rather than the server being called clean.

**The application's WebSockets are asked whether they check who opens them, once per
application.** Sockets named in the root page and its scripts, and five conventional addresses
(`/ws`, `/websocket`, `/socket`, Socket.IO, `/cable`), get three handshakes: the application's own
origin with the session, the same without it, and a foreign origin with the session. Reported
(CWE-1385) only when the socket needs the session and accepts the foreign origin; a socket open
without a session is not. Each handshake is closed as soon as it is answered and no message is sent.
A socket the application opens only after some interaction elsewhere is not found, and the result
lists the addresses tried rather than calling the application clean.

**Cross-domain policy files and robots.txt are read, once per application.** `/crossdomain.xml`
and `/clientaccesspolicy.xml` are reported (CWE-942) only when the file is a real policy and it
trusts every domain; a policy that names partners is what the file is for. Up to ten literal paths
robots.txt asks crawlers to skip are fetched and reported only when what they serve is a directory
listing, a database dump, an environment file or a repository; being listed is never a finding.

**A page served under a file name is asked for a backup copy of itself.** `login.php.bak`,
`.old`, `.orig`, `~` and `.zip` beside the page are fetched. A copy is reported (CWE-530) only when
it carries server-side source that the page itself does not show, or the `.zip` is an archive; an
address that cannot exist is asked first as the control, so an application answering every address
with its own page reports nothing. A route with no file name, such as `/login`, has no backup name
to guess and is not asked.

**An HTTPS application is asked whether its plain-HTTP address sends you to HTTPS.** The same
address over `http://` is requested once. A redirect to the HTTPS address, or nothing listening, is
correct; the application's content served over plain HTTP is reported (CWE-319). An application
served over HTTP alone is not asked, and says so.

**Each page's own scripts are asked whether they hand out their source.** What each script
declares (a `sourceMappingURL` comment, a `SourceMap` header, or a map inlined as a data address)
is followed, and a map is reported (CWE-540) only when it carries `sourcesContent`, the original
files. A map holding only names and positions, or one that answers 404, is not.

**A failed sign-in is checked for the password coming back.** One sign-in for the configured
account with a wrong password made for the test. If that password appears anywhere in the answer
(the password box's value, a hidden field, the page text), it is reported (CWE-200).

**A JSON write is asked whether its body can reach the object prototype.** Only where destructive
testing is authorised, because the effect lasts for every user until the process restarts.
`{"__proto__": {"json spaces": 10}}` is sent after a control carrying the same object under an
ordinary key; if later JSON answers come back indented by ten spaces where the control changed
nothing, it is reported (CWE-1321), and the setting is put back to compact.

**A value typed into a form is checked in the application's CSV exports.** Exports are found on
the screens a stored value is read back on (a link ending `.csv`, carrying `format=csv`, or
labelled Export), each read before and after `=7*7+qanxt1` is written through the form's own
request. A cell beginning with the formula is reported (CWE-1236); a cell prefixed with a quote is
the correct neutralisation. No export found is reported as not testable, never as safe.

**HTML comments are read for notes that should not ship.** A comment giving a value for a
password, secret, API key, access token or credential, or naming a private network address
(10.x, 172.16 to 31.x, 192.168.x), is reported (CWE-615), once per value whichever page carries it.
A placeholder such as `{{password}}`, `********` or `your-password` is not a credential, and the
value is never shown.

**An HTTPS page is asked what it loads over plain HTTP.** A script, frame, stylesheet, plugin
or form address on an HTTPS page that uses `http://` is reported (CWE-319) with the address:
whoever is on the network path can replace it. Images and media are not, because browsers handle
them, and an address on the same machine is exempt.

**A query parameter is asked whether it reaches an LDAP filter, an XPath expression or
server-side includes.** A stray `)` and a stray `'` are appended to a plain value; an LDAP or XPath
library's own parse error in the answer is reported (CWE-90, CWE-643), and a plain value producing
the same error makes the parameter not testable. Include directives that set two variables and print
the second are sent with the template markers; only a server that ran them can print the marker they
assemble, so a reflected or escaped probe is never a finding (CWE-97).

**An endpoint that takes a body is asked whether its XML parser expands entities.** Only where
interaction is authorised. A plain XML document goes first; then the same document declaring an
entity inside itself and using it. A reply carrying the value only expansion could write is reported
(CWE-611, likely): DTD processing is on, which is the switch the XXE defence turns off. No external
entity, file or address is ever named, so whether one would be fetched is not tested and the report
says so. An endpoint that refuses XML, or says back nothing it was sent, is not testable.

**A GraphQL endpoint is asked for its schema, once per application.** `/graphql` and
`/api/graphql` are sent a read-only introspection query, by GET first. It is reported (CWE-200)
only when the answer is the schema itself, so an application answering every address with its own
page reports nothing. A server that takes only POST is asked by POST only when interaction is
authorised; otherwise, and wherever a sign-in wall answers before the endpoint can, it is reported
as not testable with the reason, never as clean.

**The same endpoint is asked whether it limits what one request may ask** (CWE-770, OWASP
API4:2023). Three requests, each larger than any screen sends: one query with 500 aliases of
`__typename`, an array of 50 queries in one POST, and a query 30 levels deep along a relation the
schema names (a field with no required argument leading back to its own type, such as
`me { friends { friends ... } }`). Each is reported only when it is answered in full with no
error, after a small control (`{__typename}` alone, or the same relation one level deep) was
answered first. A refusal, an error, a truncated answer or a batch capped partway is a limit, and
nothing is reported. Depth is not asked where introspection is off, and batching is not asked
unless interaction is authorised; the result says which was not asked and why.

**Every page is read for five things a tester notices at a glance.** None of these sends anything
unusual; they read what the page already returns.

- A page that needs a sign-in, sent with no `Cache-Control: no-store` or `private`, so a shared
  cache may keep one account's page (CWE-525).
- A response header naming the exact version of the server or framework (CWE-497). A product name
  alone is not reported.
- A script or stylesheet from another site loaded with no `integrity` hash (CWE-829). Your own CDN
  under the same domain is not counted, and each file is reported once, not once per page.
- A form with a password field that submits it over plain HTTP, including an HTTPS page posting to
  an HTTP address (CWE-319). Addresses on the same machine (`localhost`, `127.x`) are exempt.
- A sign-in form that submits by GET, which puts the password in the address (CWE-598).

**Files that should never be served are looked for, and each must look like what it claims.** The
scan asks for `/.env`, `/.git/HEAD`, `/backup.sql`, `/dump.sql`, `/phpinfo.php`, `/server-status`,
`/actuator/env`, `/.DS_Store`, source maps, debug pages and listings of `/files`, `/uploads/` and
`/backup/`. A 200 is not enough: a `.env` must be `KEY=value` lines, a dump must create a table and
insert into it, a repository head must be a single ref line. An application that answers every
address with the same page (most single-page applications) is reported as not testable here,
never as exposing everything.

**A parameter that names a file is asked whether it reads outside its folder.** Where an
address takes a query parameter called something a file is passed under (`file`, `path`,
`template`, `download`, `doc`, `report` and similar), the security scan sends that parameter
`../` sequences aimed at `/etc/passwd` and `win.ini` and reports CWE-22 only when the file's
contents come back. A page that answers with its own error, or echoes the path it was given, is
not a finding. A parameter named anything else is not probed, so a reader whose parameter is
called `id` or `name` is not covered by this check.

**The accessibility scan also looks for a modal that is not marked as one.** axe checks a dialog
that says it is a dialog; it cannot check a `<div>` drawn over the page on a dimmed backdrop,
because nothing in the markup says what it is. QA NXT treats an element as a modal when it is
fixed to the screen, covers between an eighth and nine tenths of it, holds something to press,
and sits above another fixed element covering nearly the whole screen — the backdrop. A sticky
header or a cookie banner has no backdrop and is never reported. Two findings, both *serious*:
`qanxt-modal-not-announced` when it carries no `role="dialog"` (or is not an open `<dialog>`), and
`qanxt-modal-focus-escapes` when pressing Tab moves focus to the page behind it. Either can be
ignored like any axe rule.

**The testing configuration** chooses what applies: a mode (Quick, Standard, Comprehensive,
Full regression, Custom), individual categories with **Select all** and **Deselect all**,
browsers, viewports, response-time budgets, whether safe reflection probes may be used, and how
much each category weighs in a form's coverage score.

**Running.** *Run all*, *Run failed*, *Run impacted by changes* (forms whose shape changed since
their tests last ran), *Run regression suite* (tests made from confirmed defects) and *Run
selected categories*. Schedules and the CLI run the same tests.

**Coverage** shows, for every form, its fields, tests generated, executed, passed and failed,
category by category, a measured coverage score and the gaps against it. Coverage is the share
of applicable tests that ran, with each open gap counted against it; a category that does not
apply to a form is N/A and does not count. It is never shown as 100% while anything is open.

**Relations tested** lists the general relations QA NXT checks where no exact expected value
exists. Examples: applying a filter never adds a row, a count matches the rows shown, a total is the
sum of its lines, an export holds the table's rows, and a saved record reads back as saved. Each
relation shows how many tests apply it, how many ran and how many failed. A relation with no tests
is still listed, because this application's screens gave it nothing to test.

**Browsers and screen sizes**, on the coverage view (`GET /api/v1/applications/{id}/browser-matrix`),
lays the browsers you configured against the screen sizes you configured. Each cell counts every
active test that ran there, by its latest result in that browser, and reads Passed, Failed or
**Untested**; the summary names each untested combination. A test that sets no screen size runs
at the worker's default, 1440x900. A combination that ran but is not configured is shown and
marked as such, so nothing that ran is hidden.

**Checks by page**, on the coverage view, lays every page against every page-level check, from
each test's latest run. A cell reads Passed, Failed (the failure was classified as the
application's), Needs review (it failed for another reason or not yet classified, or it was
flaky), Skipped (blocked, skipped or cancelled, so it says nothing about the page), Not run, or
N/A (no such check was designed for that page). Where a page has several tests for one check,
one per stated rule, the cell shows the worst of them. Hover a cell for why it reads that way,
and click it to open its test.

Coverage also counts **roles** and **requirements**. A role is an account the application is
tested as: the primary account and each further account you configured. A role with no test
counts against coverage and is named, for example "No test runs as supervisor vance". A
requirement is a business rule you stated, or a requirement a test names as its source, such as
an imported manual test. A stated rule whose screen discovery never reached has no test, and is
named as untested rather than left out.

If you think the reason given for a gap is wrong, press **Dispute this reason** on its row and
say why. The gap becomes a review task on the human checks page, carrying the tool's reason and
yours. The gap and the coverage figure stay as they are until a person records the review: Passed
means the reason stands, Failed means it was wrong. A dispute survives regeneration, and a second
objection to a gap that is still under review is added to that review.

**Defects** groups failures by their underlying problem — twenty tests failing on one server
crash are one defect — as proposals for a person to confirm. A confirmed defect can become a
permanent **regression test**.

When the defect was found by typing one value into a form field, the regression test is joined by
tests of nearby values, so a fix has to hold for more than the one value reported. A neighbour is
only made where it is certainly in the same class as the failing value, so the same expectation
applies to it:

- beyond a declared maximum or minimum, the first value past the limit and one step further;
- a negative number with no limit, the negative nearest zero and one step more negative;
- beyond a declared length, the first length past the limit and one character further.

The limit itself is never used as a neighbour, because the application is right to accept it.
Where no neighbour is certainly in the class, none is made and the audit entry says why.

A defect is **resolved only once it has been shown gone**. Pressing *Resolve* is refused, with the
reason, until the defect's regression test has passed in its latest run. A defect found by a test
that has no regression test yet must get one and run it first. **Report a defect found by hand**
records one a person found, with its steps and expected result (both required), and makes a
retest task on the human checks page carrying those steps. That defect can be resolved once a
person passes the retest. A defect with neither a test nor steps reads *Needs review* and cannot
be resolved. The defect's page shows what its retest currently says.

**Repository** filters every test by category, lifecycle (Draft, Active, Disabled, Deprecated,
Archived), automation, form and last result; changes lifecycle and tags in bulk; duplicates;
shows version history and compares versions; and **imports manual tests** from CSV, Excel,
JSON or structured text. An imported test whose steps are all understood becomes an automated
draft; anything else becomes a human verification task with its steps intact.

### Tell it what it cannot see

Discovery sees a form; it cannot know which of its buttons saves, what a valid value looks
like for a field specific to your market, what the screen says once a save worked, or which
button sends real money. On the **Testing** page, step 2, the box *What QA NXT should know
about this application* takes one fact per line:

```
save with: Save Changes
saved when: Settings saved
value for Aadhaar number: 234123412346
never press: Delete account
```

- `save with:` — the button pressed to submit a form, ahead of QA NXT's own choice.
- `saved when:` — text the screen shows once a save worked; the valid-submission test checks it.
- `value for <field>:` — a valid value, by the field's label as the screen shows it. Used ahead of
  anything QA NXT would make up.
- `format for <field>:` — the field holds a number with a check digit: `card`, `iban`, `container`,
  `awb`, `gtin` (or `ean`, `upc`) or `gb-vat`. The field is filled with a valid sample, and a
  test types the same sample with one digit changed and expects it refused, in any business and
  whatever the field is called. A field whose words suggest such a number (VAT, card, IBAN,
  barcode and the like), with no format stated and none recognised from the project's business,
  is listed as needing review. Postcodes and most tax ids have no check digit, so there is
  nothing to state for them.
- `never press:` — a button no test may press, matched by its whole label ("Delete" does not
  forbid "Delete filter").
- `api:` — an API address no screen calls, as a method and a path: `api: GET /api/customers/{id}/payees`.
  Discovery can only find calls a screen makes, so an endpoint nothing in the interface requests
  is otherwise on no security surface at all. A declared one gets exactly the checks an observed
  call of the same shape gets, including the object-level read when it takes a reference. One
  `{placeholder}` at most, whatever it is called, and only paths on this application. A POST, PUT
  or PATCH may be followed by the JSON object a correct request sends:
  `api: POST /api/transfers {"amount": "10.00", "payeeId": "pay-1"}`. The scan then sends a wrong
  type, an empty value, an oversized value and an unparseable value in each field, with the rest
  of that body around it, and tries extra privileged fields beside it. Without a body, a declared
  write can only be asked who may call it.
- `approval:` — an approval step and the request that raises what it approves, so the scan can
  ask whether one account may do both (maker-checker):
  `approval: POST /api/refunds/{id}/approve after POST /api/refunds {"amount": "10.00"}`.
  The approval's path carries `{id}` where the record's reference goes, and the JSON body after
  the raise path is what each raise sends. The check needs two accounts that may both raise and
  approve: name them with the roles `maker` and `checker`, or it uses the owner and another
  account that is not read-only. Its control is the maker approving a record the checker raised,
  which must be accepted. Without that, a maker who may not approve anything would look like
  segregation of duties. It raises and approves real records, so point it at an environment
  where that is harmless.

A line QA NXT does not understand is refused when you save, with its line number. Generate the
tests again after changing it.

Two things it also remembers on its own. A bug you mark **Rejected** is not proposed again for
the same symptom in the same place; its count keeps going up so you can see it still happens,
and reopening it brings it back. And when a form's own valid-submission test fails, the form's
other tests that depend on a working submission are reported as *could not be checked* rather
than as bugs, with the valid-submission test named as the one to look at first.

### Tell it your business rules

Everything above asks a question the application answers about itself: does this total equal the
lines above it, does this count match these rows, does this field honour the limit it declares.
Those find defects whatever your business is.

One class they cannot reach. An invoice adds a fuel surcharge to the gross amount; your rule is
that it goes on the net. No field is invalid, no error appears, the arithmetic is internally
consistent, and the only way to know it is wrong is to have been told. So tell it.

Write them in a `business-rules.txt` committed beside your application, and load it with
`PATCH /api/v1/applications/{id}` (field `businessRules`) or by letting the CLI pick the file up
from your repository. There is no console screen for this yet; the file is the interface, which
is deliberate — rules belong in version control with the code they describe, so a change to one
is reviewed like any other. Each rule is four lines:

```
rule SURCHARGE_ON_NET
  on      /billing/invoices/{id}
  means   The fuel surcharge is 11.5% of the net freight, never of the VAT-inclusive total.
  expect  fuelSurcharge == invoiceNet * 0.115
  within  0.01
```

`on` is the screen, and `{id}` or `:id` covers every instance of it. `means` is your own
sentence, and it is what a failure report says — not an arithmetic complaint. `expect` compares
two calculations using `+ - * /`, brackets, `==`, `!=`, `<=`, `>=`, `<` and `>`. `within` is the
rounding it tolerates; it defaults to a penny, and `within 0` suits a count.

Six functions cover the way policies are usually worded, and nothing else can be called:

| Function | Means | Example |
| --- | --- | --- |
| `max(a, b, …)` | the largest | `chargeableWeight == max(actualWeight, volumetricWeight)` |
| `min(a, b, …)` | the smallest | `payout == min(loss - excess, policyLimit)` |
| `abs(a)` | the size, ignoring sign | `abs(difference) <= 0.05` |
| `ceil(a)`, `ceil(a, step)` | rounded up, to a whole number or a step | `billedWeight == ceil(chargeableWeight, 0.5)` |
| `floor(a)`, `floor(a, step)` | rounded down | `wholeUnits == floor(quantity)` |
| `round(a)`, `round(a, step)` | to the nearest, halves up | `interest == round(balance * rate / 365, 0.01)` |
| `roundeven(a)`, `roundeven(a, step)` | to the nearest, halves to the even neighbour (banker's rounding) | `vat == roundeven(net * 0.2, 0.01)` |
| `truncate(a)`, `truncate(a, step)` | cut towards zero | `wholePence == truncate(amount, 0.01)` |

A step of zero or below cannot be evaluated, so the rule reports that rather than holding. Whether
a total is rounded once or made of lines rounded each is a policy, and the two differ: three lines
of 0.125 are 0.39 rounded each, half up, and 0.38 rounded once. State the one you follow,
`total == round(a, 0.01) + round(b, 0.01) + round(c, 0.01)`, or for a table of lines, a table rule
that each line is rounded and a `from … sum` that the total is the sum of the rounded lines. Any
other name followed by a bracket is refused with the list of names that are allowed.

**Dates.** A date the screen shows is read as a day number when it can be read only one way:
`2027-01-31`, `31 Jan 2027`, `31 January 2027`, `January 31, 2027`. A date like `01/02/2027` is not
read, because it is a different day in different countries. Adding days is ordinary arithmetic
(`coolingoffends == startdate + 14`). `addmonths(d, n)` and `addyears(d, n)` keep a day the target
month lacks inside that month, so 31 January plus one month is 28 February (29 in a leap year) and
29 February plus one year is 28 February. `endofmonth(d)` is the last day of the date's month. A
broken date rule also says, in dates, what the screen gave and what the rule gave.

**Trying values.** A `try` line puts each value in a field, one after another, and checks the rule
after each. This is how a month end, a leap day and a year end are tried on a screen that would
otherwise only show the date it opened with:

    rule NEXT_PAYMENT_ONE_MONTH_ON
      on      /loan
      expect  nextpayment == addmonths(startdate, 1)
      try     start = 2027-01-31, 2028-01-31, 2028-02-29, 2027-12-31

Every value is tried, and the failure names each value the rule broke on. A field the screen does
not have, or has twice, means the rule is not evaluated. So does a value the field will not take.
A `try` line belongs to a rule about the figures on a screen, not to a submission or table rule.

Field names are matched to what the screen shows: a summary label, a form field's name, or a
`data-field` attribute. Letters and digits only, folded, so `Fuel surcharge`, `fuelSurcharge`
and `fuel_surcharge` are one name. `surcharge` is a **different** name and will not match
`Fuel surcharge` — matching on a fragment is how a rule about the order total silently gets
checked against the line total.

**A rule can apply only sometimes.** Customs duty on a shipment whose incoterm includes freight
is charged on goods plus freight; where it does not, goods alone is right. One screen renders
both:

```
rule DUTY_VALUE_INCLUDES_FREIGHT
  on      /customs/declarations/{id}
  when    Incoterm includes freight is Yes
  expect  valueForDuty == goodsValue + freightCost
```

`when <something the screen shows> is <text>`, or `is not`. Where the condition does not hold,
the rule reports **not applicable** rather than passing or failing.

**Four outcomes, and the last two are why this is worth trusting.**

| | |
| --- | --- |
| The rule holds | The test passes. |
| The rule is broken | The test fails, quoting your sentence, the figures and the amount it is out by. |
| A field is not on the screen | The test is **skipped**, naming the field it could not find and listing the names the screen did offer. Never a pass. |
| A `when` is not met | The test is **not applicable**. |

A rule that passed because its field was missing is a rule you are relying on and nobody is
checking, which is worse than no rule. So it will not do that.

**Two refusals worth knowing about.** Where one screen gives the same name two different
figures, the name is dropped and the rule is skipped saying so — two places disagreeing is not a
value, and guessing between them produces a confident wrong answer. And a rule whose expression
cannot be read is reported with its line number and never silently ignored.

**A rule about what must be refused.** The commonest serious defect there is: the form disables
its own submit button when a value breaks a rule, and the handler behind it has no equivalent
check, so anything that is not a browser is accepted. Nothing on the screen is wrong — the
screen is doing its job — and no amount of reading figures finds it.

```
rule CREDIT_NOTE_CANNOT_EXCEED_ITS_INVOICE
  on      /billing/credit-notes/new
  means   A credit note can never be raised for more than the invoice it credits.
  submit  invoiceId = inv-0002, amountGbp = 50000, reason = Goodwill
  expect  refused
```

`submit` names fields and the values to force on top of whatever the live form carries; the rest
of the form travels as the application would send it. `expect refused` or `expect accepted`
(`rejected` and `allowed` also work). The form used is the one that carries every field you
named, not the first form on the page — a search box above the form that matters would otherwise
have its search submitted instead. Where no form carries them, or more than one does, the test
is skipped saying so.

**Dates relative to the day the test runs.** A value in braces starting `today` is worked out
when the test runs, so an age limit stated today is still right next year. `{today - 18y}` is
eighteen years ago today; `{today - 18y + 1d}` is someone one day short of eighteen. The units are
`d`, `w`, `m` and `y`. A day that does not exist in the month landed on, such as 29 February in a
common year, becomes that month's last day. The value is written `yyyy-mm-dd`, as a date input
sends it; for a text box, put a format after a bar: `{today - 18y | dd/mm/yyyy}`
(also `mm/dd/yyyy`, `dd.mm.yyyy` and `dd-mm-yyyy`). Dates are worked out in UTC.

```
rule UNDER_EIGHTEEN_IS_REFUSED
  on      /register
  means   Nobody under 18 may open an account.
  submit  dateOfBirth = {today - 18y + 1d}
  expect  refused

rule EIGHTEEN_TODAY_IS_ACCEPTED
  on      /register
  submit  dateOfBirth = {today - 18y}
  expect  accepted
```

**Formats each country uses.** Postcodes, phone numbers and names a form must take are stated the
same way, as one `expect accepted` rule per country's format, plus an `expect refused` rule for a
value no country uses. Examples: `postcode = SW1A 1AA`, `postcode = 75008`,
`phone = +49 30 901820`, `surname = O'Brien-Núñez`.

**This one sends a request.** If the application is wrong, the record is created — that is the
defect, and there is no way to find it without asking. Put these rules on a target you are
willing to write to.

**A stated rule beats the project's domain.** When the project names a business domain, the
form designer adds the refusals a tester from that business checks without being told, such as a
negative payment in banking. If an `expect accepted` rule for the same screen submits a value
one of those refusals would refuse (a refund entered as `amount = -25.00`), the stated rule wins.
The domain test is not designed, and the coverage report shows a gap that starts "Conflict:" and
names the rule, the value and the domain's reason, so someone can confirm the rule is meant.

**Pair every refusal rule with an acceptance rule.** A refusal on its own proves nothing. Run
against a user without permission to raise a credit note at all, a refusal rule passes for a
reason that has nothing to do with the amount, and the run reports a rule holding that was never
tested. A second rule submitting a value that *must* go through is what catches that:

```
rule SMALL_CREDIT_NOTE_IS_ACCEPTED
  on      /billing/credit-notes/new
  means   A credit note within the invoice total is accepted.
  submit  invoiceId = inv-0002, amountGbp = 100, reason = Goodwill
  expect  accepted
```

That pairing found exactly this mistake on the first live run of the feature.

**A decision table: one rule, every combination.** Where the outcome depends on several fields
together, a table is shorter than a rule per case, and each row is still its own test:

```
table SHIPPING_LIMITS
  on       /checkout
  means    Parcels over 20 kg go only to the UK.
  columns  country | weight
  row      UK | 25  => accepted
  row      FR | 25  => refused
  row      FR | 5   => accepted
```

Each row becomes a submission rule named `SHIPPING_LIMITS_ROW_1`, `_ROW_2` and so on, submitting
its cells under the column names and expecting the outcome after `=>`, so the report says which
combination broke. Cells are separated by `|`, and a cell may not contain a comma. A row whose
cells do not match the columns, or whose outcome is not `accepted` or `refused`, is counted as an
incomplete rule rather than guessed at. Keep at least one accepted row in a table with refusals,
for the reason given below.

**A refusal can be checked for what it left behind.** An endpoint that debits the account and
then refuses the payment answers exactly like one that refuses first, so the response alone
cannot tell them apart. Add an `unchanged` line naming a figure and the screen that shows it:

```
rule A_REFUSED_PAYMENT_MOVES_NO_MONEY
  on        /payments/transfer
  means     A payment to an unknown payee is refused and leaves the account as it was.
  submit    payeeId = pay-999, amount = 10.00
  expect    refused
  unchanged clearedbalance on /accounts/acc-1001
```

The figure is read in a second tab before the submission and again after it. If the screen does
not show the figure, the test is skipped before anything is sent. Something else in the same
session can move a balance between two readings (another test, interest posting), so a change
counts only if it reproduces: the same submission is sent once more and must move the figure by
the same amount. Otherwise the test is skipped, saying so. You can write several `unchanged`
lines on one rule; on a calculation rule the line is an error, because nothing is sent.

**A retry must not repeat the action.** A client that hears nothing back after a payment (a
timeout, a dropped connection) sends the same request again. An application that does not
recognise the repeat takes the payment twice. A `once` line names a figure the submission may
change once:

    rule PAYMENT_RETRY_TAKES_ONCE
      on      /payments/new
      submit  amount = 25.00
      expect  accepted
      once    balance on /accounts/acc-1001

The submission is sent and its answer set aside, as a lost one would be. Then the identical request
is sent again, hidden fields and all. The submission must change the figure, or there is nothing a
retry could repeat, and the test is skipped saying so. The retry must not change it again by the
same amount. A different change after the retry is not blamed on it; the test is skipped saying so.
A `once` line needs `expect accepted` and cannot go beside `together`.

**A rule can be about a sequence.** A limit on a day's total cannot be asked with one payment:
three payments of £700 against a £2,000 daily limit, the third of which must be refused. `first`
lines are submitted, in order, before the one the rule is about:

```
rule DAILY_LIMIT_IS_A_TOTAL
  on      /payments/transfer
  means   No more than £2,000 leaves an account in a day, however the payments are split.
  first   payeeId = pay-1, amount = 700.00
  first   payeeId = pay-1, amount = 700.00
  submit  payeeId = pay-1, amount = 700.00
  expect  refused
```

Every `first` must be accepted, or the test is skipped saying which one was not: the situation
the rule describes never arose. That requirement is also the rule's control — it shows the
account can pay and that £700 on its own is fine — so a refusal of the last payment is about what
the day added up to. A sequence like this spends the day's limit; on a real application give it
an account of its own, or payment tests that run after it will be refused for the limit.

**A value that may be used only once.** Write `{unique}` in a value and every evaluation of the
rule gets a fresh one, shared by its `first` and `submit` lines, so the repeat is real on every
run and never collides with an earlier run's data. `{UNIQUE}` is the same value in capitals,
for a rule that the repeat must be caught whatever its case:

```
rule EMAIL_REGISTERED_ONCE
  on      /register
  first   email = qa+{unique}@example.test, password = Valid-Pass-1
  submit  email = QA+{UNIQUE}@EXAMPLE.TEST, password = Valid-Pass-1
  expect  refused
```

Pair it with an `expect accepted` rule using a different value, so a form that refuses
everything does not pass. The product does not assume a field is unique on its own: a reference
is as often someone else's number, legitimately shared, as it is a key.

**A rule can be about submissions that arrive at the same instant.** A balance check that reads,
decides and then writes is only wrong when two requests are inside it together, so one payment at
a time never shows it. `together` sends that many copies at once (2 to 10), and the verdict is how
many of them the application may accept:

```
rule PAYMENTS_AT_ONCE_ARE_DECIDED_TOGETHER
  on       /payments/transfer
  means    Payments the account cannot cover together are never all taken.
  submit   payeeId = pay-1, amount = 1000.00
  together 4
  expect   accepted at most 2
```

More accepted than the rule allows fails, naming every copy's answer. None accepted is skipped
rather than passed: the account never paid at all, so the rule about how many it may pay says
nothing. A `together` rule cannot also carry `first` or `unchanged` lines, because the result
could then not be put down to the copies arriving together. It sends real submissions, so give it
an account whose balance does not matter.

**A rule can be about the rows of a table, and across them.** A rate card, a tax table or a fee
schedule states things no single figure carries: each band starts where the one before ends, or
a weight exactly on a boundary is charged at the upper band's rate. `each row of <table>` names
the table by its test id, caption or id, and the rule is asked once per row. In the expectation,
`row.<column>` is that row's cell, and `next.<column>` and `previous.<column>` are the rows either
side, by column heading. `open` takes the browser to another screen for each row, filling
`{row.<column>}` from the row and `{id}` from the address the table was read on, and bare names
are then figures on that screen:

```
rule BOUNDARY_WEIGHT_TAKES_THE_UPPER_BAND
  on      /carriers/{id}/rates
  means   A weight exactly on a band boundary belongs to the upper band.
  each    row of rate-bands
  open    /carriers/{id}/quote?weight={row.To (kg)}
  expect  ratePerKg == next.ratePerKg
  within  0.001

rule BANDS_ARE_CONTIGUOUS
  on      /carriers/{id}/rates
  each    row of rate-bands
  expect  row.fromKg == previous.toKg
  within  0
```

A row with no next row is not asked a question about one. One broken row fails the test, naming
the row and the arithmetic. One row that could not be asked (an empty cell, an address that
answered an error, a figure the opened screen does not show) keeps the rule from passing, because
a rule that held on three rows of four was not seen to hold. `open` is only ever an address on the
same application, and a table rule never submits anything.

**A figure can be checked against the records behind it on another screen.** A dashboard says
"Open orders 12" and the order list filtered to open shows eleven. Each figure is fine on its own
screen; only reading both shows the widget is wrong. A `from` line reads a count or a sum off a
table on another address of the same application and gives it a name the `expect` line can use:

```
rule OPEN_ORDERS_WIDGET_IS_THE_LIST
  on      /dashboard
  means   The open-orders tile counts the orders listed as open.
  from    listed = count of orders on /orders?status=Open
  expect  openOrders == listed
  within  0

rule UNPAID_TILE_IS_THE_INVOICES
  on      /dashboard
  from    owed = sum Amount of invoices on /invoices?status=unpaid
  expect  unpaidTotal == owed
```

The table is named the way `each row of` names one: test id, caption or id. `sum <column>` adds
that column by its heading. The other screen is opened in a tab of its own, so the screen the rule
is about stays as it was read, and `{id}` in the address is taken from that screen's address. A
listing that pages counts only the page it shows, so point `from` at an address that shows every
row, or at a filter narrow enough to fit on one page. A screen that answers an error, a table that
is not there, a missing column or an empty cell in a summed column makes the rule **not
evaluated**, saying which. It is never read as zero. A `from` name the `expect` line does not use
is reported, and `from` cannot go on a submission or table rule.

Two more shapes compare one module, or one system, with another:

```
rule INVOICE_IS_THE_ORDER
  on      /invoices/{id}
  from    ordered = figure Order total on /orders/{id}
  expect  invoiceTotal == ordered

rule STOCK_AGREES_WITH_THE_WAREHOUSE
  on      /stock
  from    held = json onHand.units of https://warehouse.example.com/api/stock
  expect  unitsOnHand == held
  within  0
```

`figure <name> on <address>` reads one value another screen of this application shows by that
name, read the same way the rule's own screen is. A name that screen shows with two different
figures is refused, not guessed. `json <path> of <address>` reads a value from a JSON answer: the
path is names and indexes joined by dots (`totals.net`, `items.0.price`, `items.length`), and a
figure written as text (`"£1,200.50"`) is read as one. The address is on this application, or
another system's http or https address. **Another system is read only if the operator names its
origin in `QANXT_RULE_SOURCE_ORIGINS` on the worker** (comma-separated), because whoever edits a
project's rules would otherwise have the worker send requests anywhere. Until then the rule is not
evaluated, and the reason names the setting. This application's session goes only to this
application, and a redirect is not followed, so an address on this application cannot hand the
request on to a system nobody allowed. An error answer, an answer that is not JSON, or no figure at
the path makes the rule not evaluated. None of them is ever read as zero.

**It is only as good as your rules.** Write what the business has actually stated, not what you
assume it would say. A rule nobody agreed to still fails loudly, with arithmetic attached, and
reads exactly like a defect.

Nothing here runs a model, and nothing here evaluates your text as code.

#### Acceptance criteria written as Given / When / Then

Scenarios can go in the same box as rules, and each becomes a rule:

```
Scenario: Credit over the invoice is refused
  Given I am on /invoices/credit
  When I enter amount as 5000
  And I enter invoice as INV-1
  Then it is refused
```

- **Given** reads `I am on /address`, or `<what the screen shows> is <text>`, which becomes a `when` line.
- **When** reads `I enter <field> as <value>`, `I submit <field> = <value>`, or `I submit`.
- **Then** reads `it is refused`, `it is accepted`, `<figure> is unchanged on /address`, or a comparison such as `total = net + vat`, `discount is at most 0.2 * subtotal` or `balance is at least 0`.

A Scenario Outline makes one rule per Examples row, with the values put in.

The tool does not guess at a step it cannot read. Each such step is listed on the application with the reason: in the audit line when the rules are saved, and in `uncheckableCriteria` in its detail. A scenario that has no outcome the tool can check stays an incomplete rule, so the rules count shows it. "Then the page looks right" is a criterion for a person to judge or rewrite.

### Tell it who sees what, a search that must work, and the flow that matters most

Some things only the owner knows: which page each account opens on, which screens a role may
not open, a record a search must find, and which flow is the one that must never break. Write
them in the same business-rules file, one per line, outside any `rule` block:

```
landing  primary            /accounts
landing  supervisor vance   /admin
access   teller duarte      /admin                   refused
access   supervisor vance   /admin                   allowed
access   teller duarte      /  "Supervisor tools"    withheld
access   supervisor vance   /  "Supervisor tools"    offered
access   teller duarte      GET /api/admin/accounts  refused
access   supervisor vance   GET /api/admin/accounts  allowed
search   /transactions  "fennwick"  finds  "Refund — Fennwick Groceries"
critical "Pay a payee"
```

The next test generation turns each line into a test, run as the account it names. `primary` is
the account the application signs in with. Any other name has to be one of the application's
configured accounts, by label or username. A name that is not configured is reported, not
guessed at.

- **`landing`** reads the page the account is on right after signing in.
- **`access … allowed | refused`** opens the screen as that account. A screen counts as refused
  when it answers 401, 403 or 404, when it sends the account to a sign-in page, or when the page
  says so ("access denied", "not authorised", "you do not have permission"). A page that only
  mentions permissions, such as a settings page titled "Permissions", is not a refusal. A server
  error decides nothing either way, because a crash is not a permission.
- **`access … GET /api/path allowed | refused`** calls an endpoint with that account's own
  session, without following a redirect. 401, 403, 404 or a redirect to a sign-in page counts as
  refused, and a 2xx counts as allowed. Anything else decides nothing. Only GET and HEAD can be
  stated, because a stated write would really be sent. The security scan asks who may write.
- **`access … "Control" offered | withheld`** asks whether the screen shows that button or link
  and lets it be used. Hidden or disabled counts as withheld. This is about what the screen
  draws. The security scan asks whether the server enforces it.
- **`search`** types the term into the screen's search box and looks for the text. It then
  searches for something that cannot exist. If the text is still there, the result is
  inconclusive: the search ignored what was typed, and a page that lists everything proves
  nothing. Then it searches the way people type: the term with spaces around it, in the
  other case, and its first part (at least three characters). Each is run after a search that
  shows nothing, so a result left on the screen cannot pass it, and each must find the text. Add
  `exact` at the end of the line when only the whole term, as typed, is meant to match; stray
  spaces are still tried.
- **`critical`** names a test you recorded. It is tagged `critical` and `smoke` with Critical
  priority, so every smoke run and every regression selection includes it. If no test has that
  name, or more than one does, generation says so. A critical flow must also state its expected final result: a check
  after its last action, such as the confirmation, the status or a figure. If the recording
  checks nothing, or checks nothing after its last action, the coverage plan lists it as needing
  review and names that last step.
- **`alternative "Pay with a declined card" for "Pay a payee"`** names a recorded alternative or
  failure path of a critical flow. It is tagged `critical` and `alternative-path` with at least
  High priority, so it runs beside the flow, and it must state its final result in the same way.
  A critical flow with no alternative named is listed as needing review, because only the way it
  succeeds is tested. An alternative of a flow no `critical` line names is reported.

**A refusal is only tested when it is paired.** `refused` needs some other account stated as
`allowed` on the same screen, and `withheld` needs some other account `offered` the same control.
On its own, a refusal also passes on a screen that does not exist, so it would prove nothing.
Generation reports an unpaired refusal and tells you the line to add. Once you state anything
about a screen, a control or an endpoint, every configured account you said nothing about for
it is reported as a cell that needs review, with the line to add.

For API tests, an application that signs in with tokens also gets a test per protected endpoint
that sends a token the run makes up, which must be refused. Expired tokens and tokens with the
wrong scope can only be issued by the application. Store one as an environment secret and name
it when generating API tests (`expiredTokenSecret`, `wrongScopeTokenSecret`) to have it sent to
every protected endpoint as well.

Two more lines cover behaviour only the owner can call right or wrong:

```
concurrent /customers/c-1/edit  "Name"  refused        # or last-wins
swipe left on /gallery  "Photo 1"  shows  "Photo 2"
pinch out on /map  "Map"                               # or pinch in
```

- **`concurrent`** opens the edit screen in two tabs, saves the field from the first, then saves
  it from the second, which was opened before that save. Then it reloads the record and reads what
  stuck. With `refused`, it fails if the second value replaced the first, and also if the second
  save was dropped without telling the person who made it. A conflict counts as said when the
  answer is 409, 412 or 428, or the page says the record changed since it was opened. With
  `last-wins`, it fails if the first value is still there. If neither value was stored, the field
  is not known to save at all, and the result is inconclusive. It saves the record twice, so name
  a record that is safe to change.
- **`swipe`** and **`pinch`** send real touch input through Chromium, then read the screen. A swipe
  passes when the named text comes into view, inside whatever clips it. It is inconclusive when
  that text was already in view, because then seeing it proves nothing. A pinch passes when the
  target's own size or scale changes the right way. If only the whole page zoomed, the result is
  inconclusive: a desktop browser does that over any page, so it is not the application's doing.
  Gestures need Chromium.

**A workflow: the states a record moves through, and the moves allowed between them.** A
skipped approval, a reversed step or a payment from a frozen account breaks no field and raises
no error on the screen that allows it. State the table and every move is tried:

```
workflow FROZEN_ACCOUNT_SENDS_NOTHING
  means   A frozen account sends no money; freezing and unfreezing are the supervisor's moves.
  as      supervisor vance
  record  /accounts/acc-1001
  status  Status
  move    open -> frozen  on /admin  submit accountId = acc-1001  press Freeze
  move    frozen -> open  on /admin  submit accountId = acc-1001  press Freeze
  refuse  frozen  on /payments/transfer?step=3&amount=1.00  submit payeeId = pay-1, amount = 1.00
```

`record` is one record, safe to change, and `status` is what its screen calls the state. Each
`move` is a submission on a screen: the form that carries every field named (add `press <the
button's words>` where two forms do), with the values forced on top. `refuse` is a submission a
state must refuse. `as` runs the test as a configured account; without it, as the primary one.
For approvals, add `then <field> is <text>` to a move to check what else it changes, such as the
assignee after a delegation:

```
  move    pending -> pending   on /requests/r-7  submit action = delegate, assignee = kim  press Delegate  then Assignee is kim
```

**A journey that crosses roles.** Add `by <account>` to a move or a refusal to have that
account make it. One walk then takes a request from the person who raises it, to the person who
approves it, to the person who fulfils it, and checks that nobody takes another role's step:

```
workflow REQUEST_TO_FULFILMENT
  record  /requests/r-7
  status  Status
  move    draft -> pending       by requester ana  on /requests/r-7  submit action = submit
  move    pending -> approved    by manager kim    on /requests/r-7  submit action = approve
  move    approved -> fulfilled  by clerk raj      on /requests/r-7  submit action = fulfil
  move    fulfilled -> draft     by manager kim    on /requests/r-7  submit action = reset
  refuse  pending                by requester ana  on /requests/r-7  submit action = approve
```

Each account named has to be one of the application's configured accounts, or `primary`. Each
gets a browser of its own, signed in once through the sign-in form, so one account's session never
travels with another's requests. The record is always read as the test's own account, so its state
is read the same way every time. The same submission by a different account counts as a different
move, so a clerk approving is still tried when only the manager's approval is allowed. The worker
is sent the passwords of the accounts the moves name and no others. An account that is not
configured is listed as a gap when tests are generated. An account whose sign-in fails at run time
makes the result **not evaluated**, never a refused move. It needs a form sign-in: a token or saved
browser state belongs to the primary account. When accounts are configured and every workflow is
walked as one account, generation lists a journey across roles as **needs review**.

The test reads the state, then in every state it reaches:

- sends each `refuse` stated for it, which must be refused and leave the state as it was;
- sends each move the table does **not** allow from it (a skip, a reverse, a repeat), which must
  leave the state as it was. A move whose submission is exactly an allowed one's, such as a
  freeze button that also unfreezes, is not tried, because the application cannot tell the two
  apart;
- takes the next allowed move it has not taken, which must be accepted and must land on the state
  the table names. Where nothing new leaves the current state, it goes back along allowed moves to
  one that does.

It ends by taking allowed moves back to the state the record started in, and says so if it
could not. A move it never reached keeps the test from passing. If you state no workflow,
generation lists it as **needs review**.

One more line is read by the security scan rather than turned into a test:

```
session idle 15m            # nothing sent for 15 minutes ends the session
session absolute 8h         # no session lasts longer than 8 hours, however active
```

- **`session`** states how long a session may last. The scan signs in, checks that a page behind
  the sign-in is served (and refused to a visitor), then waits out the limit plus a minute and asks
  for the page again. For `absolute` it keeps the session active while it waits, so idleness is not
  what ends it. A page still served afterwards is reported as a session that outlives the policy.
  A scan waits at most thirty minutes for each, so a longer limit, such as `absolute 8h`, is named
  in the result as not asked. Without a `session` line, the scan says how long a session should
  last is not known, and does not guess.

- **`socket`** names a message on a live connection that only one role may send, for example
  `socket /live/t-1 sends {"type":"approve","shift":"sh-1"} only admin`. The scan sends it first as
  an account with that role. It must be answered and not refused, which proves the address and
  message are right. Then it sends the message as an account without the role. An answer that is
  not a refusal is reported. A refusal is a closed connection, no answer, or a reply saying error,
  forbidden, denied or the like. Pair a refused message with an accepted one in the same way as
  refusal rules: if the first account is refused too, the check says so and claims nothing.

If you state none of these, generation lists each kind as **needs review**: which accounts have
no stated landing page, that no access is stated, that no search is stated, that no flow is
named critical, and that no two-tab policy is stated. Leaving them out is allowed, and the
coverage report says so.

---

## 6. Running tests

**Test runs → New run.** Choose the tests, the browser, and how many retries to allow.

**What a retry is for.** A test is tried again, up to that limit, only when its failure is blamed
on something a second attempt can tell apart from a real fault: a timeout, the network, the test
environment or a third-party service. A failure blamed on the application is never retried, since
a defect that shows itself one time in two is still a defect, and neither is a test problem or a
changed locator, which fail the same way every time. Every attempt is kept with its own result. A
test that fails and then passes on its retry is labelled **flaky**, counts as a pass and is listed
separately; the run's verdict, its totals and the quality gate read each test's latest attempt.
Each execution also records the browser version it ran in, and the run report prints it.

**Repeat this run.** On a finished run's page, *Repeat this run* starts the same tests again with
the same browser, environment, retry limit, stop rule and build reference
(`POST /api/v1/testruns/{id}/repeat`), and opens the new run. Two runs of the same build that do
not agree point at a flaky test or an unstable environment, not at a change:
`GET /api/v1/release/compare?run={new}&previous={old}` lists every test that moved, matched by
test case, and says whether anything moved at all.

**Accept an intended change.** When a text or field-value check fails because the application
changed on purpose (a heading reworded, a total now including tax), press **Accept as new
behaviour** under the failed step on the execution page and say why. The value the check read
becomes what the test expects. The test is versioned first, so the old expectation stays in its
history and can be compared. The new version is recorded against you with your reason, and the
test is treated as edited by a person, so regeneration leaves it alone. An empty reading cannot be
accepted, because a screen that lost its content reads empty too. A test that has changed since
that run must be run again and accepted from the new run
(`POST /api/v1/test-actions/{id}/accept-behaviour`).

**Slower than the earlier builds.** `GET /api/v1/release/timing?run={id}` compares each passing
test's time in a run with the median of the same test's time over its last five passing runs
before it, and names the builds that median came from. A test counts as slower only when it is
half again as slow *and* at least half a second slower, so a 40ms check taking 70ms is not
reported. Failures are not samples on either side: a failing test stops early or waits out a
timeout. A test with fewer than three earlier passes is listed as not judged rather than as
steady. This complements the fixed budgets a test asserts. A page that took 400ms in every
earlier build and takes 1.4s now is under any budget a person would write, and it is still the
regression this build introduced.

**Stop if a critical smoke test fails.** A tick box beside *Watch in a browser window* (and
`stopOnSmokeFailure: true` when starting a run through the API). When a smoke test of critical
priority fails for good, the tests that have not started are recorded as **blocked**, each naming
the smoke test that stopped the run, rather than run against an application that is not up.
Tests already running finish and report. A smoke test is one in the Smoke category or tagged
`smoke`. A smoke failure that is being retried stops nothing until its retry fails too. Off by
default, because a run that stops early finds only what it reached.

**Repeat failures once to find flaky tests.** A second tick box (`repeatFailuresToJudgeFlakiness:
true` through the API). Every failure is run once more, including those blamed on the application,
which the ordinary retry never repeats. A test that passes the second time is reported as
**flaky** and still counts as **failed**, in the run's totals and in the quality gate, because a
defect that shows itself one time in two is still a defect. A test that fails both times is simply
failed. Off by default: it costs a second attempt per failure. Separately, a test that has
oscillated across its recent runs (at least five runs and three changes of verdict) has its passes
labelled flaky. That rule never relabels a failure.

![The test runs list, with each run's verdict and counts](images/manual/10-test-runs.png)

Open a run to see its totals, the quality-gate verdict, and every test in it:

![A failed run showing totals, the quality gate verdict and the failing test with its message](images/manual/11-run-detail.png)

A run executes each test in a real browser on a worker. While it runs, the page updates
itself — you do not need to reload to find out it finished.

### Requirements and their owners

**Coverage → Requirements** holds the requirements the business stated, each with the person who
owns it. Paste a CSV with a header row naming a key column (`key`, `id` or `requirement`), an
owner column (`owner` or `business owner`) and optionally a title. Importing the list again
updates rows by key and does not duplicate them. A row with no key or no owner is not imported,
and the result says which line and why. A requirement with nobody to ask is what the list is
there to prevent.

A test names a requirement by its key in its requirement field. Several keys can be separated by
commas. Keys are matched exactly, ignoring case, and never by similarity. The card shows each
requirement as **Passing** (every test naming it last passed), **Failing**, **Not run**, or
**No test**, with its owner to ask. It also lists every test that names a key not on the list,
which means either a mistyped key or a missing requirement. Tests that name no requirement are
counted, not listed.

### What a run created

A finished run lists **Records this run created**: every write a test sent that the application
accepted, with the test that sent it and, where the application said, where the record lives
(a `Location` header, or an `id` in a JSON answer posted to a collection). A form that
redirected after saving shows where the browser was sent, which is not offered for deletion,
because a redirect can lead to a list as easily as to the record. **Make a clean-up test**
creates an API test with one `DELETE` per record whose address the application gave, counting
a 404 or 410 as already gone. It is created and not run: read it, then run it to delete them. An
application that offers no `DELETE` answers 405 and the test reports it.

### Watching a run

On **Testing → Run the tests**, tick **Watch in a browser window** to see each test drive the
browser. The window opens on the *worker's* screen, so this works when the worker runs on a
machine with a desktop — your own laptop or a tester's PC (`cd apps/browser-worker && npm run
dev`). A worker in Docker or on a server has no screen: the run goes ahead headless, exactly
as if the box were not ticked, and the worker logs that it had no screen.

The worker runs `WORKER_CONCURRENCY` tests at once (2 by default), so you will see that many
windows; set it to `1` to follow one test at a time. `WORKER_HEADLESS=false` shows every job,
watched or not. To review a run afterwards without a screen, open its Playwright trace from
**Evidence**.

Under the run's name, the page says which console errors and warnings are **new since the
previous run of the same tests** (`GET /api/v1/testruns/{id}/console-changes`, which also lists
the ones that went away). Only tests both runs ran are compared, so a test added since cannot
make its messages look new. Numbers, ids and query strings are taken out before comparing, so
the same error about another record counts as the same error. The application's server log is
not read.

Note the **Healed** count beside **Passed**: a run that needed a repair is counted apart
from one that did not. Note too that the quality gate reports *passed* here while the run
failed — because no gates are configured, and the page says exactly that rather than
implying the run met a standard nobody set. Gates are covered in
[§14](#14-settings-people-providers-and-quality-gates).

Each run reports one of:

| Verdict | What it means |
| --- | --- |
| **Passed** | Every step ran and every assertion held. |
| **Healed** | It passed, but a locator had to be repaired to get there. Deliberately *not* reported as a clean pass. |
| **Failed** | A step or assertion did not hold. |
| **Blocked** | The test never ran — bad credentials, or a target outside the allowed domains. Not an application defect, and counted separately. |

---

### Checklists: guided checks a person makes

Some questions only a person can answer, and the product does not pretend otherwise. **Human
verification → Checklists** turns a template into a set of person checks. Each check has steps
and an expected result, and is recorded like any other check: a failure must say what was wrong.

- **First-time user tasks.** One main task per line. Each becomes "give someone new only this
  goal, watch without helping, and record whether they finished unaided".
- **Documents that leave the business.** One document type per line, such as an invoice, an
  arrears letter or a statement. Each makes six checks: the figures, the recipient's details,
  formats, approved wording and legal text, no leftovers (test data or placeholders), and the
  required sign-off.
- **Business scenarios.** One per line: `name: step; step; step | data`, in the business's own
  words. Each becomes one check with the steps numbered and the data stated.

The checklist shows the **share that passed**: passed checks over those that passed or failed.
Blocked and not-applicable checks are not verdicts, and nothing is shown until something has been
decided. No pass mark is set for you. What counts as good enough is the business's call.

## 7. Reading a result

Open a run, then an execution inside it. This is the screen you will spend the most time on.

![A failed execution showing the diagnosis, the evidence, and each step the browser took](images/manual/12-execution-evidence.png)

It has four parts:

1. **Execution** — duration, how many steps passed, which browser and version, which worker,
   and a correlation id that ties this run to the server logs.
2. **Diagnosis** — what kind of problem this is, how confident QA NXT is, and what it suggests
   you do. Covered in [§8](#8-when-a-test-fails).
3. **The tabs** — **Steps**, **Evidence**, **Console**, **Network**.
4. **What the browser did** — every step with its action, target, duration and outcome.

Under **Evidence** you will find what was captured while the test ran: screenshots (including
one at the moment of failure), a video, a Playwright trace you can replay step by step, a DOM
snapshot, the accessibility tree, and the console and network logs.

Note the password in the step list reads `***REDACTED***`. It is redacted at capture, not
hidden at display — the real value never reaches storage.

### Signing off a release

QA NXT never signs off a release. A person does, with
`POST /api/v1/release-sign-offs` and a body of `projectId`, `build`, `approved` and
`comments`. You can also send `testRunId`. Without it, the sign-off rests on the latest finished
run for that build, or failing that the latest finished run. The record keeps your name, the
date, the build, the decision and a summary of the run.

- A call with no signed-in person behind it is refused, so no schedule or pipeline step can sign off.
- Approving a build whose run failed, did not finish, or was for a different build needs your
  reason in `comments`. So does every rejection.
- `GET /api/v1/release-sign-offs?projectId=…` lists the decisions, newest first. Each one is also
  in the audit trail as `ReleaseSignedOff`.

---

## 8. When a test fails

A red test is a question: *is the application broken, or is the test?* The **Failures** page
exists to answer it quickly.

A slow application is not read early. After the tool presses, types or hovers, it waits at least
as long as it always did, then for as long as the page is still working: a request that action
started is still pending, or the page is still changing. It stops at a ceiling a few seconds
later. A dialog that opens only once its content has been fetched is therefore checked, rather
than reported as never having opened.

![The failures page: failure rate, new failures, a breakdown by category and the most frequent failures](images/manual/13-failures.png)

- **New failures** are the ones that correlate with the most recent change. Start here.
- **By category** is the useful cut: it tells you *who should look at this*.

| Category | Usually means |
| --- | --- |
| **Application defect** | The application did something wrong. A developer's problem. |
| **Locator change** | The element moved or was renamed. Often self-healable — see [§9](#9-when-the-application-changes-self-healing). |
| **Test defect** | The test is ambiguous or wrong. Yours to fix. |
| **Environment defect** | It never ran — credentials, or the environment was unreachable. Says nothing about the application. |
| **Network issue** / **Timing issue** | A request failed at the network layer, or something was slower than the test allowed. |

Every analysis names what produced it. With no model provider configured it reads
*"Classified by QA NXT's built-in rules"* with a confidence — it never implies a model looked
at something a rule decided.

**An analysis never changes a verdict.** It explains a failure; it cannot turn one into a
pass.

### Hand the bugs to developers

When a run has finished, its page offers two downloads:

- **Bug report** — one HTML file. Open it in any browser, attach it to a ticket or an email,
  or print it to PDF. The screenshots are inside it; nothing is loaded from elsewhere.
- **Evidence pack (.zip)** — the same report as HTML, Markdown (to paste into an issue tracker)
  and JSON, with every bug's screenshots, Playwright trace, video and page snapshots. A trace
  replays the test step by step: `npx playwright show-trace evidence/BUG-01/trace.zip`.

Failing tests are grouped into bugs the same way defects are — by symptom and place — so ten
tests failing on one server crash are one bug with ten affected tests. Each bug says:

| | |
| --- | --- |
| **Where** | Application, page, form, field, endpoint, browser and version, viewport |
| **Steps to reproduce** | The actions that ran, with the exact values typed, and the step that failed |
| **Test data** | Every value the test used |
| **Expected and actual** | What should have happened, and what the check observed |
| **Where to look** | A starting point read from the symptom — "the server does not enforce the minimum", "the error is not tied to the field" — marked as a starting point, not a diagnosis |
| **Screenshots** | The page at the failure, for the test shown and for the other affected tests |
| **API exchange** | The requests and responses around the failure, and a `curl` command that replays the request |
| **Console and accessibility** | Browser errors, and any accessibility rules broken, with links to the rule |
| **Affected tests** | Every test in the run that fails this way |
| **Verify the fix** | Which tests to re-run, and the regression test guarding it once confirmed |

Failures that are not the application's fault — a changed locator, an environment outage —
are listed separately with who should act, so a developer is never sent to fix a test.
Passwords, tokens, card numbers and other secrets are masked in every request, response and
log in the report.

The same downloads are available from the API: `GET /api/v1/testruns/{id}/bug-report?format=html|zip|json`.

#### How a defect's severity is decided

Severity comes from rules you can read and change, under *Advanced* in the testing
configuration. `GET /api/v1/applications/{id}/severity-rules` lists them in the order they are
tried, each as a sentence. The application's own rules (`severityRules` in the testing profile: a
category, a priority, or both, and a severity) come first, then the built-in ones:

- a security test files critical;
- a critical-priority test files critical;
- a high or medium priority test files major;
- anything else files minor.

The first rule that matches decides. A rule naming a category, priority or severity that does not
exist is refused when the configuration is saved. Each defect's description names the rule that
rated it, and whether it was yours or built in. Two adjustments rate the failure rather than the
test, so they stay outside the table: a server error is always at least major, and an accessibility
finding takes the scanner's own impact.

#### Send a defect to Jira or Azure DevOps

Add a tracker under the project's integrations (`POST /api/v1/integrations`):

| Tracker | Settings | Credentials (encrypted, never returned) |
| --- | --- | --- |
| Jira Cloud or Data Center (`kind: "jira"`) | `baseUrl`, `projectKey`, optional `issueType` (default `Bug`) | `email` and `apiToken`, or `token` (Data Center access token) |
| Azure DevOps (`kind: "azureDevOps"`) | `organizationUrl` (`https://dev.azure.com/your-org`), `project`, optional `workItemType` (default `Bug`) and `areaPath` | `pat`, with Work Items read and write |

A confirmed defect then shows *Send to* a button per tracker on the Defects page
(`POST /api/v1/defects/{id}/export` with `{ "integrationId": ... }`). The issue carries the
title, description, steps to reproduce, expected and actual, severity and confidence. Jira gets
labels `qanxt` and `qanxt-severity-...`. An Azure DevOps Bug gets the text as Repro Steps and a
Severity from 1 to 4. The key the tracker returns is kept on the defect and shown as a link.
Nothing is sent automatically. A proposed defect is refused until a person confirms it, a
rejected or duplicate one is never sent, and a defect already sent answers with its key instead
of making a second issue. When the tracker refuses, its own reason is shown, and the defect stays
unsent. Tracker addresses go through the same outbound address policy as webhooks.

A defect already in the tracker shows *Update in* beside its link
(`{ "integrationId": ..., "update": true }`). It adds a comment to that issue with the defect's
current state, how many times it has been seen and when, and the latest *Reopened:* line when the
failure came back after being resolved. A second issue is never filed. Azure DevOps gets the comment
as escaped HTML. This is also only done when a person presses the button.

---

## 9. When the application changes: self-healing

When a locator stops matching, QA NXT looks for the element the step *meant* to reach — by
role, accessible name, text, test id, position in the page, and neighbours — and scores how
confident it is.

![A healing proposal: the old locator struck through, the replacement, an 88% confidence score and the signals behind it](images/manual/14-healing.png)

The proposal shows you everything it used to decide: the old locator, the candidate, the
confidence, and **which signals agreed and by how much**. Approve or reject it.

### The policy is yours to choose

Set it per project:

| Policy | Behaviour |
| --- | --- |
| **Never** | Never repairs. A broken locator simply fails. |
| **Suggest** *(default)* | Proposes a repair and fails the run. Nothing changes until you approve. |
| **Auto** | Applies a repair above your confidence threshold, continues the run, and reports it as **healed** — never as a clean pass. |

### What it will not do

This is the part worth trusting, and it is measured rather than asserted. When the control a
step needs **no longer exists**, or when two candidates are equally plausible, or when
something with the same label now does something different, QA NXT **fails the test**. It does
not click the nearest thing that looks close enough.

The platform's own verification measures this as a **false-healing rate**, and publishes it
as a number rather than folding it into a success rate — see
[§13](#13-the-verification-center).

**Visual baselines are approved the same way.** A visual check stores its first capture as the
baseline, because there was nothing to compare it with. That records what the page happened to
look like, not what anyone agreed to, so a later run that matches it reports **matches an
unapproved baseline** rather than a plain match. Open **Visual baselines** in the menu: the ones
waiting for approval come first, each with its image, and anyone who may edit tests can press
**Approve this appearance**. From then on a match means the page looks as agreed. A difference
is reported either way. When a run stores a new image for a baseline, the earlier approval is
cleared, because the approver never saw the new picture. Approvals are recorded in the audit
trail with who and when.

---

## 10. Security testing

QA NXT can test an application's security as well as its behaviour. **Security** in the left-hand
nav, then pick an application at the top of the page — everything below is about that one
application.

The rules here are different from the rest of the product, because a security test sends things
at an application on purpose. Three of them are worth knowing before you start:

- **Nothing is testable until somebody authorizes it, in writing, per application.** There is
  no global switch and no "scan everything" button. That is the design, not a setup step
  somebody forgot.
- **Every default refuses.** An empty list of hosts permits nothing rather than everything; a
  rate limit of zero refuses rather than runs unthrottled.
- **A scan that did not run is never reported as a clean one.** "Queued", "abandoned" and "no
  findings" are three different states and the product keeps them apart everywhere.

**Comparing environments.** `node packages/security-engine/cli/compare-environments.mjs
staging=https://staging.example.com production=https://www.example.com` sends one GET to each
address and lists every setting that differs, with both values: security and cache headers, what
the server announces about itself, each cookie's Secure, HttpOnly, SameSite and Domain settings
(never its value), and the versions the page states. It does not say which side is right, because
a debug header on staging may be deliberate. An environment that does not answer is reported as
not compared, never as matching.

**Test data in production.** On a scan of an environment marked as production, every page is
also searched for the values only QA NXT's own tests type: `QANXT-` followed by an
eight-character hash, and "QA NXT test". One there means a record from testing reached real
users. It is reported as *Test data is showing on the live site*. On a test environment these
values are expected and are not looked for.

**The tool is held to the same standard.** `make verify-self` (and the `QA NXT self-check`
workflow on every release tag) checks the control plane's and the console's dependencies against
the NuGet and npm advisory feeds, reads the package for keys and customer data, and points the
tool's own passive checks at a running API and at the console served by nginx exactly as it
ships. It fails on any High or Critical in something that ships, on an address that does not
answer, and on a console it could not serve the shipped way. It writes
`verification/self-scan-report.md`. It sends GET requests only. The checks that write or need an
account are never pointed at an installation.

Before a release, `make verify-mutations` breaks the tool's own checks on purpose, six changes
per file, and runs the tests that reach each one. It fails when fewer than 75% of the broken
checks are noticed, and it writes every survivor to `verification/mutation-report.md` so a person
can decide whether a test is missing or the change was unobservable. The original file is put
back after every change, and a run killed partway is undone by the next one.

Depth on any of this is in **[docs/security/](security/)**; this section is how to use it.

### Authorize the application first

The first card is **Authorization**, and until it says something nothing else on the page can
happen. It shows the application's **security scope**: the record of who authorized testing and
exactly what they authorized.

![The Security page: an authorization naming who approved the scan and for what, the scan control, and the open-finding counts](images/manual/19-security.png)

| The scope holds | |
| --- | --- |
| **Authorization** | A written note. **Required** — an empty note refuses every request. |
| **Hosts** | Where requests may go, with a separate list for API hosts when they differ. An empty list permits nothing; it does not mean "no restriction". |
| **Paths** | An optional allowlist, and a blocklist that wins over everything else. |
| **Environment** | The one environment authorized. A scan naming another is refused. |
| **Active testing** | Whether anything beyond observation may be sent. Off by default. |
| **Destructive** | Whether requests nobody can assume are reversible may be sent. Off by default. |
| **Production** | Whether production may be touched at all. Off by default. |
| **Rates** | Requests per second, concurrency, and how long a scan may run. All start at `0`, and `0` refuses. |

A scope saved without changing anything permits nothing — the right answer for a record whose
only job is to say what a person agreed to.

Writing one needs `security:authorize` (project admin and above). On the Authorization card,
**Authorize this application** opens the editor; on an application that already has a scope the
same button reads **Edit authorization**. The form starts with active, destructive and
production testing all off, requires a note substantial enough to be a record of a decision,
and asks you to type `DESTRUCTIVE` or `PRODUCTION` to confirm either of those two, because a
checkbox is too cheap for "send requests nobody can assume are reversible" and "touch
production". Unchecking **Scope is enabled** withdraws authorization without destroying the
record of who gave it.

The same thing over the API, for a pipeline or a script:

```bash
curl -X PUT "$QANXT_API_URL/api/v1/security/applications/$APP_ID/scope" \
  -H "authorization: Bearer $QANXT_TOKEN" -H 'content-type: application/json' \
  -d '{
    "enabled": true,
    "authorizationNote": "Authorized by R. Patel, Head of Engineering, for staging only. Ticket SEC-114, 2026-09-24.",
    "allowedDomains": "staging.bank.example.test",
    "allowedApiDomains": "api.staging.bank.example.test",
    "allowedPaths": null,
    "blockedPaths": "/admin/billing",
    "environmentId": null,
    "maxRequestsPerSecond": 5,
    "maxConcurrentRequests": 2,
    "maxScanDurationMinutes": 20,
    "allowActiveTesting": true,
    "allowDestructiveTesting": false,
    "allowProduction": false
  }'
```

The note is the part that matters. "Authorized" with no name, no date and no boundary is the
paperwork without the decision, and it is the first thing anyone will ask to see if a scan ever
causes a problem.

### Run a scan

**Run a scan → Scan this application.** It needs `security:scan`, and the card is absent
without it. QA NXT queues a job, a worker issues the requests, and the result appears on this page
when the worker reports. The button runs the **standard** profile; the other profiles, and
narrowing a scan to particular checks, come from the CLI or the API.

Four things are settled before the job exists, and each one **refuses** rather than quietly
running something smaller:

| Refused when | Because |
| --- | --- |
| The application has no enabled scope carrying a written note | Nothing may be tested without somebody saying so |
| The scope permits destructive testing and you lack `security:scan:destructive` | Both are required, and neither grants the other |
| The environment is production and you lack `security:production` | Production security testing is off by default |
| Discovery has never walked the application | A scan with no targets issues no requests, and would still be stored as a scan — which reads as a clean result |

> **A queued scan is not a result.** While it waits, the card says so in as many words: nothing
> about this application's security has been established by queueing it. The gate on that scan
> reads `NOT SCANNED`, and the CLI exits `7`. "A scan has been queued" and "this build has been
> security tested" are different statements, and only one of them is true at that point.

If no worker ever reports, QA NXT stops waiting and marks the scan **abandoned**, with the reason
on the card. That is a platform problem — go and look at your workers — and it is deliberately
not a finding about the application, and never a pass.

#### Profiles

A profile bounds what a scan will attempt *regardless of what the scope permits*. It is the
promise made to whoever approved it.

| Profile | Passive | Active | State-changing | Destructive |
| --- | --- | --- | --- | --- |
| `passive` | yes | — | — | — |
| `standard` | yes | yes | yes | — |
| `regression` | yes | yes | yes | — |
| `deep` | yes | yes | yes | yes |

#### Accounts a scan compares

The authorization checks compare what one account may do with what another may. Each account can
say which records it owns, which is what lets "customer B can read customer A's record" be asked
at all. One account often owns records of more than one kind — on a bank, an account *and* a
customer reference — and an address says nothing about which kind it takes, so list them
separated by commas: `"resourceId": "acc-1001, cus-1"`. The object-level check asks with each. A
reference of the wrong kind is answered with nothing of the owner's, and that is reported as not
evaluated, never as a pass or a leak.

An answer that only repeats the reference it was asked about (`{ "customerId": "cus-1", "payees":
[] }`) is not a record, and an endpoint that echoes the reference beside the caller's *own* records
is not a leak either: a finding needs the other account to have been handed the owner's data.

Both the profile and the scope are consulted and both must permit. A `deep` scan against a scope
that forbids destructive testing still refuses the destructive requests. `regression` runs only
the checks derived from findings already confirmed on this application — the fast one for a
pipeline, once a baseline exists.

### Reading the page

Under the scan card, four things, in the order the page shows them.

**The counters** — open findings, Critical, High, and the median days to resolution. All
computed from stored findings; where there is nothing to compute from they show `—` rather than
a zero, because a zero reads as good news.

**Latest scan** carries the gate's verdict and every rule behind it, each marked passed, failed
or **not measured**. A threshold compared against a value nobody measured reads as a guarantee
and is not one, so the page says which it was.

**Trend** draws one bar per scan, labelled with the coverage it was measured at — `7/15 checks`
— and a scan the API could not compare to the one before it is drawn **hollow and marked "not
comparable"**. Narrowing a scan makes findings fall, and a solid falling bar would read as
progress when it is the opposite.

**Attack surface** is what discovery walked, what each part of it implies, and — printed *above*
the list, deliberately — what this does not cover. Anywhere discovery never reached is untested,
not clean, and a reader who takes the list as complete would conclude the opposite.

![The trend, and the attack surface with its caveats printed above the list of what was walked](images/manual/20-security-surface.png)

### Findings

The **Findings** table lists what the scans found, filterable by status. Each row carries the
severity, the finding and its CWE, where it was observed, its status and when it was last seen.

![The findings table: severity, finding and CWE, where it was observed, status, and a triage control](images/manual/21-security-findings.png)

**Severity is computed, never assigned** — not by a person and not by a model. Five stored
factors, fixed weights, out of 19:

| Factor | Values | Weight |
| --- | --- | --- |
| Exploitability | theoretical → trivial | ×2 |
| Impact | minimal → severe | ×2 |
| Privilege required | administrator → none | ×1 |
| Affected data | none → credentials | ×1 |
| Exposure | internal → public | ×1 |
| Requires unusual conditions | — | −3 |

Bands: **Critical** ≥16, **High** ≥12, **Medium** ≥8, **Low** ≥4, Informational below. Every
finding stores its factors, so any number on the screen can be recomputed and argued with.

**Confidence is a separate question** and is never folded into severity: **High** means
reproduced and the evidence admits no other reading, **Medium** reproduced or corroborated
twice, **Low** a single unreproduced indicator. Hover a severity badge to see it. This is why a
new High finding fails a build but a new High at Low confidence goes to review.

Every finding carries the request and response that establish it. A finding with no exchange
behind it is **refused rather than recorded** — QA NXT does not store a claim nobody can check.
Secrets are redacted before evidence is written.

### Triage

**Triage** on a finding's row, with `security:triage`. Confirm it, send it for review, or set it
aside as a false positive, an accepted risk or resolved.

Setting one aside **requires a justification of at least twenty characters**, in the form as well
as at the API, and your name is recorded against the decision. This is not bureaucracy: a
suppression with no stated reason is indistinguishable from switching the check off, and the
security gate counts it as **open** either way and fails the build on it.

Decisions append to a history rather than overwriting a field. A suppression covers *one*
finding — that endpoint, that parameter, that role — never a whole category. And a decision
carries forward to the next scan while the severity does not: something accepted at Medium that
is now Critical does not inherit the old verdict.

### The security gate

Every scan produces **PASS**, **REVIEW** or **FAIL** from rules evaluated in order:

| Rule | When it fails |
| --- | --- |
| A security scan ran | REVIEW — `NOT SCANNED` |
| At least 80% of the configured checks executed | REVIEW |
| No more than 25% of requests were refused by the scope | REVIEW |
| Every suppressed finding carries a justification and a name | **FAIL** |
| Every finding carries evidence | REVIEW |
| No previously resolved finding has come back | **FAIL** |
| No new finding at or above High | **FAIL** |
| No open finding at or above Critical | **FAIL** |

The rules that matter are the ones about absence. A build nobody scanned is REVIEW, never PASS.
A scan that ran one check out of five describes a fifth of an application. A scan whose own
scope refused most of its requests describes the part it was allowed to reach. A regression
fails at **any** severity, because something that was fixed and has come back is a different
fact from something new.

Self-healing cannot touch a security finding, and nothing automated can close one.

### Scanning on a schedule

A schedule can fire a security scan instead of a test run. It appears on **Schedules** with a
`security scan` badge, and it is created through the API today — neither the console nor
`qanxt schedule add` will make one:

```bash
curl -X POST "$QANXT_API_URL/api/v1/schedules" \
  -H "authorization: Bearer $QANXT_TOKEN" -H 'content-type: application/json' \
  -d '{"projectId":"'"$PROJECT_ID"'","name":"Nightly security scan",
       "cronExpression":"0 2 * * *","timeZone":"Europe/London",
       "kind":"securityScan","applicationId":"'"$APP_ID"'"}'
```

It needs `security:scan` as well as `project:write` — `project:write` alone is not a route to
recurring security scans. A scheduled scan runs under the `standard` profile: it can never be
destructive and can never touch production, because nobody is watching when it fires and the
permissions that would allow either belong to a person, not to a timer.

Withdrawing a scope stops its schedule rather than being ignored by it: the scan is refused, the
refusal is recorded, and three refusals in a row disable the schedule with the reason attached —
which is what withdrawing authorization is supposed to do. Nothing else triggers a scan; the
cron is the only trigger there is.

### A link that does something

A `GET` is supposed to be safe: the specification says so, which is why nothing asks for an
anti-forgery token on one, why browsers keep it in history, and why prefetchers, link scanners
and chat clients building a preview will all follow one without being asked. An application
that changes something in response to a `GET` is reachable by every one of those, and by any
page on any other site that embeds it in an image tag.

QA NXT looks for this, and the thing worth understanding is how it decides, because the
obvious way is wrong. A link called `/approve` may approve nothing. A link called `/view` may
write. So the name is only used to choose what to probe — never to report. The finding comes
from watching a page:

1. It reads a page the link was found on, twice, changing nothing in between.
2. If those two reads already differ, it stops and says it could not evaluate. A page with a
   clock, a visit counter or a rotating token on it cannot witness anything, and claiming
   otherwise would mean a finding on every link of every such page.
3. Only then does it issue the link, as the least privileged identity you gave it.
4. It reads the page once more. A finding is raised only if it differs now.

If the page does not move, you get "not evaluated", not a pass. The request may have changed
something that page does not show, and the check can establish that a safe verb changed state
but not that it did not.

**It really does the thing, once.** Step 3 is a real request to a real address, and if the link
approves a permit then a permit gets approved. There is no way to establish this flaw without
triggering it — that is what makes it a flaw — so the check is declared state-changing and the
scope you authorized is what permits it, exactly as the cross-site request check already is. If
you do not want state-changing probes, the scope is where you say so, and the check is then
refused and recorded as refused rather than quietly skipped. It acts once per address, never
in a loop: the repeated rate-limit probe is deliberately withdrawn from any address the
product believes changes state, because establishing that an approval is not throttled by
approving fifteen times is not a trade this product makes.

What this means in practice: when it reports, the report names the page it watched, so you can
disagree with it. When it declines, the reason says which of the four steps stopped it.

### What a clean result is allowed to say

This is the sentence the product will print, and the strongest one it has:

> Within the configured scope and test coverage, no security findings were detected by the
> executed QA NXT security tests. This is not a statement that the application is secure or that
> no vulnerabilities exist.

It is always followed by what was **not** tested. QA NXT will not say an application is secure,
will not say it has no vulnerabilities, and will not let an empty findings list stand in for
either.

### Where it does not reach

Worth reading before you rely on any of it:

- **Discovery bounds what can be tested.** An endpoint QA NXT never found was never scanned. This
  is why coverage is reported as tested-versus-untested rather than as a percentage.
- **DOM-based XSS needs a browser.** A worker-run scan does it; a response-only scan reports it
  as untested rather than absent.
- **Cloud metadata and link-local addresses are refused before the allowlist is consulted**, so
  they are untested, permanently and on purpose. A scope cannot opt in.
- **Production scanning has never been exercised in its permitted form.** Every refusal path is
  verified; the allowed path is recorded as NOT VERIFIED in the security report, because no
  production environment exists to exercise it against.
- **Detection is measured against a purpose-built lab** whose flaws were written alongside the
  checks that find them. That rate describes the lab and does not generalise to your
  application.

`docs/security/limitations.md` is the full list, and it is kept current rather than aspirational.

---

### Compliance rules

At the foot of the Security page, **Compliance rules** lets you choose the rules that apply to the
project: GDPR, India DPDP, CCPA, PCI DSS, HIPAA and SOX (`PUT /api/v1/projects/{id}/compliance`
with `{"packs": ["gdpr", "pci-dss"]}`). Each pack names the edition it was written against, such as
*PCI DSS v4.0.1 (June 2024)*, so the report says which text it measured.

Each clause shows one of five statuses, and it is never stronger than its evidence:

- **Failing**: an open security finding of a kind that breaks it, or a browser check that failed.
  The evidence is listed.
- **Passing**: browser checks that bear on it ran and passed, and nothing open contradicts it.
- **No open finding**: its evidence is security findings only, a scan has finished, and none of those
  kinds is open. This is not a pass, because a scan records how many checks it ran, not which.
- **Not tested**: no scan has finished, or none of its browser checks has run.
- **Person check**: nothing a web test can see decides it (a retention period, a breach process,
  answering a request for a copy of personal data). The reason is given.

These are test results against stated obligations, not a legal or compliance certification.

## 11. The autonomous agent

**Agent → Start a pass.** The agent explores an application, scores where the risk is, works
out what is not covered, plans tests for the gaps, runs them, groups what failed and writes up
what it found.

![A pass stopped for a plan decision: its bounds and counters, and the plan it is waiting on](images/manual/15-agent.png)

You give it bounds before it starts — pages, depth, targets, tests, a time budget and a spend
limit — and the counters are shown next to those bounds on purpose, because that is what lets
you tell "it found nothing else" apart from "it ran out of budget". Model spend is reported as
a figure, not a status.

**It proposes; it has no authority.** It cannot raise a defect, change a test, delete a
duplicate, approve a healing proposal or alter a quality gate. The summary on every pass says
so.

### The plan, before anything runs

The pass stops after planning and asks. Nothing has been generated and nothing has been run
while that question is open, and the card says which of the two it is rather than leaving you
to infer it from a spinner.

The plan is a list of categories with a count against each. You can switch a category off
before you approve, and switching one off is recorded as a decision with your name on it — so
a later reader asking why nothing covered, say, the payment pages finds an answer instead of a
gap. Approving without changing anything means all of them.

**Questions** collects everything else the pass had to ask. Anything that changes state stops
and asks; asking is not granting, and a refusal is recorded as fully as an approval.

### What a person said about this application

Critical journeys, high-risk areas and areas to leave alone, as somebody described them. The
pass loads them once, when it starts: editing them cannot widen a pass already running.

If nobody has described the application the card says so plainly, and says what follows from it
— the pass scored the application on its structure alone, which is not the same as nothing
being critical. If you named an area the agent could not find, it tells you which one rather
than quietly matching nothing.

### What a pass works out for itself

Between exploring and writing up, a pass does seven things you did not ask it for. Each one
produces a proposal and a decision you can read; none of them changes anything.

| | What it produces |
| --- | --- |
| **Coverage gaps** | What the application can do, against what is tested, dimension by dimension — UI, API, security, accessibility, visual. |
| **Duplicates** | Whether a test it just wrote repeats one that already existed. |
| **What to re-run first** | An order over your existing tests, from each test's own history. |
| **Reactions to what it saw** | Somewhere else worth looking, argued from a response the run actually received. |
| **Grouped failures** | Failures that appear to share one cause, gathered under it. |
| **Promotion candidates** | What this pass did that might deserve a permanent place in the suite. |
| **A release verdict** | What it measured, what it did not, and what that allows it to say. |

**Uncovered and unknown are counted separately.** A capability the platform cannot decide
about is reported as unknown, not as covered and not as a gap — as a gap it invents work, as
coverage it invents safety. The coverage decision also names what it was measured against, in
pages and endpoints discovery actually reached, because coverage measured against a crawl that
reached half the application is a different number from coverage of the application.

**A duplicate is reported, never deleted.** The agent has no authority to remove or change a
test, and a test that quietly disappeared because something judged it redundant is a coverage
gap with no record of itself.

**Priority is arithmetic you can check.** Every point in a test's score is attributed to a
named reason — changed, failing, business-critical, unstable, never run, stale — so when you
disagree with an order you can see which rule produced it rather than be told a model felt
strongly. Tests left out are reported as a bound that was reached, not as a judgement that
they did not matter.

**Grouping never hides a failure.** Every failure appears either inside a group or in the
ungrouped list, and the two always add up to the number that went in. A group is a way of
reading failures, not a way of reducing them.

**Nothing is promoted without a person.** Creating a permanent test changes state, so the
pass proposes and stops. A candidate that falls below the bar is named rather than dropped,
and where the platform cannot measure something the bar needs, the pass says so instead of
working around it.

**There is no overall score, and the assessment says why.** A single number is the thing
everybody reads and nobody can act on, and it cannot be checked. What you get instead is a
verdict, the things it rests on, and an explicit list of what this pass did not measure —
accessibility and visual appearance, which the platform tests elsewhere, and security where no
scan covered the build. A pass that measured very little will not report a clear release.

### The timeline and the decision log

![The run timeline: every phase, question and decision in the order it happened](images/manual/15b-agent-timeline.png)

**Timeline** is every phase, question and decision in the order it happened. Refusals and
failed phases are marked differently from ordinary progress, so a pass that was stopped does
not read like one that finished.

![The decision log, with the evidence under each decision](images/manual/15c-agent-decisions.png)

**Decisions** is the audit trail. It carries the count, how many were refused, and the total
model spend across all of them. Every permitted decision shows the evidence it rests on — the
platform will not record one without — and every refusal names the rule that refused it.
Evidence is masked before it is stored and shown exactly as stored.

**What it did** lists every phase, including the ones that decided to do nothing, with the
reasoning and the time each took. A phase that found nothing still reports: "no candidate for
the permanent suite" and "this phase did not run" are different facts, and the log distinguishes
them.

Prioritisation is deterministic: the same application produces the same ordering, so you can
argue with it. What the agent scores, and what it deliberately does not, is set out in
[the agent reference](agent.md).

---

## 12. Asking questions

**AI insights** answers questions about quality from your stored executions.

![The AI insights page with a question asked and answered, each finding citing the evidence behind it](images/manual/16-insights.png)

Every finding cites the records it came from and carries a confidence. When the evidence does
not support an answer, it says so instead of producing a confident paragraph from nothing.

As everywhere else, with no model provider configured the answers come from built-in rules
over the same records, and the page tells you so before you ask.

---

## 13. The Verification Center

**Verification** shows what the platform's own golden test suite found the last time it ran —
QA NXT tested against purpose-built applications with known answers.

![The Verification Center: 126 of 130 golden tests passed, every quality gate green](images/manual/17-verification.png)

Three things to read:

- **The banner** is green only when every gate passed *and* no critical test failed. The page
  re-checks the gates itself rather than trusting the report's own verdict.
- **Not verified** is its own outcome, counted separately from passes. A test that could not
  run here — a browser that is not installed, a model provider that is not configured — is
  never counted as one that passed.
- **False-healing rate** is the headline number, kept separate from any success rate, because
  a healer that repairs nine locators correctly and silently clicks the wrong button once is
  worse than one that repairs nothing.

Populate it by running `./scripts/verify-product` on the machine. Until then the page tells
you nothing has been verified — which is not the same as everything passing, and it does not
pretend otherwise.

**The security capability is verified separately**, because verifying it means running the
scanner against a purpose-built vulnerable lab with known answers:

```bash
./scripts/verify-security                  # everything, including QA NXT's own security
./scripts/verify-security --no-platform    # the lab only; no database or API needed
```

It writes `verification/reports/SECURITY-VERIFICATION-REPORT.md` and
`SECURITY-TRACEABILITY.md`, and exits non-zero if any suite failed or any security requirement
is unverified. That report declares what is NOT VERIFIED as prominently as what passed — the
permitted production path among them. What the script proves is that QA NXT's security *testing*
works. It is not a statement about the security of anything.

---

## 14. Settings: people, providers and quality gates

![The settings page: your account and roles, AI provider status, the people in the organization, and quality gates](images/manual/18-settings.png)

### Your account and roles

Your role decides what you can do, and it is **enforced on the server** — the console hiding
a button is a convenience, not the control.

Security is six separate permissions rather than one, because the acts differ: `security:read`,
`security:scan` and `security:triage` sit with QA leads and above; `security:scan:destructive`
and `security:authorize` with project admins; `security:production` is organization-level.
**None of them is in the Viewer set** — a security finding is a working description of how to
break the application, and read access to test results is not a reason to hold one. Holding
`security:scan` does not imply the destructive one, and a scope permitting destructive testing
does not grant the permission: both are required and neither implies the other.

### People

**Add someone** invites a colleague and gives you a one-time password to pass on. You can
change a role, disable an account or reset a password from here. Each of those ends any
session that person already holds **immediately**, not when their token happens to expire.

### AI providers

Shows each provider and whether a key is configured. **QA NXT built-in rules** is always
available, needs no key, works offline, and is labelled wherever its output appears. Set
`OPENAI_API_KEY`, `ANTHROPIC_API_KEY` or `GEMINI_API_KEY` and restart to use a hosted model.

### Quality gates

Rules that decide whether a run should block a pipeline — a minimum pass rate, a ceiling on
failures, and so on. **With no rules configured, a run never blocks.** Changing a gate needs
an explicit permission, because weakening one is a release decision rather than a setting.

A failed **usability** test is advice. It is reported, but left out of the failure count and the
pass rate, so it cannot block a run by itself. To let usability block, add a rule over **The
number of failed usability tests, reported as advice**. Warn or Review is the usual action.

---

## 15. Running from a pipeline

The `qanxt` CLI starts a run, waits for its verdict, and writes reports your CI system can
display.

```bash
export QANXT_API_URL=http://localhost:5080
export QANXT_TOKEN=…                      # created once with: qanxt login --show-token

qanxt run --project "$PROJECT_ID" --suite "$SUITE_ID" --report-dir ./reports
```

`--suite` and `--project` take ids, not names. `--test` runs a single test and can be
repeated. `--report-dir` writes all three reports; `--junit`, `--json` and `--html` write
them individually. `--no-wait` queues the run and exits, for pipelines that collect results
in a later stage with `qanxt report <run-id>`.

The exit code is the part a pipeline should key off, because it distinguishes things that
need different responses:

`--shuffle <seed>` (or `shuffleSeed` on `POST /api/v1/testruns`) dispatches the tests in an order
shuffled from that seed, and adds the seed to the run's name. The same seed gives the same order
again. To show that no test depends on another running first, compare a shuffled run with an
ordinary one using `qanxt release compare`: a test whose result changed with the order is reported.

| Code | Name | Meaning |
| --- | --- | --- |
| `0` | `PASS` | Tests passed and the quality gate passed |
| `1` | `TEST_FAILURE` | One or more tests failed |
| `2` | `QUALITY_GATE_FAILURE` | Every test was within tolerance; a gate rule blocked |
| `3` | `CONFIGURATION_ERROR` | Bad usage, or a project or environment that does not exist |
| `4` | `AUTHENTICATION_ERROR` | Not signed in, expired, or not permitted |
| `5` | `INFRASTRUCTURE_ERROR` | The platform, queue, worker or target could not be reached. **Nothing is known about quality** |
| `6` | `SECURITY_POLICY_VIOLATION` | A security policy refused the request. Read why before retrying; do not widen permissions |
| `7` | `HUMAN_REVIEW_REQUIRED` | The gate returned REVIEW. Not a pass, not a failure |
| `8` | `QANXT_INTERNAL_ERROR` | QA NXT itself failed — a bug in the tool, not a finding about the application |

A **healed** or **flaky** result maps to a JUnit pass *with a note*, never a silent one. A
**blocked** result maps to `<error>` rather than a failure, because the test never ran —
calling it a pass would claim coverage that does not exist, and calling it a failure would
send someone hunting a defect that is not there.

### Security in a pipeline

The same CLI runs the security side, against an application that has been authorized (§10):

```bash
qanxt security scan --application-id "$APP_ID" --wait     # queue one and wait for the worker
qanxt security gate --scan-id "$SCAN_ID"                  # the one a pipeline keys off
qanxt security findings --application-id "$APP_ID" --status confirmed
```

`qanxt security gate` exits `0` on PASS, `2` on FAIL and `7` on REVIEW. **A build that was never
scanned exits `7`, never `0`** — "no scan ran" and "a scan ran and found nothing" are different
facts, and the CLI will not report the first as the second. The summary says so in its first two
words: `NOT SCANNED`.

The pattern that works is two cadences. On every pull request, the `regression` profile against
the QA environment — fast, and it catches the thing that matters most, a flaw that was fixed
coming back. Nightly or weekly, the `standard` profile with the full check set, which is where
new findings come from.

To narrow a pull-request scan to what the change actually touched:

```bash
git diff --name-only origin/main... \
  | qanxt security impact --application-id "$APP_ID" --project-id "$PROJECT_ID" --changed -
```

Two things stop that from becoming a way to pass by scanning less: a check covering a currently
open finding stays selected whatever the diff touched, and the result still reports the **full**
implied check set as the denominator — so a narrowed scan reaches the gate as partial coverage
and comes back REVIEW. Narrowing changes what runs; it cannot change what a clean result is
allowed to claim.

Give the CI account the narrowest role that can start runs and read results. It should not
be able to change quality gates: a pipeline that can relax its own gate is not a gate. The same
applies twice over to security: a CI account should not hold `security:authorize`,
`security:scan:destructive` or `security:production`.

`docs/ci-cd.md` has the full reference, including the GitHub Actions and Azure Pipelines
definitions; `docs/security/running-a-scan.md` has the security workflow.

---

## 16. Glossary

| Term | Meaning |
| --- | --- |
| **Application** | A web application registered for testing, with its URL, credentials and bounds. |
| **Discovery** | The crawl that builds the model of an application. |
| **Model / application map** | What discovery learned: pages, elements, transitions, API calls. |
| **Test case** | A sequence of steps and assertions. Generated, recorded or edited. |
| **Test run** | One execution of a set of test cases. |
| **Execution** | One test case running once, with its evidence. |
| **Evidence** | Screenshots, video, trace, DOM snapshot, console and network logs. |
| **Healing** | Replacing a locator that stopped matching with one that reaches the same element. |
| **Quality gate** | A rule that decides whether a run blocks a pipeline. |
| **Blocked** | A run that never happened. Distinct from failed. |
| **Not verified** | A check that could not be performed here. Distinct from passed. |
| **Security scope** | The written record of who authorized security testing of an application, and exactly what they authorized. Nothing is scannable without one. |
| **Security scan** | One execution of a set of security checks against an application, under a profile. |
| **Profile** | What a scan is permitted to attempt: `passive`, `standard`, `regression` or `deep`. |
| **Finding** | Something a check observed, with the request and response that establish it. |
| **Severity** | Computed from five stored factors, never assigned by a person or a model. |
| **Confidence** | How well established a finding is. Kept separate from severity on purpose. |
| **Regression (security)** | A finding that was resolved and has come back. Fails the gate at any severity. |
| **Attack surface** | What discovery walked, and which checks each part of it implies. |
| **Untested** | Nothing looked at it. Distinct from clean, everywhere in the product. |

---

## 17. What QA NXT will not do

Worth knowing before you rely on it:

- **It does not decide that a failure is acceptable.** It classifies and explains; closing a
  failure is yours.
- **It does not change your tests on its own.** A healed run leaves the stored test exactly
  as you wrote it; approving the proposal is what changes it.
- **It does not test what it cannot reach.** Anything outside an application's allowed
  domains is refused, and the run says `blocked` with the reason.
- **It does not crawl a path the site asked it not to**, unless you have turned
  "respect robots.txt" off on the application, which is audited. A host whose `robots.txt`
  cannot be read is not crawled at all.
- **It does not take instructions from the application under test.** Text on a page is data.
  A page that says "ignore your instructions" is treated as content, never as a command.
- **It does not invent numbers.** Every figure on the dashboard is computed from stored
  executions. Where there is nothing to compute from, it says so.

On the autonomous agent specifically:

- **It does not act on what it finds.** Everything a pass produces is a proposal: a coverage
  gap, a duplicate, a candidate for the permanent suite, a release verdict. It raises no
  defect, writes no permanent test and changes no gate.
- **It does not delete or edit a test**, including one it has just decided is a duplicate of
  another.
- **It does not report a score.** There is no single number for a pass, deliberately, and the
  assessment says why rather than leaving you to notice the absence.
- **It does not treat what it could not decide as good news.** Unknown coverage is counted
  apart from covered and apart from uncovered, and a pass that measured very little says so
  instead of reporting a clear release.
- **It does not widen itself by reacting to evidence.** Something the run observed can argue
  for more work; it never argues for more permission, and every action still goes through the
  same policy check.
- **It does not quietly run out.** A pass that stopped because it reached a bound says which
  bound, so "it found nothing else" is never confused with "it ran out of budget".

On the security side specifically:

- **It does not test an application nobody authorized.** No scope, no scan — and an empty
  allowlist permits nothing rather than everything.
- **It does not perform destructive testing, load testing or production scanning by default.**
  Each needs its own permission held by a person, and an unattended scan holds none of them.
- **It does not reach cloud metadata or link-local addresses.** Those are refused before the
  allowlist is consulted, so a scope cannot opt in to them.
- **It does not record a finding it cannot show you.** A finding arriving with no request and
  response behind it is refused rather than stored, and secrets are redacted from the evidence.
- **It does not let a model decide a severity**, or treat an AI-generated hypothesis as a
  finding.
- **It does not let anything automated close a security finding.** Self-healing cannot touch
  one, and a suppression needs a written reason and a name or the gate counts it as open.
- **It does not go green because nobody scanned.** A build with no scan is REVIEW, never PASS.
- **It does not say an application is secure**, or that it has no vulnerabilities. The
  strongest sentence it has is that within the configured scope and test coverage, no findings
  were detected by the tests that were executed — always printed with what was not tested.

---

## About these screenshots

Every image in this manual was captured by `test-lab/scripts/capture-user-manual.mjs`, which
seeds a realistic workspace — a project, an application, a crawl, generated tests, a run that
passes, a run that fails, a healing proposal, an agent pass and an authorized security scan —
and then drives a real browser through the real console to photograph each screen.

Each screenshot must prove its own caption before it is taken: the script waits for the
content the caption describes and **fails** if it never appears. An earlier version without
that check produced a screenshot of an empty agent page under a caption about an agent's
report, which is the kind of quiet wrongness this product exists to object to.

Waiting is not sufficient on a page taller than the screen. A caption about the decision log
once passed the check while the decision log was a thousand pixels below the fold — present in
the document, absent from the picture. Captions about something further down the page are now
proved against the frame itself: the script measures where the element is and fails if it is
not in the photograph.

Regenerate them against your own installation:

```bash
node test-lab/scripts/capture-user-manual.mjs
```

The data in them is synthetic. The demo bank's customers, balances and transactions are
generated from a fixed seed; no real data of any kind appears in this manual. The security
findings are real findings against that demo bank, produced by a real scan under a scope
written for it — the authorization note names a person who does not exist, for an application
that exists only to be tested.
