# QA NXT, explained in plain language

This is for anyone who wants to understand what this product does and how, without
knowing anything about testing or security. There is no jargon in here that is not
explained the first time it appears.

If you read nothing else, read the next page.

---

## The short version

Imagine you have just built a website, and you hire two specialists.

The first is a **QA engineer**. They sit down with your website, click every button,
type nonsense into every box, and tell you what breaks. They are patient and thorough,
and they write down exactly what they did so you can repeat it.

The second is a **security tester**. They try the things a dishonest person would try:
reading somebody else's records by changing a number in the address bar, guessing
passwords over and over, submitting a form from a hostile website.

QA NXT is software that does both jobs, by itself, on any web application you point it at.

It is not a recorder that plays back clicks you made. You do not write the tests.
You give it an address and a login, and it works out what to test on its own.

**Three promises the whole product is built around.** They matter more than any feature:

| | |
| --- | --- |
| A pass means it ran | Not "the test exists". The action happened, the expected result was observed, and there is evidence. |
| Nothing changes itself without asking | It suggests; you approve. It never edits your tests behind your back. |
| "Untested" is not "clean" | If it could not check something, it says so, instead of showing a green tick. |

That third one sounds like a small thing. It is the most important sentence in this
document, and the section **"Where it says 'I don't know'"** explains why.

---

## The whole thing in one picture

```mermaid page=portrait
flowchart TD
    A["You<br/>a web address and a login"] --> B["1. Explore<br/>a real browser walks it<br/>like a person would"]
    B --> C["2. Understand<br/>a map: every screen,<br/>form and field"]
    C --> D["3. Write tests<br/>hundreds, in 26 kinds"]
    C --> E["4. Security scan<br/>36 checks, only once<br/>somebody authorises it"]
    D --> F["5. Run them<br/>real browser, screenshots,<br/>recordings"]
    E --> G["Findings, each with the<br/>request and the response"]
    F --> H["6. Results<br/>passed, failed, or<br/>'could not check'"]
    H --> I["7. Explain<br/>your application,<br/>or a stale test?"]
    I --> J["8. Suggest a repair<br/>and wait for you"]
    G --> K["Report: what was found,<br/>and what was NOT checked"]
    H --> K
    J -.->|"you approve"| F

    style A fill:#1a1a1a,color:#fff
    style E fill:#8b1a1a,color:#fff
    style J fill:#1a4d8b,color:#fff
    style K fill:#1a1a1a,color:#fff
```

The dotted line is the only loop. Everything else runs once, start to finish.

---

## 1. You point it at your application

You give it four things:

- **The web address.** Where the application lives.
- **A login**, if it needs one. Stored encrypted; it never appears in any report.
- **Boundaries.** Which web addresses it may touch, which it must leave alone, how
  many screens to look at, how long to spend.
- **Optionally, your business rules.** More on these later; they are the one thing
  no amount of clicking can work out for itself.

That is the whole setup. Everything after this it does on its own.

---

## 2. It explores the application

This is the part people find surprising. It opens a real browser, signs in, and starts
walking, the way a new employee would on their first day.

```mermaid
flowchart LR
    A["Sign-in page"] --> B["Signs in"]
    B --> C["Lands on a page"]
    C --> D["Reads every link,<br/>button and form"]
    D --> E["Follows the links"]
    E --> C
    D --> F["Records every screen:<br/>what is on it, what it<br/>looks like, what it does"]

    style A fill:#8b1a1a,color:#fff
    style F fill:#1a1a1a,color:#fff
```

**Five things it does that are easy to miss, and each one was learned the hard way:**

**It will not change your application while mapping it.** If it sees a link whose own
words say "Approve", "Delete" or "Cancel", it does not click it. It writes the address
down and moves on. An early version did click them, and it approved two permits on a
test application while simply trying to draw the map.

**It maps the sign-in page before signing in.** Afterwards the application redirects you
away from it, so that is the only moment it can be seen. Without it, the most important
test any application needs — can somebody log in — could never be written.

**It also follows what the sign-in page links to.** Password reset, registration, help.
On most applications the sign-in screen is the only place any of those is linked from.

**It asks whether each screen actually needs a login**, with one request carrying no
credentials. It used to assume that every screen it saw while logged in was private.
That meant a public "forgot your password" page got reported as a leak of protected
data, which is embarrassing and wrong.

**It maps the application as more than one person.** What a website shows you depends on
who you are. A manager's menu has entries a junior's does not — not greyed out, not
refused, simply absent. So after the main walk it signs in as other accounts you have
given it and looks again, in a separate browser session each time so one person's login
can never be mistaken for another's. Screens found this way are labelled with who could
see them, because "a junior can open the override screen" and "only a manager can" are
opposite facts about your application.

**What it will not do:** read your database, guess a password you did not give it,
or touch any address outside the boundaries you set.

---

## 3. It writes the tests

From the map, it works out what to test. Nobody writes these by hand.

For every form it finds, it asks the questions a careful tester would ask, in
**26 categories**. Here they are in plain language, grouped by what they are worried about:

#### Does it work at all?

| | |
| --- | --- |
| **Smoke** | Is every field actually shown, and can you press submit? |
| **Functional** | Fill it in correctly. Does it get accepted? |
| **Regression** | Keep a copy of every test that once caught a real bug, and run it forever. |

#### Does it say no when it should?

| | |
| --- | --- |
| **Negative** | Submit it empty. Submit one field. Submit only spaces. Type something then delete it. |
| **Validation** | A broken email address. A bad web address. A number that does not fit the step. The wrong kind of file. |
| **Boundary** | One below the minimum, the minimum, one above. Same at the maximum. Zero. Negative. Enormous. |
| **Cross-field** | "Confirm password" that does not match. A date range that runs backwards. |

#### Does it behave like software should?

| | |
| --- | --- |
| **Equivalence** | Try every option in every dropdown, both states of every checkbox. |
| **Input handling** | Tabs, line breaks, other alphabets, emoji, HTML, broken character encoding, something very long. Nothing should crash. |
| **Dynamic** | A field that appears when you answer a question. Does it appear? Hide again? Become required? |
| **Multi-step** | A wizard. Does "Next" refuse an incomplete step? Does "Previous" keep what you typed? |
| **State transition** | Empty, then wrong, then right, then submitted. Reload half way through. |

#### Does it survive real people?

| | |
| --- | --- |
| **Reliability** | Press submit twice quickly. Refresh after submitting. Press Back after submitting. |
| **Error handling** | Is the error shown on the field it is actually about? What happens if the network dies mid-submit? |
| **Recovery** | Fix the mistake and submit again. Does it go through? |
| **Exploratory** | Log out in another tab, then submit. Submit wrongly five times in a row. Wander off and come back. |

#### Is it decent software?

| | |
| --- | --- |
| **Accessibility** | Runs the industry-standard accessibility checker, in the normal state *and* the error state. Is each error linked to its field? Can you reach everything with the Tab key? |
| **Performance** | Does the page load, and the form respond, inside a time budget? |
| **Responsive** | On a phone and a tablet: does anything run off the side of the screen? Is every field still visible? |
| **Visual** | Compare the screen against a stored picture. Did anything move that should not have? |
| **Compatibility** | The same valid submission in each browser you have configured. |

#### The deeper ones

| | |
| --- | --- |
| **Security** | A harmless probe to see whether typed text comes back as live code. Is the anti-forgery token present? Is the password field masked? |
| **API** | Does the form actually send what you typed to the server, and does the server validate it too, rather than trusting the page? |
| **Usability** | Structural problems, reported as observations and never as failures, because taste is not a test. |
| **Data integrity**, **Workflow** | Honestly handed to a person, with a note saying why. It cannot read your database. |

**Three things worth knowing about this list.**

The product keeps its own count of what it *could not* turn into a test. If a form has
a field it cannot fill sensibly, that becomes a written gap with a reason, not silence.

Where a human is genuinely needed, it says so and writes the task out. It does not
quietly skip it.

And it never invents a test it cannot run. An earlier version generated tests for
screens it had never reached. Those are now refused at the point of writing.

---

## 4. It runs them in a real browser

Not a simulation. A real browser, driven the way a person drives one.

Every run keeps:

- **A screenshot** at the moment of failure
- **A recording** of what the browser did
- **The exact request and response** that went over the network
- **The console errors** the page produced
- **A trace** you can step through afterwards

```mermaid
flowchart LR
    A["Test"] --> B["Real browser"]
    B --> C["Screenshot"]
    B --> D["Video"]
    B --> E["Network traffic"]
    B --> F["Console errors"]
    B --> G["Step-by-step trace"]
    C --> H["The evidence<br/>Everything needed to<br/>see it yourself"]
    D --> H
    E --> H
    F --> H
    G --> H

    style A fill:#8b1a1a,color:#fff
    style H fill:#1a1a1a,color:#fff
```

This exists for one reason: so that when it tells you something is broken, you do not
have to take its word for it.

---

## 5. Reading the results

Every test ends in one of **three** verdicts, and the third is the one that makes this
product different.

| Verdict | What it means |
| --- | --- |
| **Passed** | It ran, the expected thing happened, and here is the evidence. |
| **Failed** | It ran, and something else happened. Here is the evidence of that. |
| **Could not check** | It did not establish anything, and here is exactly why. |

Most testing tools have two verdicts. The missing third one is how tools come to be
trusted when they should not be: a check that silently did nothing looks identical to a
check that passed.

### Where it says "I don't know"

Some real examples from this product's own runs:

> *"The reset token is not returned in the response, which is correct behaviour for a
> real application. Reuse cannot be tested without the token, so this is reported as not
> testable by this check rather than as a pass."*

> *"This form submits by navigating, so a network failure is shown by the browser's own
> error page, not by the application."*

> *"Both the registrar and the lecturer reach this page, and nothing about the route says
> it was meant to be restricted. Compare what each role is shown in the interface, or
> name the privileged routes, to judge this one."*

Each of those is a tool declining to guess. That is the feature.

---

## 6. When a test fails, it works out why

A failed test has two possible causes, and confusing them wastes everybody's time:

```mermaid
flowchart TD
    A["A test failed"] --> B{"Why?"}
    B -->|"Your application<br/>genuinely broke"| C["A defect<br/>Written up with repro steps,<br/>the evidence, and a severity"]
    B -->|"The button moved,<br/>so the test cannot<br/>find it any more"| D["The test is stale<br/>Not your bug"]
    D --> E["It suggests a repair:<br/>'the button is now here'"]
    E --> F{"You decide"}
    F -->|Approve| G["The test is updated"]
    F -->|Reject| H["Nothing changes"]

    style A fill:#8b1a1a,color:#fff
    style C fill:#8b1a1a,color:#fff
    style F fill:#1a4d8b,color:#fff
```

That second branch is called **self-healing**, and the important part is the blue box.
The repair is a *suggestion*. It sits in a queue until a person approves it. The product
will not edit a test to make it green, ever — that is the fastest way to build a test
suite that passes while the application is broken.

It also groups failures. Twenty tests failing because one shared button moved is **one**
problem, and it reports it as one.

---

## 7. Security testing

This is the half that behaves like a security consultant rather than a QA engineer.

### It starts switched off

This is deliberate and it is not a setting you can nudge past by accident. Before any
security test runs, somebody has to record **in writing** that they are authorised to
test this application. Scanning a system you do not own is, depending where you are,
a crime.

The product also refuses to scan anything marked as a production environment unless that
is separately permitted, and it holds a second, narrower permission for tests that
change data.

```mermaid
flowchart TD
    A["Somebody asks for a<br/>security scan"] --> B{"Is there a written<br/>authorisation?"}
    B -->|No| C["Refused.<br/>Nothing is sent."]
    B -->|Yes| D{"Is the target<br/>in the allowed list?"}
    D -->|No| C
    D -->|Yes| E{"Is this production?"}
    E -->|"Yes, and not permitted"| C
    E -->|"No, or permitted"| F{"Does this test<br/>change data?"}
    F -->|"Yes, and not permitted"| G["That check is skipped<br/>and reported as skipped"]
    F -->|"No, or permitted"| H["The check runs"]
    H --> I["Every request it sent<br/>is recorded"]

    style C fill:#8b1a1a,color:#fff
    style G fill:#b8860b,color:#fff
    style I fill:#1a1a1a,color:#fff
```

### What it actually checks

**36 checks**, and it only sends the ones that make sense for what it found. Here they
are in plain language.

#### Can I see things that are not mine?

Reading another customer's record by changing a number in the address. Reaching a
manager-only screen as a junior. Writing something while holding a read-only account.
Finding a page that needs no login at all when it should. Checking whether the server
verifies the token it was handed or just believes it.

#### Can I get in, or stay in?

Working out which email addresses are registered from how the error messages differ.
Guessing a password over and over with nothing stopping you. Still being logged in
after you log out. Sessions that last for a month. A password-reset link that works
twice. Password-reset links that are issued **in order**, so knowing yours tells you
somebody else's.

#### Will the server believe anything I tell it?

Sending an extra hidden field — `role: admin` — along with your own profile update, and
seeing if it sticks. Sending a number where text belongs, or nothing at all, or something
enormous. Using the wrong kind of request on an address. Hammering an endpoint to see if
there is any limit. Being handed more data than the screen displays. Making the server
produce an internal error message that reveals its source code.

#### Can I make the page run my code?

Typing something that comes back as live code — immediately, saved for the next visitor,
or assembled by the page's own scripts.

#### Can I reach past the application?

Four kinds of injection: into its database queries, into system commands, into its page
templates. Making the server fetch a web address of my choosing. Being redirected to a
site of my choosing. Uploading a file it should refuse.

#### Can I make a request on your behalf without you knowing?

Whether an anti-forgery token is actually required or just present. Whether a request
from a hostile website is accepted. And whether something that merely *reads* data —
a plain link — can actually change it.

#### What is it telling the world for free?

Missing protective headers. Cookies without their safety flags. Sharing rules that are
too generous. Personal data in the page. Server version numbers and configuration left
on display.

### Two things it is careful about

**A finding is a fact, not a row.** One missing header on two hundred pages is **one**
finding, not two hundred. Before this was fixed, one scan reported 173 rows that held
17 actual facts.

**Every finding carries its own proof.** Not a severity badge and a paragraph of advice,
but the request that was sent and the answer that came back, so you can verify it or
dismiss it yourself.

---

## 8. Business rules: the thing nothing else can catch

This is the gap in every automated testing tool, and it is worth understanding.

Imagine an invoice. The fuel surcharge should be calculated on the **net** amount. Your
application calculates it on the **gross**.

Now think about what an automated tool could possibly notice. No field is empty. No
error appears. The arithmetic on the screen is internally consistent — the total really
is the sum of the lines. The page loads quickly, works on a phone, and is accessible.

Every automated check passes. The invoice is wrong. Your customer is overcharged every
month.

Nothing can find this by looking, because **the rule exists only in your head**. So
QA NXT asks you to write it down, in a plain text file:

```
rule fuel-surcharge
  on /invoices/new
  the fuel surcharge equals 12% of the net total
```

It then builds a test for each rule and checks it against the live screen.

```mermaid
flowchart LR
    A["You write the rule<br/>in plain text"] --> B["It builds one<br/>test per rule"]
    B --> C["Reads the real numbers<br/>off the real screen"]
    C --> D{"Do they match<br/>the rule?"}
    D -->|No| E["A defect, with the<br/>numbers it read"]
    D -->|Yes| F["Passed"]

    style A fill:#1a4d8b,color:#fff
    style E fill:#8b1a1a,color:#fff
```

There are two kinds of rule: one about the numbers a screen shows, and one about what a
submission must be **refused**. The second actually sends the request, because the thing
being disbelieved is the form's own claim that it will not let you.

**One hard-won warning, which is in the product's documentation.** Always pair a rule that
expects a refusal with one that expects acceptance. On a real test, a "this must be
refused" rule passed — and it passed because the account being used had no permission to
submit to that endpoint at all. *Every* submission was refused, whatever it contained.
Only the paired rule, the one that expected success, exposed it.

The rules are read and evaluated by a purpose-built parser. They are never executed as
code, so a rules file cannot do anything other than describe a rule.

---

## 9. The autonomous agent

You can hand the entire loop to the agent: explore, plan, generate, run, analyse, report.

It has exactly one restriction, and it is the whole design:

> **It proposes. It has no authority to change anything.**

It shows you its plan before writing a single test. It works inside limits you set — how
many tests, how long, how much to spend. And when it finishes it writes up what it found
**together with what it could not establish**, which is the part that makes the report
worth reading.

---

## 10. What it will not do

A tool is only trustworthy if its limits are published. These are stated in the product's
own documentation, not extracted from it by a critic.

| | |
| --- | --- |
| **Read your database** | It sees what a user sees. Checks needing data at rest are handed to a person. |
| **Test what it cannot reach** | A screen behind a payment, a hardware token or a CAPTCHA stays unmapped, and is reported as unmapped. |
| **Judge whether a design is good** | It reports structural usability observations. Taste is not a test. |
| **Know your business rules** | Unless you write them down. See section 8. |
| **Change anything without asking** | Every repair is a suggestion in a queue. |
| **Scan without authorisation** | See section 7. |

---

## 11. How we know any of this is true

A testing product that cannot be tested is a sales pitch. So this one is measured, and
the measurements are published with their failures intact.

### It is tested against applications built to defeat it

Five test applications, deliberately different from each other:

| | |
| --- | --- |
| A **clinical scheduler** | Built entirely in the browser, the modern style |
| A **permit register** | Deliberately old-fashioned: no anti-forgery tokens, links that change data |
| An **order API** | No screens at all, just endpoints |
| A **freight platform** | Large: around 120 screens across 13 business areas |
| A **university registry** | A mix of server-rendered pages and an API behind them |

Each has known bugs planted in it, written down in advance. The product is run against
them and scored on how many it finds.

### The number that actually matters

On the first four applications, the bugs and the checks that find them grew up together.
That makes a high score meaningless — of course it finds them.

So the fifth was built backwards. Eleven bugs were chosen by walking an industry list of
the ten most common categories of web security flaw, written down **before a single line
of the application existed**, and only then implemented.

**It finds 10 of those 11.**

All ten of the security flaws are found. The one it misses is named, with its reason: it needs
a business rules file, which is section 8 working exactly as described.

For honest comparison: against the test lab whose flaws were written alongside the checks,
the score is 34 of 34. The gap between those two numbers is the single most useful fact in
this document.

### The score went down before it went up

It started at 5 of 11. Getting to 10 meant fixing six misses, and those six split in a way
worth knowing:

```mermaid
flowchart TD
    A["6 missed bugs"] --> B["5 were real gaps<br/>in the product"]
    A --> C["3 were mistakes in<br/>the test itself"]
    B --> D["Fixed"]
    C --> E["All three made the<br/>product look <i>worse</i><br/>than it was"]

    style A fill:#8b1a1a,color:#fff
    style B fill:#b8860b,color:#fff
    style C fill:#1a4d8b,color:#fff
```

Two bugs are in both groups, which is why the numbers add to more than six.

The most stubborn one took three fixes in a row, each revealing the next. The tool explored as
only one kind of user, so a manager-only screen was invisible. Teaching it to explore as several
users made it pick two accounts of the *same* kind, who of course saw the same menu. And once it
finally saw the manager's screen, the check that should have used it was still asking the wrong
question: whether two people could *look* at a page, when the flaw was about what one of them
could *do*.

Half the misses were faults in the measuring, not the thing being measured. That is the
lesson the product's own rule now encodes: **check each individual result against the
evidence behind it before quoting a total.**

Along the way the headline figure moved 5, then 3, then 5, then 6, then 8, then 9, then 10 —
and once, briefly, to **zero**, when a code change made every single check crash while every
automated test stayed green. Each of those swings was a fault found in the measuring
apparatus. All of them are written up, with the arithmetic, in the project's records.

### And it is tested on itself

- **761 checks** of the product's own behaviour, 0 failing, with 10 honest abstentions
- Around **3,500 automated tests** across the control plane, the browser worker, the
  security engine and the console
- Every test suite checked by **deliberately breaking the thing it tests** and confirming
  the test notices. A test that passes whether or not the code works is worse than no test,
  and this product has found several of its own.

**112 defects in the product itself** have been found this way and written up, each with
the evidence that established it. Some of them were embarrassing. They are all published.

---

## In one paragraph

QA NXT explores a web application the way a person would, builds a map of it, writes
hundreds of tests across 26 categories from that map, runs them in a real browser, keeps
the evidence, and tells you whether each one passed, failed, or could not be checked. On
top of that it runs 36 security checks — but only once somebody has authorised it in
writing. It needs no AI service and makes no external calls to one. When a test breaks
because your application moved, it suggests a repair and waits for you to approve it.
When it cannot establish something, it says so instead of showing you a green tick. And
the one class of bug no tool can find by looking — a rule that lives only in your head —
it will check as soon as you write the rule down.
