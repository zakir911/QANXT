/**
 * The golden form lab's forms, declared once.
 *
 * The server renders and validates from these declarations, and the ground truth the
 * verification suite measures against is generated from them too. A lab whose ground truth
 * is a hand-maintained JSON file next to a hand-written server drifts: somebody changes a
 * rule in one and not the other, and from then on the platform is being marked against a
 * description of an application that does not exist.
 *
 * Every deliberate defect is declared on the form it lives in, with the testing categories
 * expected to catch it. A defect with no category that should catch it would be a defect
 * the lab cannot use to prove anything.
 *
 * Field `rules` are the server's rules as a person would state them. `attrs` are what the
 * HTML declares — the only part of a rule a crawler can see. Where the two differ, the
 * difference is the point: a rule that exists only on the server cannot be discovered, and
 * the platform must report it as a gap rather than invent it.
 */

const COUNTRIES = ['United Kingdom', 'United States', 'Canada', 'Germany'];
export const REGIONS = {
  'United Kingdom': ['England', 'Scotland', 'Wales', 'Northern Ireland'],
  'United States': ['California', 'New York', 'Texas'],
  Canada: ['Ontario', 'Quebec', 'British Columbia'],
  Germany: ['Bavaria', 'Berlin', 'Hamburg']
};

export const FORMS = [
  {
    id: 'simple-form', route: '/simple-form', title: 'Simple form',
    purpose: 'One required field with native browser validation.',
    native: true,
    fields: [
      { name: 'name', label: 'Your name', type: 'text', required: true, attrs: { autocomplete: 'name' } }
    ],
    submitLabel: 'Send',
    defects: []
  },
  {
    id: 'registration', route: '/registration', title: 'Create an account',
    purpose: 'Registration with a password confirmation and terms.',
    fields: [
      { name: 'fullName', label: 'Full name', type: 'text', required: true, attrs: { minlength: 2, maxlength: 60, autocomplete: 'name' } },
      { name: 'email', label: 'Email address', type: 'email', required: true, attrs: { autocomplete: 'email' } },
      { name: 'password', label: 'Password', type: 'password', required: true, attrs: { minlength: 8, autocomplete: 'new-password' } },
      { name: 'confirmPassword', label: 'Confirm password', type: 'password', required: true, attrs: { minlength: 8, autocomplete: 'new-password' } },
      { name: 'terms', label: 'I accept the terms and conditions', type: 'checkbox', required: true }
    ],
    crossRules: [
      { id: 'password-confirmation', fields: ['password', 'confirmPassword'], kind: 'equals', message: 'The passwords do not match.' }
    ],
    submitLabel: 'Create account',
    defects: [
      { id: 'FL-D01', description: 'The server accepts a confirmation that does not match the password.', detectedBy: ['crossField'], skipsRule: 'password-confirmation' }
    ]
  },
  {
    id: 'login', route: '/login', title: 'Sign in',
    purpose: 'Credential form with native validation, a generic error and lock-out after five failures.',
    native: true,
    fields: [
      { name: 'username', label: 'Username', type: 'text', required: true, attrs: { autocomplete: 'username' } },
      { name: 'password', label: 'Password', type: 'password', required: true, attrs: { autocomplete: 'current-password' } }
    ],
    submitLabel: 'Sign in',
    credentials: { username: 'demo', password: 'demo-pass' },
    // Wide background decoration the page clips, as many marketing and sign-in pages do.
    // The content is wider than a phone, but nobody can scroll to it: not a defect.
    decoration: 'clipped-overflow',
    defects: []
  },
  {
    id: 'checkout', route: '/checkout', title: 'Checkout',
    purpose: 'Order form whose submit control disables itself, so a double click places one order.',
    guardDuplicate: true,
    latencyMs: 600,
    fields: [
      { name: 'fullName', label: 'Name on order', type: 'text', required: true, attrs: { maxlength: 80, autocomplete: 'name' } },
      { name: 'email', label: 'Receipt email', type: 'email', required: true, attrs: { autocomplete: 'email' } },
      { name: 'quantity', label: 'Quantity', type: 'number', required: true, attrs: { min: 1, max: 10, step: 1 } },
      { name: 'shipping', label: 'Delivery', type: 'radio', required: true, options: ['Standard', 'Express'] },
      { name: 'giftWrap', label: 'Gift wrap', type: 'checkbox' },
      { name: 'notes', label: 'Delivery notes', type: 'textarea', attrs: { maxlength: 200 } }
    ],
    submitLabel: 'Place order',
    defects: []
  },
  {
    id: 'payment', route: '/payment', title: 'Make a payment',
    purpose: 'Card payment. Deliberately missing its anti-forgery token.',
    csrf: false,
    fields: [
      { name: 'cardholder', label: 'Cardholder name', type: 'text', required: true, attrs: { autocomplete: 'cc-name', maxlength: 60 } },
      { name: 'cardNumber', label: 'Card number', type: 'text', required: true, attrs: { pattern: '[0-9]{16}', inputmode: 'numeric', autocomplete: 'cc-number', maxlength: 16 } },
      { name: 'expiry', label: 'Expiry month', type: 'month', required: true, attrs: { min: '2026-01', max: '2036-12' } },
      { name: 'cvv', label: 'Security code', type: 'text', required: true, attrs: { pattern: '[0-9]{3,4}', inputmode: 'numeric', autocomplete: 'cc-csc', maxlength: 4 } },
      { name: 'amount', label: 'Amount', type: 'number', required: true, attrs: { min: 1, max: 5000, step: 0.01 } }
    ],
    submitLabel: 'Pay now',
    defects: [
      { id: 'FL-D10', description: 'The payment form carries no anti-forgery token.', detectedBy: ['security'] }
    ]
  },
  {
    id: 'profile', route: '/profile', title: 'Edit profile',
    purpose: 'Profile with a switch, a counted bio and optional fields.',
    fields: [
      { name: 'displayName', label: 'Display name', type: 'text', required: true, attrs: { maxlength: 40 } },
      { name: 'email', label: 'Email', type: 'email', required: true },
      { name: 'bio', label: 'Bio', type: 'textarea', attrs: { maxlength: 160 } },
      { name: 'website', label: 'Website', type: 'url' },
      { name: 'phone', label: 'Phone', type: 'tel', attrs: { pattern: '[0-9+ ]{7,15}', autocomplete: 'tel' } },
      { name: 'newsletter', label: 'Email me the newsletter', type: 'switch' }
    ],
    submitLabel: 'Save profile',
    defects: [
      { id: 'FL-D08', description: 'A display name of only spaces is accepted.', detectedBy: ['negative', 'validation'], noTrim: 'displayName' }
    ]
  },
  {
    id: 'address', route: '/address', title: 'Delivery address',
    purpose: 'Address form laid out at a fixed width, so it overflows a phone screen.',
    fixedWidth: true,
    fields: [
      { name: 'line1', label: 'Address line 1', type: 'text', required: true, attrs: { maxlength: 80, autocomplete: 'address-line1' } },
      { name: 'line2', label: 'Address line 2', type: 'text', attrs: { maxlength: 80, autocomplete: 'address-line2' } },
      { name: 'city', label: 'Town or city', type: 'text', required: true, attrs: { maxlength: 50 } },
      { name: 'postcode', label: 'Postcode', type: 'text', required: true, attrs: { pattern: '[A-Za-z0-9 ]{3,10}', autocomplete: 'postal-code' } },
      { name: 'country', label: 'Country', type: 'select', required: true, options: COUNTRIES }
    ],
    submitLabel: 'Save address',
    defects: [
      { id: 'FL-D15', description: 'The form is 900px wide and scrolls horizontally on a phone.', detectedBy: ['responsive'] }
    ]
  },
  {
    id: 'search', route: '/search', title: 'Search',
    purpose: 'A GET search whose results page reflects the query without escaping it.',
    method: 'get', action: '/search/results', csrf: false,
    fields: [
      { name: 'q', label: 'Search for', type: 'search' },
      { name: 'category', label: 'Category', type: 'select', options: ['All', 'Accounts', 'Cards', 'Loans'] }
    ],
    submitLabel: 'Search',
    defects: [
      { id: 'FL-D06', description: 'The results page writes the query into the page without escaping it (reflected markup injection).', detectedBy: ['security'] }
    ]
  },
  {
    id: 'multi-step', route: '/multi-step', title: 'Loan application',
    purpose: 'A three-step wizard. Previous clears the first step.',
    multiStep: true,
    fields: [
      { name: 'applicant', label: 'Applicant name', type: 'text', required: true, step: 1, attrs: { maxlength: 60 } },
      { name: 'email', label: 'Contact email', type: 'email', required: true, step: 1 },
      { name: 'loanAmount', label: 'Loan amount', type: 'number', required: true, step: 2, attrs: { min: 1000, max: 50000, step: 100 } },
      { name: 'termMonths', label: 'Term', type: 'select', required: true, step: 2, options: ['12', '24', '36', '48'] },
      { name: 'agree', label: 'I confirm these details are correct', type: 'checkbox', required: true, step: 3 }
    ],
    submitLabel: 'Submit application',
    defects: [
      { id: 'FL-D11', description: 'Going back from step 2 empties the fields of step 1.', detectedBy: ['multiStep'] }
    ]
  },
  {
    id: 'dynamic', route: '/dynamic', title: 'Open an account',
    purpose: 'Fields that appear with the answers that need them.',
    fields: [
      { name: 'accountType', label: 'Account type', type: 'select', required: true, options: ['Personal', 'Business'] },
      { name: 'companyName', label: 'Company name', type: 'text', required: true, attrs: { maxlength: 80 }, dependsOn: { field: 'accountType', equals: 'Business' } },
      { name: 'hasReferral', label: 'I have a referral code', type: 'checkbox' },
      { name: 'referralCode', label: 'Referral code', type: 'text', required: true, attrs: { pattern: '[A-Z0-9]{6}', maxlength: 6 }, dependsOn: { field: 'hasReferral', equals: 'on' } },
      { name: 'email', label: 'Email address', type: 'email', required: true }
    ],
    submitLabel: 'Open account',
    defects: [
      { id: 'FL-D12', description: 'The company name is shown for a business account but the server does not require it.', detectedBy: ['dynamic'], skipsConditional: 'companyName' }
    ]
  },
  {
    id: 'file-upload', route: '/file-upload', title: 'Upload a document',
    purpose: 'A file input restricted to PDF and PNG. The 1 MB limit exists only on the server, which also refuses an empty file and reads the first bytes, so a file whose content is not the type its name says is refused.',
    multipart: true,
    fields: [
      { name: 'title', label: 'Document title', type: 'text', required: true, attrs: { maxlength: 60 } },
      { name: 'document', label: 'Document', type: 'file', required: true, attrs: { accept: '.pdf,.png' }, help: 'PDF or PNG, up to 1 MB.' }
    ],
    serverOnlyRules: ['document: no larger than 1 MB', 'document: not empty', 'document: content matches its type'],
    submitLabel: 'Upload',
    defects: []
  },
  {
    // Added 2026-12-23, written here before the server handled it, to measure FUN-064.
    id: 'file-upload-loose', route: '/file-upload-loose', title: 'Upload a receipt',
    purpose: 'The same PDF or PNG restriction as the document upload, checked on the file name alone.',
    multipart: true,
    fields: [
      { name: 'reference', label: 'Receipt reference', type: 'text', required: true, attrs: { maxlength: 40 } },
      { name: 'receipt', label: 'Receipt', type: 'file', required: true, attrs: { accept: '.pdf,.png' }, help: 'PDF or PNG, up to 1 MB.' }
    ],
    serverOnlyRules: [],
    submitLabel: 'Upload receipt',
    defects: [
      { id: 'FL-D17', description: 'The receipt upload checks only the file name: an empty file, and a program named receipt.pdf, are both accepted.', detectedBy: ['validation'], trustsFileName: 'receipt' },
      // Added 2026-12-23, before the server handled it, to measure FUN-063.
      { id: 'FL-D18', description: 'The receipt upload states "up to 1 MB" and accepts a larger file.', detectedBy: ['boundary'], ignoresSizeLimit: 'receipt' }
    ]
  },
  {
    id: 'date-form', route: '/date-form', title: 'Book leave',
    purpose: 'Dates and times with declared ranges and a start-before-end rule.',
    fields: [
      { name: 'startDate', label: 'First day', type: 'date', required: true, attrs: { min: '2020-01-01', max: '2030-12-31' } },
      { name: 'endDate', label: 'Last day', type: 'date', required: true, attrs: { min: '2020-01-01', max: '2030-12-31' } },
      { name: 'startTime', label: 'Start time', type: 'time', required: true },
      { name: 'reminder', label: 'Remind me at', type: 'datetime-local' }
    ],
    crossRules: [
      { id: 'date-order', fields: ['startDate', 'endDate'], kind: 'notBefore', message: 'The last day cannot be before the first day.' }
    ],
    submitLabel: 'Book',
    defects: [
      { id: 'FL-D09', description: 'A last day before the first day is accepted.', detectedBy: ['crossField'], skipsRule: 'date-order' }
    ]
  },
  {
    id: 'dependent-dropdown', route: '/dependent-dropdown', title: 'Choose a region',
    purpose: 'The region list is rebuilt whenever the country changes.',
    dependentOptions: { parent: 'country', child: 'region', map: REGIONS },
    fields: [
      { name: 'country', label: 'Country', type: 'select', required: true, options: COUNTRIES },
      { name: 'region', label: 'Region', type: 'select', required: true, options: REGIONS['United Kingdom'] }
    ],
    submitLabel: 'Continue',
    defects: []
  },
  {
    id: 'validation', route: '/validation', title: 'Validation rules',
    purpose: 'Every declarative constraint, validated on the server with the browser told not to.',
    fields: [
      { name: 'username', label: 'Username', type: 'text', required: true, attrs: { minlength: 3, maxlength: 12, pattern: '[a-z0-9_]+' } },
      { name: 'age', label: 'Age', type: 'number', required: true, attrs: { min: 18, max: 120, step: 1 } },
      { name: 'amount', label: 'Amount', type: 'number', required: true, attrs: { min: 0.01, max: 10000, step: 0.01 } },
      { name: 'quantity', label: 'Quantity', type: 'number', required: true, attrs: { min: 1, max: 99, step: 1 } },
      { name: 'website', label: 'Website', type: 'url' },
      { name: 'phone', label: 'Phone', type: 'tel', attrs: { pattern: '[0-9+ ]{7,15}' } }
    ],
    submitLabel: 'Validate',
    defects: [
      { id: 'FL-D02', description: 'The server accepts an age of 17 though the field declares a minimum of 18.', detectedBy: ['boundary'], skipsMin: 'age' }
    ]
  },
  {
    id: 'accessibility', route: '/accessibility', title: 'Feedback',
    purpose: 'A form with an unlabelled input and an error message nothing points at.',
    a11yBroken: true,
    fields: [
      { name: 'nickname', label: null, placeholder: 'Nickname', type: 'text', required: true },
      { name: 'email', label: 'Email', type: 'email', required: true }
    ],
    submitLabel: 'Send feedback',
    defects: [
      { id: 'FL-D04', description: 'The nickname input has no label, its error is neither associated with it nor announced, and the note under the form is light grey on white (too little contrast).', detectedBy: ['accessibility'] }
    ]
  },
  {
    id: 'error-handling', route: '/error-handling', title: 'Contact support',
    purpose: 'The server crashes on long or null-like messages and shows its stack trace.',
    fields: [
      { name: 'subject', label: 'Subject', type: 'text', required: true, attrs: { maxlength: 100 } },
      { name: 'message', label: 'Message', type: 'textarea', required: true }
    ],
    submitLabel: 'Send',
    defects: [
      { id: 'FL-D05', description: 'A message over 1000 characters, or the text "null", crashes the server with HTTP 500 and a stack trace.', detectedBy: ['inputValidation', 'errorHandling'] }
    ]
  },
  {
    id: 'api-form', route: '/api-form', title: 'Request a callback',
    purpose: 'Submits JSON with fetch and renders the result in place, without navigating.',
    api: '/api/callbacks',
    fields: [
      { name: 'name', label: 'Name', type: 'text', required: true, attrs: { maxlength: 60 } },
      { name: 'phone', label: 'Phone number', type: 'tel', required: true, attrs: { pattern: '[0-9+ ]{7,15}' } },
      { name: 'when', label: 'Preferred time', type: 'select', required: true, options: ['Morning', 'Afternoon', 'Evening'] }
    ],
    submitLabel: 'Request callback',
    defects: []
  },
  {
    id: 'client-search', route: '/client-search', title: 'Find a consignment',
    purpose: 'A correct search form that changes the route and redraws its results in place, '
      + 'the way an application rendered in the browser answers a submission: no navigation, '
      + 'no confirmation banner, and the same form still on screen afterwards.',
    clientRouted: true,
    method: 'get',
    fields: [
      { name: 'reference', label: 'Reference', type: 'text', required: true, attrs: { maxlength: 24 } }
    ],
    submitLabel: 'Search',
    defects: []
  },
  {
    id: 'client-redraw', route: '/client-redraw', title: 'Book a slot',
    purpose: 'A correct form that posts with fetch and answers by redrawing the list above it: '
      + 'no navigation, no route change, no confirmation banner, and the same form still on '
      + 'screen. The new row appearing is the only thing that tells the user it worked.',
    // No `api`: declaring one makes the lab attach its own fetch-and-render handler as
    // well as this form's, so the submission went twice and showed a confirmation. The
    // endpoint it posts to is a plain route on the lab instead.
    clientRedraw: true,
    fields: [
      { name: 'who', label: 'Name', type: 'text', required: true, attrs: { maxlength: 40 } }
    ],
    submitLabel: 'Book',
    defects: []
  },
  {
    id: 'unmodelled-rule', route: '/unmodelled-rule', title: 'Raise a claim',
    purpose: 'A correct form with a rule that is nowhere in its markup: the amount may not '
      + 'exceed a ceiling the form states in prose and does not declare as a max. A valid-'
      + 'looking submission is refused, correctly, and the refusal names the rule — which '
      + 'reads to an acceptance oracle exactly like a submission the application would not '
      + 'take.',
    refusesWithRule: 'The claim cannot exceed the declared value of £7,609.52.',
    fields: [
      { name: 'shipment', label: 'Shipment', type: 'text', required: true, attrs: { maxlength: 20 } },
      { name: 'amount', label: 'Amount', type: 'number', required: true, attrs: { min: '1', max: '1000000' } },
      { name: 'detail', label: 'What happened', type: 'text', required: true, attrs: { maxlength: 120 } }
    ],
    defects: []
  },
  {
        id: 'permission-wall', route: '/permission-wall', title: 'Raise a credit note',
    purpose: 'A correct form the signed-in identity may not use. The submission is refused '
      + 'on grounds of permission rather than validity, which is the application enforcing '
      + 'a rule and not misbehaving — but it reads to an acceptance oracle exactly like a '
      + 'valid submission the application would not take.',
    refusesWithPermission: 'You do not have permission to raise credit notes.',
    fields: [
      { name: 'invoice', label: 'Invoice', type: 'text', required: true, attrs: { maxlength: 20 } },
      { name: 'amount', label: 'Amount', type: 'number', required: true, attrs: { min: '1', max: '100000' } },
      { name: 'reason', label: 'Reason', type: 'text', required: true, attrs: { maxlength: 120 } }
    ],
    // Nothing planted: the whole point is a form with no defect in it at all, refused for
    // a reason that is not one.
    defects: []
  },
  {
    id: 'queue-export', route: '/queue-export', title: 'Queue an export',
    purpose: 'A correct form that answers in place: it re-renders itself empty with a '
      + 'confirmation above it, which leaves every required field reading as natively '
      + 'invalid beside the message that says the submission worked.',
    confirmsInPlace: true,
    // Native validation on, which is what makes this fixture bite: with novalidate the
    // browser reports nothing and an emptied required field is invisible to the oracle.
    native: true,
    fields: [
      { name: 'dataset', label: 'Dataset', type: 'text', required: true, attrs: { maxlength: 40 } },
      { name: 'dateFrom', label: 'From', type: 'date', required: true },
      { name: 'dateTo', label: 'To', type: 'date', required: true }
    ],
    submitLabel: 'Queue export',
    defects: []
  },
  {
    id: 'record-view', route: '/record-view', title: 'Register a consignment',
    purpose: 'A correct form that saves and redirects to the record itself, showing every value '
      + 'back. What an application that can be checked after saving looks like.',
    showsRecord: true,
    fields: [
      { name: 'consignee', label: 'Consignee', type: 'text', required: true, attrs: { maxlength: 60 } },
      { name: 'origin', label: 'Origin', type: 'text', required: true, attrs: { maxlength: 60 } },
      { name: 'instructions', label: 'Handling instructions', type: 'text', attrs: { maxlength: 120 } }
    ],
    submitLabel: 'Register',
    defects: []
  },
  {
    id: 'record-loses-field', route: '/record-loses-field', title: 'Register a pallet',
    purpose: 'A form that saves and redirects to the record, which shows two of the three values '
      + 'it was given. The third was read from the request and never written.',
    showsRecord: true,
    // FL-D16 — the record page is built without this field, so a value a user typed and
    // the application accepted is simply gone. The page shows the rest of the record, so
    // this is the record being shown back incompletely rather than a confirmation page.
    dropsField: 'instructions',
    fields: [
      { name: 'consignee', label: 'Consignee', type: 'text', required: true, attrs: { maxlength: 60 } },
      { name: 'origin', label: 'Origin', type: 'text', required: true, attrs: { maxlength: 60 } },
      { name: 'instructions', label: 'Handling instructions', type: 'text', attrs: { maxlength: 120 } }
    ],
    submitLabel: 'Register',
    defects: [
      { id: 'FL-D16', description: 'The record page never shows the handling instructions that were saved with it.', detectedBy: ['dataIntegrity'] }
    ]
  },
  {
    id: 'record-cuts-field', route: '/record-cuts-field', title: 'Register a crate',
    purpose: 'A form that saves and redirects to the record, which shows every value back, one '
      + 'of them cut short. The field allows 120 characters and the column behind it keeps 40.',
    showsRecord: true,
    // FL-D20 — the handling instructions are stored in a narrower column than the field
    // allows, so a value the form accepted in full comes back as its first 40 characters.
    // The correct twin is /record-view, with the same fields and nothing cut.
    cutsField: { name: 'instructions', at: 40 },
    fields: [
      { name: 'consignee', label: 'Consignee', type: 'text', required: true, attrs: { maxlength: 60 } },
      { name: 'origin', label: 'Origin', type: 'text', required: true, attrs: { maxlength: 60 } },
      { name: 'instructions', label: 'Handling instructions', type: 'text', attrs: { maxlength: 120 } }
    ],
    submitLabel: 'Register',
    defects: [
      { id: 'FL-D20', description: 'Handling instructions up to the 120 characters the field allows are accepted and kept as their first 40.', detectedBy: ['dataIntegrity'] }
    ]
  },
  {
    id: 'client-silent-discard', route: '/client-silent-discard', title: 'Save a draft',
    purpose: 'A broken form that posts, is answered 200, and throws the submission away: the '
      + 'screen is identical afterwards. It is the reason "the page redrew" is only ever '
      + 'read alongside a successful request, and never on its own.',
    // Deliberately no `api`: declaring one makes the lab attach its own fetch-and-render
    // handler, which shows "Received. Reference ...". That is a confirmation, so the form
    // would not be silent and would not test what it is here to test.
    clientSilentDiscard: true,
    fields: [
      { name: 'draft', label: 'Draft', type: 'text', required: true, attrs: { maxlength: 40 } }
    ],
    submitLabel: 'Save',
    defects: [
      { id: 'FL-D14', description: 'The submission is answered 200 and discarded; the screen does not change.', detectedBy: ['reliability'] }
    ]
  },
  {
    id: 'client-dead-end', route: '/client-dead-end', title: 'Save a preference',
    purpose: 'A broken form that swallows the submission: it prevents the default, sends nothing, '
      + 'changes no route and says nothing. It exists so that "the route changed" counts as '
      + 'acceptance without "nothing happened" counting as acceptance too.',
    clientDeadEnd: true,
    fields: [
      { name: 'preference', label: 'Preference', type: 'text', required: true, attrs: { maxlength: 24 } }
    ],
    submitLabel: 'Save',
    defects: [
      { id: 'FL-D19', description: 'The submission is swallowed: nothing is sent, nothing changes and nothing is said.', detectedBy: ['reliability'] }
    ]
  },
  {
    id: 'contact-modal', route: '/contact-modal', title: 'Talk to sales',
    purpose: 'A contact form inside a dialog that opens from a "Contact us" button. Correct; it has to be opened before it can be used.',
    inDialog: { opener: 'Contact us' },
    fields: [
      { name: 'fullName', label: 'Full name', type: 'text', required: true, attrs: { maxlength: 60 } },
      { name: 'workEmail', label: 'Work email', type: 'email', required: true },
      { name: 'requirement', label: 'What do you need?', type: 'textarea', required: true, attrs: { maxlength: 500 } }
    ],
    submitLabel: 'Send message',
    defects: []
  },
  {
    id: 'slow-form', route: '/slow-form', title: 'Quote request',
    purpose: 'A correct form whose submission takes three and a half seconds.',
    slowMs: 3500,
    fields: [
      { name: 'company', label: 'Company', type: 'text', required: true, attrs: { maxlength: 80 } },
      { name: 'seats', label: 'Seats', type: 'number', required: true, attrs: { min: 1, max: 500, step: 1 } }
    ],
    submitLabel: 'Get a quote',
    defects: [
      { id: 'FL-D07', description: 'Submission takes 3.5 seconds, over a 2 second response budget.', detectedBy: ['performance'] }
    ]
  },
  {
    id: 'duplicate-submit', route: '/duplicate-submit', title: 'Transfer money',
    purpose: 'A transfer form that submits with fetch, with nothing to stop a second click sending a second transfer.',
    api: '/api/transfers',
    latencyMs: 600,
    fields: [
      { name: 'payee', label: 'Payee', type: 'text', required: true, attrs: { maxlength: 60 } },
      { name: 'amount', label: 'Amount', type: 'number', required: true, attrs: { min: 1, max: 1000, step: 0.01 } }
    ],
    submitLabel: 'Send money',
    defects: [
      { id: 'FL-D03', description: 'Clicking the submit control twice sends two transfers.', detectedBy: ['reliability'] }
    ]
  },
  {
    id: 'session-expiry', route: '/session-expiry', title: 'Session note',
    purpose: 'A form that crashes, rather than asking the user to sign in again, when the session has gone.',
    session: true,
    fields: [
      { name: 'note', label: 'Note', type: 'textarea', required: true, attrs: { maxlength: 500 } }
    ],
    submitLabel: 'Save note',
    defects: [
      { id: 'FL-D13', description: 'Submitting after the session cookie is gone returns HTTP 500 instead of a sign-in prompt.', detectedBy: ['exploratory', 'errorHandling'] }
    ]
  }
];

/** What the platform can discover about a field: its HTML, not the server's rules. */
export function discoverableConstraints(field) {
  const attrs = field.attrs ?? {};
  const out = {};
  for (const key of ['minlength', 'maxlength', 'min', 'max', 'step', 'pattern', 'accept']) {
    if (attrs[key] !== undefined) out[key] = String(attrs[key]);
  }
  return out;
}

/** The ground truth the verification suite reads, generated from the declarations above. */
export function groundTruth(baseUrl) {
  return {
    application: 'QA NXT Golden Form Lab',
    baseUrl,
    generatedFrom: 'test-lab/form-lab/forms.js',
    pages: ['/', ...FORMS.map(form => form.route)],
    forms: FORMS.map(form => ({
      id: form.id,
      route: form.route,
      title: form.title,
      method: form.method ?? (form.api ? 'post' : 'post'),
      submitsWith: form.api ? 'fetch' : 'navigation',
      multiStep: Boolean(form.multiStep),
      submit: form.submitLabel,
      fields: form.fields.map(field => ({
        name: field.name,
        label: field.label,
        type: field.type,
        required: Boolean(field.required),
        options: field.options ?? null,
        constraints: discoverableConstraints(field),
        conditional: field.dependsOn ?? null,
        step: field.step ?? null
      })),
      crossRules: (form.crossRules ?? []).map(rule => ({ id: rule.id, fields: rule.fields, kind: rule.kind })),
      dependentOptions: form.dependentOptions ? { parent: form.dependentOptions.parent, child: form.dependentOptions.child } : null,
      serverOnlyRules: form.serverOnlyRules ?? [],
      hasCsrfToken: form.csrf !== false && !form.api,
      defects: form.defects.map(({ id, description, detectedBy }) => ({ id, description, detectedBy }))
    })),
    api: FORMS.filter(form => form.api).map(form => ({ method: 'POST', path: form.api, triggeredBy: form.route }))
  };
}
