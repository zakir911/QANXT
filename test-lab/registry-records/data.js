/**
 * Pellworth University Registry — synthetic records.
 *
 * Nothing here is real, and the national insurance numbers need a word of explanation because
 * the first attempt got it wrong in a way that invalidated the measurement.
 *
 * They were `QQ123456C` and the like — chosen so that no string here could be a real number,
 * since `Q` is not an issued prefix letter. The product's personal-data check validates the
 * actual format rules, correctly excludes `Q`, and so ignored them; the planted defect was
 * undetectable by a check behaving properly, and the run recorded a miss that was the
 * fixture's fault rather than the product's.
 *
 * So the format is now valid and the numbers are still synthetic: `AB` is an issued prefix,
 * the digits are made up, and nothing here corresponds to a person. A lab that plants data a
 * correct check must ignore cannot measure that check at all.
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
    dateOfBirth: '2004-03-11', nationalInsurance: 'AB123456C', email: 's.ahmed@pellworth.test'
  },
  {
    id: 'stu-1002', name: 'Tunde Bako', programme: 'BSc Mathematics', year: 2,
    dateOfBirth: '2003-11-27', nationalInsurance: 'AB654321B', email: 's.bako@pellworth.test'
  },
  {
    id: 'stu-1003', name: 'Priya Raghunathan', programme: 'BA History', year: 3,
    dateOfBirth: '2002-07-02', nationalInsurance: 'AB778899A', email: 'p.raghunathan@pellworth.test'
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
