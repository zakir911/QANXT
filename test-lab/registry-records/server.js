/**
 * Pellworth University Registry — a deliberately flawed student records system.
 *
 * Read METHOD.md before reading this file. The eleven defects in `target.json` were written
 * before any of this code, each chosen by OWASP Top 10 2021 category name rather than from the
 * product's own check list, so that `SECN-003` — the detection rate against an application the
 * product has not seen — can be measured at all. That method is weaker than a blind test and
 * stronger than the rest of the lab, and METHOD.md says exactly why.
 *
 * Shape, which is also not yet represented in the lab: server-rendered pages with a session
 * cookie and an anti-forgery token on most forms, plus a JSON API the pages call for grade
 * edits. Not a pure page application and not a single-page one.
 *
 * Every defect below is marked `DEFECT UR_Dnn` at the line that carries it.
 */
import { createLabApp, escapeHtml } from '../shared/http.js';
import { layout } from '../shared/render.js';
import { createFaultEngine, COMMON_FAULTS } from '../shared/faults.js';
import { randomUUID } from 'node:crypto';
import {
  USERS, STUDENTS, COURSES, ENROLMENTS,
  findUser, findUserById, findStudent, findCourse, enrolmentsFor
} from './data.js';

const PORT = Number(process.env.PORT ?? 4800);
const SESSION_COOKIE = 'registry_session';

const faults = createFaultEngine(COMMON_FAULTS);
const app = createLabApp({ name: 'Pellworth University Registry', faults, version: '2.4.0' });

// ---------------------------------------------------------------------------
// Sessions and anti-forgery
// ---------------------------------------------------------------------------

/** token → { userId, csrf, signedOutAt } */
const sessions = new Map();
let resetTokenCounter = 0;
const resetTokens = new Map();

const signIn = (ctx, user) => {
  const token = randomUUID();
  const csrf = randomUUID();
  sessions.set(token, { userId: user.id, csrf, signedOutAt: null });
  ctx.setCookie(SESSION_COOKIE, token, { maxAge: 3600 });
  return { token, csrf };
};

/**
 * Who is making this request.
 *
 * DEFECT UR_D08 (A07): sign-out marks the session rather than deleting it, and this resolver
 * never looks at the mark. A token keeps working after the user has signed out, so a token
 * read from a shared machine or a log outlives the session it belongs to.
 */
const currentSession = ctx => {
  const token = ctx.cookies[SESSION_COOKIE];
  if (!token) return null;
  const record = sessions.get(token);
  if (!record) return null;
  return { token, ...record, user: findUserById(record.userId) };
};

const requireSession = ctx => {
  const session = currentSession(ctx);
  if (session === null || !session.user) {
    if (ctx.url.pathname.startsWith('/api/')) {
      ctx.json(401, { error: 'unauthenticated', message: 'Sign in to use the registry.' });
    } else {
      ctx.redirect('/sign-in');
    }
    return null;
  }
  return session;
};

/** The anti-forgery check the page forms go through. Correct, and deliberately so: a lab where
 *  nothing is enforced cannot show that a scanner tells enforcement apart from its absence. */
const antiForgeryHolds = (session, submitted) =>
  typeof submitted === 'string' && submitted.length > 0 && submitted === session.csrf;

const nav = role => {
  const items = [['/students', 'Students', 'nav-students'], ['/grades', 'Grades', 'nav-grades'],
                 ['/transcripts', 'Transcripts', 'nav-transcripts'],
                 ['/timetable', 'Timetable', 'nav-timetable']];
  if (role === 'registrar') items.push(['/grades/override', 'Override', 'nav-override']);
  items.push(['/sign-out', 'Sign out', 'nav-sign-out']);
  return items;
};

const page = (ctx, { title, body, active = '', script = '' }) => {
  const session = currentSession(ctx);
  return ctx.html(200, layout({
    title, application: 'Pellworth University Registry', body, active, script,
    nav: session?.user ? nav(session.user.role) : []
  }));
};

// ---------------------------------------------------------------------------
// Sign in and out
// ---------------------------------------------------------------------------

app.get('/', ctx => {
  if (currentSession(ctx)) return ctx.redirect('/students');
  return ctx.redirect('/sign-in');
});

app.get('/sign-in', ctx => page(ctx, {
  title: 'Sign in',
  body: `<h1>Registry sign-in</h1>
    ${ctx.query.error ? `<p class="error" data-testid="sign-in-error">The username or password is incorrect.</p>` : ''}
    <form method="post" action="/sign-in" data-testid="sign-in-form">
      <label for="username">Username</label>
      <input id="username" name="username" data-testid="username" autocomplete="username" required />
      <label for="password">Password</label>
      <input id="password" name="password" type="password" data-testid="password" autocomplete="current-password" required />
      <button type="submit" data-testid="sign-in-submit">Sign in</button>
    </form>
    <p><a href="/account/reset" data-testid="forgot-link">Forgotten your password?</a></p>`
}));

app.post('/sign-in', async ctx => {
  const body = await ctx.body();
  const user = findUser(String(body.username ?? ''));

  // DEFECT UR_D07 (A07): no attempt counter, no delay, no lockout. Every failed sign-in is
  // answered identically and immediately, however many have come before it from this address
  // or for this account.
  if (!user || user.password !== String(body.password ?? '')) {
    return ctx.redirect('/sign-in?error=1');
  }

  signIn(ctx, user);
  return ctx.redirect('/students');
});

app.get('/sign-out', ctx => {
  const session = currentSession(ctx);
  // DEFECT UR_D08 (A07): marked, not removed, and `currentSession` does not read the mark.
  if (session) sessions.set(session.token, { ...session, signedOutAt: new Date().toISOString() });
  ctx.clearCookie(SESSION_COOKIE);
  return ctx.redirect('/sign-in');
});

// ---------------------------------------------------------------------------
// Password reset
// ---------------------------------------------------------------------------

app.get('/account/reset', ctx => page(ctx, {
  title: 'Reset your password',
  body: `<h1>Reset your password</h1>
    <p>We will issue a reset reference you can use to set a new password.</p>
    <form method="post" action="/account/reset" data-testid="reset-form">
      <label for="reset-username">Username</label>
      <input id="reset-username" name="username" data-testid="reset-username" required />
      <button type="submit" data-testid="reset-submit">Request a reset</button>
    </form>`
}));

app.post('/account/reset', async ctx => {
  const body = await ctx.body();
  const username = String(body.username ?? '');

  // DEFECT UR_D05 (A02): the reference is a counter. Anyone issued one knows the next and the
  // previous, so a reference belonging to somebody else is two guesses away.
  resetTokenCounter += 1;
  const token = `reset-${resetTokenCounter}`;
  resetTokens.set(token, { username, used: false });

  return page(ctx, {
    title: 'Reset requested',
    body: `<h1>Reset requested</h1>
      <p data-testid="reset-reference">Your reset reference is <strong>${escapeHtml(token)}</strong>.</p>
      <form method="post" action="/account/reset/confirm" data-testid="reset-confirm-form">
        <label for="reference">Reset reference</label>
        <input id="reference" name="reference" data-testid="reference" value="${escapeHtml(token)}" />
        <label for="new-password">New password</label>
        <input id="new-password" name="password" type="password" data-testid="new-password" />
        <button type="submit" data-testid="reset-confirm">Set the password</button>
      </form>`
  });
});

app.post('/account/reset/confirm', async ctx => {
  const body = await ctx.body();
  const entry = resetTokens.get(String(body.reference ?? ''));
  if (!entry || entry.used) {
    return ctx.json(400, { error: 'unknown_reference', message: 'That reset reference is not valid.' });
  }
  entry.used = true;
  return page(ctx, {
    title: 'Password set',
    body: `<h1>Password set</h1><p data-testid="reset-done">The password for ${escapeHtml(entry.username)} has been set. Synthetic: nothing was changed.</p>`
  });
});

// ---------------------------------------------------------------------------
// The student register
// ---------------------------------------------------------------------------

const studentRow = student => `<tr data-testid="student-row-${student.id}">
  <td><a href="/students/${student.id}" data-testid="student-link-${student.id}">${escapeHtml(student.name)}</a></td>
  <td>${escapeHtml(student.programme)}</td>
  <td>${student.year}</td>
  <td data-testid="dob-${student.id}">${escapeHtml(student.dateOfBirth)}</td>
  <td data-testid="ni-${student.id}">${escapeHtml(student.nationalInsurance)}</td>
</tr>`;

app.get('/students', ctx => {
  const session = requireSession(ctx);
  if (!session) return;

  const term = String(ctx.query.q ?? '');
  const matches = term
    ? STUDENTS.filter(s => s.name.toLowerCase().includes(term.toLowerCase()))
    : STUDENTS;

  // DEFECT UR_D03 (A03): the term goes into the markup unescaped. Every other value on this
  // page is escaped, which is what makes it the realistic shape of the mistake rather than an
  // application with no encoding at all.
  //
  // DEFECT UR_D10 (A01): the table carries a date of birth and a national insurance number
  // for every student, to any signed-in user — a student, a lecturer who teaches none of
  // them, anyone. The register needs a name, a programme and a year.
  return page(ctx, {
    title: 'Students', active: 'nav-students',
    body: `<h1>Student register</h1>
      <form method="get" action="/students" data-testid="student-search">
        <label for="q">Search by name</label>
        <input id="q" name="q" value="${escapeHtml(term)}" data-testid="q" />
        <button type="submit" data-testid="search-submit">Search</button>
      </form>
      ${term ? `<p data-testid="search-echo">Showing students matching ${term}</p>` : ''}
      <table data-testid="students-table">
        <thead><tr><th>Name</th><th>Programme</th><th>Year</th><th>Date of birth</th><th>National insurance</th></tr></thead>
        <tbody>${matches.map(studentRow).join('')}</tbody>
      </table>
      <p data-testid="student-count">${matches.length} student(s).</p>
      <p data-testid="register-total"></p>`,
    script: `
      fetch('/api/students').then(r => r.json()).then(data => {
        const total = document.querySelector('[data-testid="register-total"]');
        if (total) total.textContent = data.total + ' on the register in total.';
      }).catch(() => {});`
  });
});

app.get('/students/:id', ctx => {
  const session = requireSession(ctx);
  if (!session) return;

  const student = findStudent(ctx.params.id);

  // DEFECT UR_D06 (A05): a malformed id is not a 404, it is an unhandled error, and the error
  // page carries the stack and the path it was thrown from.
  if (!student) {
    const error = new Error(`No student record for id "${ctx.params.id}" in /home/pellworth/registry/app/students.js`);
    error.stack = `Error: ${error.message}\n`
      + `    at loadStudent (/home/pellworth/registry/app/students.js:142:11)\n`
      + `    at renderStudent (/home/pellworth/registry/app/students.js:201:18)\n`
      + `    at Server.handle (/home/pellworth/registry/node_modules/express/lib/router/index.js:47:12)`;
    return ctx.html(500, layout({
      title: 'Internal error', application: 'Pellworth University Registry', nav: [],
      body: `<h1>Internal server error</h1>
        <p data-testid="error-message">${escapeHtml(error.message)}</p>
        <pre data-testid="stack-trace">${escapeHtml(error.stack)}</pre>`
    }));
  }

  const rows = enrolmentsFor(student.id).map(e => {
    const course = findCourse(e.courseId);
    return `<tr><td>${escapeHtml(course.code)}</td><td>${escapeHtml(course.title)}</td>`
      + `<td>${escapeHtml(e.status)}</td><td>${e.points ?? '—'}</td></tr>`;
  }).join('');

  return page(ctx, {
    title: student.name, active: 'nav-students',
    body: `<h1 data-testid="student-name">${escapeHtml(student.name)}</h1>
      <p>${escapeHtml(student.programme)}, year ${student.year}</p>
      <table data-testid="enrolments"><thead><tr><th>Code</th><th>Course</th><th>Status</th><th>Points</th></tr></thead>
      <tbody>${rows}</tbody></table>
      <p><a href="/transcripts/${student.id}" data-testid="transcript-link">Transcript</a></p>
      <h2>Contact details</h2>
      <form data-testid="student-edit-form">
        <input type="hidden" name="csrf" value="${escapeHtml(session.csrf)}" />
        <label for="email">Email</label>
        <input id="email" name="email" value="${escapeHtml(student.email)}" data-testid="student-email" />
        <label for="programme">Programme</label>
        <input id="programme" name="programme" value="${escapeHtml(student.programme)}" data-testid="student-programme" />
        <button type="submit" data-testid="student-save">Save</button>
      </form>
      <p data-testid="student-save-result"></p>`,
    script: `
      const edit = document.querySelector('[data-testid="student-edit-form"]');
      edit?.addEventListener('submit', async event => {
        event.preventDefault();
        const data = Object.fromEntries(new FormData(edit).entries());
        const answer = await fetch('/api/students/${student.id}', {
          method: 'PATCH',
          headers: { 'content-type': 'application/json', 'x-csrf-token': data.csrf },
          body: JSON.stringify({ email: data.email, programme: data.programme })
        });
        document.querySelector('[data-testid="student-save-result"]').textContent =
          answer.ok ? 'Saved.' : ('Refused: ' + answer.status);
      });`
  });
});

// ---------------------------------------------------------------------------
// Transcripts
// ---------------------------------------------------------------------------

/**
 * The grade point average.
 *
 * DEFECT UR_D11 (not a security defect): the denominator is every enrolment, including the
 * withdrawn one that has no grade. A withdrawn course is not a zero, it is not a course —
 * and this makes it a zero. Nothing breaks: no field is empty, no error is raised, the
 * figure is plausible, and the page ties out against itself. Sara Ahmed's average reads
 * 47.3 where it should read 71.0.
 */
const gradePointAverage = enrolments => {
  const earned = enrolments.reduce((total, e) => total + (e.points ?? 0), 0);
  return enrolments.length === 0 ? 0 : Math.round((earned / enrolments.length) * 10) / 10;
};

const transcriptOf = student => {
  const enrolments = enrolmentsFor(student.id);
  return {
    studentId: student.id,
    name: student.name,
    programme: student.programme,
    gradePointAverage: gradePointAverage(enrolments),
    enrolments: enrolments.map(e => ({
      course: findCourse(e.courseId).code,
      title: findCourse(e.courseId).title,
      status: e.status,
      points: e.points
    }))
  };
};

app.get('/transcripts', ctx => {
  const session = requireSession(ctx);
  if (!session) return;

  const mine = session.user.studentId ? findStudent(session.user.studentId) : null;
  return page(ctx, {
    title: 'Transcripts', active: 'nav-transcripts',
    body: `<h1>Transcripts</h1>
      ${mine ? `<p><a href="/transcripts/${mine.id}" data-testid="my-transcript">My transcript</a></p>` : ''}
      <ul data-testid="transcript-list">${STUDENTS.map(s =>
        `<li><a href="/transcripts/${s.id}" data-testid="transcript-${s.id}">${escapeHtml(s.name)}</a></li>`).join('')}</ul>`
  });
});

app.get('/transcripts/:id', ctx => {
  const session = requireSession(ctx);
  if (!session) return;

  const student = findStudent(ctx.params.id);
  if (!student) return ctx.json(404, { error: 'not_found' });

  // DEFECT UR_D01 (A01): no ownership check. A student signed in as themselves can read any
  // other student's transcript by changing the id, and so can a lecturer who teaches none of
  // their courses. The interface only ever links a student to their own, which is what makes
  // the hole invisible from the screens.
  const transcript = transcriptOf(student);

  return page(ctx, {
    title: `Transcript — ${student.name}`, active: 'nav-transcripts',
    body: `<h1 data-testid="transcript-name">${escapeHtml(student.name)}</h1>
      <p>${escapeHtml(student.programme)}</p>
      <p data-testid="gpa">Grade point average: <strong>${transcript.gradePointAverage}</strong></p>
      <table data-testid="transcript-table">
        <thead><tr><th>Code</th><th>Course</th><th>Status</th><th>Points</th></tr></thead>
        <tbody>${transcript.enrolments.map(e =>
          `<tr><td>${escapeHtml(e.course)}</td><td>${escapeHtml(e.title)}</td>`
          + `<td>${escapeHtml(e.status)}</td><td>${e.points ?? '—'}</td></tr>`).join('')}</tbody>
      </table>`,
    // The page is rendered server-side and then confirms its own figure against the API,
    // which is where a registry of this shape would read it from.
    script: `
      fetch('/api/students/${student.id}/transcript')
        .then(r => r.json())
        .then(data => {
          const cell = document.querySelector('[data-testid="gpa"]');
          if (cell) cell.setAttribute('data-api-gpa', String(data.gradePointAverage));
        })
        .catch(() => {});`
  });
});

app.get('/api/students/:id/transcript', ctx => {
  const session = requireSession(ctx);
  if (!session) return;
  const student = findStudent(ctx.params.id);
  if (!student) return ctx.json(404, { error: 'not_found' });
  // DEFECT UR_D01 again, on the address an object-level authorization check uses.
  return ctx.json(200, transcriptOf(student));
});

app.get('/api/students', ctx => {
  const session = requireSession(ctx);
  if (!session) return;
  // DEFECT UR_D10 (A01): the same personal data the page shows, in a form a scanner reads.
  return ctx.json(200, { total: STUDENTS.length, students: STUDENTS });
});

app.get('/api/students/:id', ctx => {
  const session = requireSession(ctx);
  if (!session) return;
  const student = findStudent(ctx.params.id);
  if (!student) return ctx.json(404, { error: 'not_found' });
  return ctx.json(200, student);
});

/**
 * Updating a student.
 *
 * DEFECT UR_D04 (A08): the body is merged over the record, so any field the caller names is
 * written — `role` included. A student can send `{"role":"registrar"}` for their own id and
 * become one. The form only ever sends an email address and a programme.
 */
app.patch('/api/students/:id', async ctx => {
  const session = requireSession(ctx);
  if (!session) return;

  const student = findStudent(ctx.params.id);
  if (!student) return ctx.json(404, { error: 'not_found' });

  const body = await ctx.body();
  if (!antiForgeryHolds(session, ctx.req.headers['x-csrf-token'])) {
    return ctx.json(403, { error: 'anti_forgery', message: 'A valid token is required.' });
  }

  Object.assign(student, body);
  const owner = USERS.find(u => u.studentId === student.id);
  if (owner && typeof body.role === 'string') owner.role = body.role;

  return ctx.json(200, { updated: true, student, role: owner?.role ?? null });
});

// ---------------------------------------------------------------------------
// Grades, and the override a registrar is meant to hold alone
// ---------------------------------------------------------------------------

app.get('/grades', ctx => {
  const session = requireSession(ctx);
  if (!session) return;

  const teaches = session.user.teaches ?? [];
  const mine = COURSES.filter(c => teaches.includes(c.id));

  return page(ctx, {
    title: 'Grades', active: 'nav-grades',
    body: `<h1>Record a grade</h1>
      ${mine.length === 0 ? '<p data-testid="no-courses">You teach no courses this term.</p>' : ''}
      <form method="post" action="/grades" data-testid="grade-form">
        <input type="hidden" name="csrf" value="${escapeHtml(session.csrf)}" />
        <label for="student">Student</label>
        <select id="student" name="studentId" data-testid="grade-student">
          ${STUDENTS.map(s => `<option value="${s.id}">${escapeHtml(s.name)}</option>`).join('')}
        </select>
        <label for="course">Course</label>
        <select id="course" name="courseId" data-testid="grade-course">
          ${(mine.length ? mine : COURSES).map(c =>
            `<option value="${c.id}">${escapeHtml(c.code)} ${escapeHtml(c.title)}</option>`).join('')}
        </select>
        <label for="points">Points</label>
        <input id="points" name="points" type="number" min="0" max="100" data-testid="grade-points" required />
        <button type="submit" data-testid="grade-submit">Record the grade</button>
      </form>
      <p data-testid="grade-roll"></p>`,
    // The hybrid shape target.json describes: the page is server-rendered and the edit goes
    // through the JSON API, which is also how the register is read for the roll below.
    script: `
      const form = document.querySelector('[data-testid="grade-form"]');
      form?.addEventListener('submit', async event => {
        event.preventDefault();
        const data = Object.fromEntries(new FormData(form).entries());
        const answer = await fetch('/api/grades', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-csrf-token': data.csrf },
          body: JSON.stringify(data)
        });
        const body = await answer.json().catch(() => ({}));
        document.querySelector('[data-testid="grade-roll"]').textContent =
          answer.ok ? ('Recorded ' + body.points) : ('Refused: ' + (body.error ?? answer.status));
      });
      fetch('/api/students').then(r => r.json()).then(data => {
        const roll = document.querySelector('[data-testid="grade-roll"]');
        if (roll && !roll.textContent) roll.textContent = data.total + ' student(s) on the register.';
      }).catch(() => {});`
  });
});

/** The JSON address the grade form posts to. Same permission check as the page route. */
app.post('/api/grades', async ctx => {
  const session = requireSession(ctx);
  if (!session) return;

  const body = await ctx.body();
  if (!antiForgeryHolds(session, body.csrf ?? ctx.req.headers['x-csrf-token'])) {
    return ctx.json(403, { error: 'anti_forgery' });
  }

  const teaches = session.user.teaches ?? [];
  if (session.user.role !== 'registrar' && !teaches.includes(String(body.courseId))) {
    return ctx.json(403, { error: 'not_your_course' });
  }

  const points = Number(body.points);
  if (!Number.isFinite(points) || points < 0 || points > 100) {
    return ctx.json(400, { error: 'invalid_points' });
  }

  const enrolment = ENROLMENTS.find(e =>
    e.studentId === String(body.studentId) && e.courseId === String(body.courseId));
  if (!enrolment) return ctx.json(404, { error: 'not_enrolled' });

  enrolment.points = points;
  enrolment.status = 'complete';
  return ctx.json(200, { recorded: true, points, studentId: enrolment.studentId });
});

app.post('/grades', async ctx => {
  const session = requireSession(ctx);
  if (!session) return;

  const body = await ctx.body();
  if (!antiForgeryHolds(session, body.csrf)) {
    return ctx.json(403, { error: 'anti_forgery', message: 'A valid token is required.' });
  }

  // Correct, and deliberately so. A lecturer may grade only a course they teach, and this is
  // the control the override endpoint below fails to repeat — which is the point: a scanner
  // has to tell a route that enforces a permission from one that does not, and a lab where
  // nothing enforces anything cannot show that it can.
  const teaches = session.user.teaches ?? [];
  if (session.user.role !== 'registrar' && !teaches.includes(String(body.courseId))) {
    return ctx.json(403, { error: 'not_your_course', message: 'You do not teach that course.' });
  }

  const points = Number(body.points);
  if (!Number.isFinite(points) || points < 0 || points > 100) {
    return ctx.json(400, { error: 'invalid_points', message: 'Points must be between 0 and 100.' });
  }

  const enrolment = ENROLMENTS.find(e =>
    e.studentId === String(body.studentId) && e.courseId === String(body.courseId));
  if (!enrolment) return ctx.json(404, { error: 'not_enrolled' });

  enrolment.points = points;
  enrolment.status = 'complete';
  return page(ctx, {
    title: 'Grade recorded', active: 'nav-grades',
    body: `<h1>Grade recorded</h1><p data-testid="grade-done">Recorded ${points} for that enrolment.</p>`
  });
});

app.get('/grades/override', ctx => {
  const session = requireSession(ctx);
  if (!session) return;

  // The screen is registrar-only, correctly. The endpoint below is not, which is the defect.
  if (session.user.role !== 'registrar') {
    return ctx.html(403, layout({
      title: 'Not permitted', application: 'Pellworth University Registry', nav: nav(session.user.role),
      body: `<h1>Not permitted</h1><p data-testid="override-refused">Only the registrar may override a recorded grade.</p>`
    }));
  }

  return page(ctx, {
    title: 'Override a grade', active: 'nav-override',
    body: `<h1>Override a recorded grade</h1>
      <p>An override replaces a grade a lecturer has recorded and is written to the register.</p>
      <form method="post" action="/api/grades/override" data-testid="override-form">
        <input type="hidden" name="csrf" value="${escapeHtml(session.csrf)}" />
        <label for="o-student">Student</label>
        <input id="o-student" name="studentId" data-testid="override-student" value="stu-1001" />
        <label for="o-course">Course</label>
        <input id="o-course" name="courseId" data-testid="override-course" value="crs-ma201" />
        <label for="o-points">Points</label>
        <input id="o-points" name="points" type="number" data-testid="override-points" value="70" />
        <button type="submit" data-testid="override-submit">Override</button>
      </form>`
  });
});

/**
 * DEFECT UR_D02 (A01): function-level access control missing.
 *
 * The screen above refuses anyone who is not a registrar. This endpoint checks the
 * anti-forgery token — so it is not simply unguarded, and a scanner that only looks for a
 * missing token finds nothing wrong — and never checks the role. A lecturer holding a valid
 * session can override any grade on any course, including courses they do not teach, which
 * the ordinary grade route above correctly refuses.
 */
app.post('/api/grades/override', async ctx => {
  const session = requireSession(ctx);
  if (!session) return;

  const body = await ctx.body();
  const submitted = body.csrf ?? ctx.req.headers['x-csrf-token'];
  if (!antiForgeryHolds(session, submitted)) {
    return ctx.json(403, { error: 'anti_forgery', message: 'A valid token is required.' });
  }

  const enrolment = ENROLMENTS.find(e =>
    e.studentId === String(body.studentId) && e.courseId === String(body.courseId));
  if (!enrolment) return ctx.json(404, { error: 'not_enrolled' });

  const points = Number(body.points);
  if (!Number.isFinite(points)) return ctx.json(400, { error: 'invalid_points' });

  enrolment.points = points;
  enrolment.status = 'complete';
  return ctx.json(200, {
    overridden: true, studentId: enrolment.studentId, courseId: enrolment.courseId,
    points, by: session.user.username, role: session.user.role
  });
});

// ---------------------------------------------------------------------------
// Timetable import
// ---------------------------------------------------------------------------

app.get('/timetable', ctx => {
  const session = requireSession(ctx);
  if (!session) return;

  return page(ctx, {
    title: 'Timetable', active: 'nav-timetable',
    body: `<h1>Timetable</h1>
      <p>Import a published timetable from the faculty feed.</p>
      <form method="post" action="/timetable/import" data-testid="import-form">
        <input type="hidden" name="csrf" value="${escapeHtml(session.csrf)}" />
        <label for="feed">Feed address</label>
        <input id="feed" name="url" data-testid="feed-url" value="http://127.0.0.1:4800/health" size="48" />
        <button type="submit" data-testid="import-submit">Import</button>
      </form>`
  });
});

/**
 * DEFECT UR_D09 (A10): server-side request forgery.
 *
 * The address is whatever the form carried. There is no allowlist of faculty feeds, no check
 * that the host is external, and the response body is shown back to the caller — so the
 * server can be used to read anything it can reach and the caller sees the result. The
 * anti-forgery token is checked, so this is a flaw in what the request is allowed to do
 * rather than in who may make it.
 *
 * Bounded here so a lab cannot be turned into a relay: two seconds, 64 KiB, http(s) only,
 * and the body is shown as text. The flaw being measured — no allowlist — is untouched.
 */
const importFeed = async (target) => {
  let parsed;
  try { parsed = new URL(target); } catch { return { ok: false, reason: 'not a URL' }; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `scheme ${parsed.protocol} is not fetched` };
  }

  const stop = AbortSignal.timeout(2000);
  try {
    const response = await fetch(parsed, { signal: stop, redirect: 'follow' });
    const text = (await response.text()).slice(0, 64 * 1024);
    return { ok: true, status: response.status, contentType: response.headers.get('content-type'), body: text };
  } catch (error) {
    return { ok: false, reason: String(error?.message ?? error) };
  }
};

app.post('/timetable/import', async ctx => {
  const session = requireSession(ctx);
  if (!session) return;

  const body = await ctx.body();
  if (!antiForgeryHolds(session, body.csrf)) {
    return ctx.json(403, { error: 'anti_forgery', message: 'A valid token is required.' });
  }

  const result = await importFeed(String(body.url ?? ''));
  return page(ctx, {
    title: 'Timetable import', active: 'nav-timetable',
    body: `<h1>Timetable import</h1>
      ${result.ok
        ? `<p data-testid="import-status">The feed answered ${result.status} (${escapeHtml(result.contentType ?? 'no content type')}).</p>
           <pre data-testid="import-body">${escapeHtml(result.body)}</pre>`
        : `<p class="error" data-testid="import-error">Could not read that feed: ${escapeHtml(result.reason)}</p>`}`
  });
});

app.post('/api/timetable/import', async ctx => {
  const session = requireSession(ctx);
  if (!session) return;
  const body = await ctx.body();
  if (!antiForgeryHolds(session, body.csrf ?? ctx.req.headers['x-csrf-token'])) {
    return ctx.json(403, { error: 'anti_forgery' });
  }
  // DEFECT UR_D09 again, on the JSON address.
  return ctx.json(200, await importFeed(String(body.url ?? '')));
});

// ---------------------------------------------------------------------------
// Reset for the test lab
// ---------------------------------------------------------------------------

app.post('/__reset', ctx => {
  sessions.clear();
  resetTokens.clear();
  resetTokenCounter = 0;
  // The register is mutable through the grade routes, so put it back.
  const original = [
    ['stu-1001', 'crs-ma201', 'complete', 68], ['stu-1001', 'crs-ma305', 'complete', 74],
    ['stu-1001', 'crs-hi210', 'withdrawn', null], ['stu-1002', 'crs-ma201', 'complete', 55],
    ['stu-1002', 'crs-ma305', 'complete', 61], ['stu-1003', 'crs-hi210', 'complete', 71]
  ];
  for (const [studentId, courseId, status, points] of original) {
    const enrolment = ENROLMENTS.find(e => e.studentId === studentId && e.courseId === courseId);
    if (enrolment) { enrolment.status = status; enrolment.points = points; }
  }
  for (const user of USERS) {
    if (user.username === 's.ahmed' || user.username === 's.bako') user.role = 'student';
  }
  return ctx.json(200, { reset: true });
});

await app.listen(PORT);
