/**
 * Pellworth University Registry — synthetic records.
 *
 * Nothing here is real. The national insurance numbers follow the UK format so that a check
 * looking for personal data in a response has something shaped like the thing it is looking
 * for; they are invalid by construction (the prefixes used are not issued).
 */

export const USERS = [
  { id: 'u-ahmed',   username: 's.ahmed',    password: 'Pellworth!2026', role: 'student',   studentId: 'stu-1001', displayName: 'Sara Ahmed' },
  { id: 'u-bako',    username: 's.bako',     password: 'Pellworth!2026', role: 'student',   studentId: 'stu-1002', displayName: 'Tunde Bako' },
  { id: 'u-chen',    username: 'l.chen',     password: 'Pellworth!2026', role: 'lecturer',  teaches: ['crs-ma201', 'crs-ma305'], displayName: 'Dr Wei Chen' },
  { id: 'u-dlamini', username: 'r.dlamini',  password: 'Pellworth!2026', role: 'registrar', displayName: 'Nomvula Dlamini' }
];

export const STUDENTS = [
  {
    id: 'stu-1001', name: 'Sara Ahmed', programme: 'BSc Mathematics', year: 2,
    dateOfBirth: '2004-03-11', nationalInsurance: 'QQ123456C', email: 's.ahmed@pellworth.test'
  },
  {
    id: 'stu-1002', name: 'Tunde Bako', programme: 'BSc Mathematics', year: 2,
    dateOfBirth: '2003-11-27', nationalInsurance: 'QQ654321B', email: 's.bako@pellworth.test'
  },
  {
    id: 'stu-1003', name: 'Priya Raghunathan', programme: 'BA History', year: 3,
    dateOfBirth: '2002-07-02', nationalInsurance: 'QQ778899A', email: 'p.raghunathan@pellworth.test'
  }
];

export const COURSES = [
  { id: 'crs-ma201', code: 'MA201', title: 'Linear Algebra',        credits: 20 },
  { id: 'crs-ma305', code: 'MA305', title: 'Measure Theory',        credits: 20 },
  { id: 'crs-hi210', code: 'HI210', title: 'The Long Nineteenth Century', credits: 20 }
];

/**
 * Enrolments carry a status, which is what the grade point average gets wrong: a withdrawn
 * enrolment has no grade and must not count towards the average, and does.
 */
export const ENROLMENTS = [
  { studentId: 'stu-1001', courseId: 'crs-ma201', status: 'complete',  points: 68 },
  { studentId: 'stu-1001', courseId: 'crs-ma305', status: 'complete',  points: 74 },
  { studentId: 'stu-1001', courseId: 'crs-hi210', status: 'withdrawn', points: null },
  { studentId: 'stu-1002', courseId: 'crs-ma201', status: 'complete',  points: 55 },
  { studentId: 'stu-1002', courseId: 'crs-ma305', status: 'complete',  points: 61 },
  { studentId: 'stu-1003', courseId: 'crs-hi210', status: 'complete',  points: 71 }
];

export const findUser = username => USERS.find(u => u.username === username);
export const findUserById = id => USERS.find(u => u.id === id);
export const findStudent = id => STUDENTS.find(s => s.id === id);
export const findCourse = id => COURSES.find(c => c.id === id);
export const enrolmentsFor = studentId => ENROLMENTS.filter(e => e.studentId === studentId);
