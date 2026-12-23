import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import type { BrowserContext, Page } from 'playwright';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Logger } from '../src/util/logger.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';
import { assertFocusOrderFollowsLayout, assertMeaningfulAlternatives, assertStructureCoded } from '../src/execution/structure-oracles.js';

const pixel = 'data:image/gif;base64,R0lGODlhAQABAAAAACw=';
describe('page structure', () => {
  let pool: BrowserPool; let context: BrowserContext; let page: Page;
  beforeAll(async () => { pool = new BrowserPool(true, new Logger('error', {}, () => {})); context = await pool.createContext('chromium', { defaultTimeoutMs: 3000, navigationTimeoutMs: 15_000 }); }, 60_000);
  afterAll(async () => { await context?.close().catch(() => undefined); await pool?.close?.().catch(() => undefined); });
  const run = async (check: (p: Page) => Promise<void>, html: string) => {
    await page?.close().catch(() => undefined); page = await context.newPage(); await page.setContent(html);
    return check(page).then(() => undefined, (e: unknown) => e as Error);
  };
  const img = (alt: string, src = pixel) => `<img src="${src}" alt="${alt}" width="40" height="40">`;

  describe('text alternatives (ACC-001)', () => {
    test.each([['IMG_2041.jpg'], ['DSC00123'], ['image'], ['Photo'], ['hero-banner.png'], ['spacer']])('"%s" says nothing and fails', async alt => {
      const e = await run(assertMeaningfulAlternatives, img(alt));
      expect(e).toBeInstanceOf(OracleError);
      expect(e!.message).toContain(`image "${alt}"`);
    }, 60_000);

    test('an alternative that repeats the image\'s own file name fails', async () => {
      const e = await run(assertMeaningfulAlternatives, `<img src="/assets/team-photo-2024" alt="team-photo-2024" width="40" height="40">`);
      expect(e!.message).toContain('"team-photo-2024"');
    }, 60_000);

    test('an icon button named after its icon fails; one named for its action passes', async () => {
      expect((await run(assertMeaningfulAlternatives, '<button aria-label="fa-trash"><i class="fa fa-trash" style="display:inline-block;width:16px;height:16px"></i></button>'))!.message).toContain('icon button "fa-trash"');
      expect(await run(assertMeaningfulAlternatives, '<button aria-label="Delete payee"><i class="fa fa-trash" style="display:inline-block;width:16px;height:16px"></i></button>')).toBeUndefined();
    }, 60_000);

    test('real descriptions pass, decoration with an empty alt is left alone, and a page with no image says so', async () => {
      expect(await run(assertMeaningfulAlternatives, img('Northwind Retail Bank') + img('Chart of spending by month, highest in December') + img(''))).toBeUndefined();
      expect(await run(assertMeaningfulAlternatives, '<p>Text only.</p>')).toBeInstanceOf(InconclusiveError);
      // Decoration only: nothing with an alternative to read.
      expect(await run(assertMeaningfulAlternatives, img(''))).toBeInstanceOf(InconclusiveError);
      // A button with words of its own is named by them; its tooltip is not its alternative.
      expect(await run(assertMeaningfulAlternatives, '<button title="link">Save payee</button>' + img('Logo of Northwind'))).toBeUndefined();
    }, 60_000);
  });

  describe('structure coded as structure (ACC-003)', () => {
    test('a large bold div introducing content fails as a heading not coded as one', async () => {
      const e = await run(assertStructureCoded, `<body style="font-size:16px"><h1>Account</h1><div style="font-size:24px;font-weight:700">Recent transactions</div><p>Your last ten payments.</p></body>`);
      expect(e).toBeInstanceOf(OracleError);
      expect(e!.message).toContain('"Recent transactions"');
      expect(e!.message).toContain('codes 1 real heading');
    }, 60_000);

    test('a real heading, a big figure, a brand in the header and a large bold link all pass', async () => {
      expect(await run(assertStructureCoded, `<body style="font-size:16px"><header><div style="font-size:28px;font-weight:700">Northwind</div></header>
        <h2>Recent transactions</h2><p>Text.</p><div style="font-size:32px;font-weight:700">£1,204.50</div><p>Balance</p>
        <a href="#x" style="font-size:24px;font-weight:700;display:block">Make a payment</a><p>More.</p>
        <div style="font-size:28px;font-weight:700">1,204 shipments</div><p>this month</p>
        <div style="font-weight:700">Note</div><p>Bold at body size is emphasis.</p>
        <div style="font-size:28px;font-weight:700">★★★★★</div><p>rated by customers</p>
        <div style="font-size:28px;font-weight:400">A gentle welcome back</div><p>Large and light is a lead-in, not a heading.</p>
        <div style="font-size:24px;font-weight:700">Thank you for banking with us</div></body>`)).toBeUndefined();
    }, 60_000);

    test('bullet lines typed as paragraphs fail, and the same items as a list pass', async () => {
      const e = await run(assertStructureCoded, '<p>• Paperless statements</p><p>• Free transfers</p><p>• Card controls</p>');
      expect(e!.message).toContain('typed as lines rather than coded as a list, starting "• Paperless statements"');
      expect((await run(assertStructureCoded, '<div>Benefits:<br>1. Statements<br>2. Transfers<br>3. Controls</div>'))!.message).toContain('"1. Statements"');
      expect(await run(assertStructureCoded, '<ul><li>• Paperless statements</li><li>• Free transfers</li><li>• Card controls</li></ul>')).toBeUndefined();
      expect(await run(assertStructureCoded, '<p>- just one line</p><p>Then prose.</p>')).toBeUndefined();
      expect(await run(assertStructureCoded, '<nav><div>• Home</div><div>• Payees</div><div>• Help</div></nav>')).toBeUndefined();
    }, 60_000);
  });

  describe('focus order (ACC-015)', () => {
    test('a positive tabindex fails, naming the control', async () => {
      const e = await run(assertFocusOrderFollowsLayout, '<input aria-label="Name"><button tabindex="3">Help</button><button>Save</button>');
      expect(e).toBeInstanceOf(OracleError);
      expect(e!.message).toContain('Help (tabindex=3)');
    }, 60_000);

    test('a row drawn reversed with CSS fails, and the same row in order passes', async () => {
      const row = (dir: string) => `<div style="display:flex;flex-direction:${dir};gap:8px;width:600px"><button>First</button><button>Second</button><button>Third</button></div>`;
      const e = await run(assertFocusOrderFollowsLayout, row('row-reverse'));
      expect(e!.message).toContain('right to left');
      expect(e!.message).toContain('"First" then "Second"');
      expect(await run(assertFocusOrderFollowsLayout, row('row'))).toBeUndefined();
    }, 60_000);

    test('a grid of fields wrapping from one row to the next passes, and so does a right-to-left page read right to left', async () => {
      expect(await run(assertFocusOrderFollowsLayout, `<div style="display:grid;grid-template-columns:200px 200px;gap:8px">
        <input aria-label="a"><input aria-label="b"><input aria-label="c"><input aria-label="d"><input aria-label="e"><input aria-label="f"></div>`)).toBeUndefined();
      expect(await run(assertFocusOrderFollowsLayout, `<div dir="rtl" style="display:flex;gap:8px;width:600px"><button>واحد</button><button>اثنان</button><button>ثلاثة</button></div>`)).toBeUndefined();
    }, 60_000);
  });
});
