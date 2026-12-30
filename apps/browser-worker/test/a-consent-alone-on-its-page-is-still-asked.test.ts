import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { chromium, type Browser } from 'playwright';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { submitDirectly } from '../src/execution/form-oracles.js';

/**
 * A page whose only field is a required consent box. Leaving that box out leaves nothing to
 * send, and the check refused to send nothing — so on the long-journey lab, whose consent page
 * the server does not enforce (LJ_D05), it reported its own error instead of the defect.
 */
describe('a required consent alone on its page', () => {
  let browser: Browser;
  let server: http.Server;
  let base = '';

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end(`<form method="post" action="${req.url}"><label><input type="checkbox" name="consent" required> I consent</label><button>Continue</button></form>`);
        return;
      }
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        const enforces = req.url === '/enforced';
        if (enforces && !new URLSearchParams(body).has('consent')) { res.writeHead(422, { 'content-type': 'text/html' }); res.end('Consent is required'); return; }
        res.writeHead(303, { location: '/next' }); res.end();
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    browser = await chromium.launch();
  });

  afterAll(async () => { await browser?.close(); await new Promise(resolve => server.close(resolve)); });

  test.each([
    ['/unenforced', 'accepted'],
    ['/enforced', 'refused'],
  ])('%s: left unticked rather than left out, it is still sent (%s)', async (path, expected) => {
    // What the designed test does: it unticks the box in the page, so the browser itself would
    // send nothing for it. The first fix covered only a field omitted from the submission.
    const page = await browser.newPage();
    await page.goto(base + path);
    const verdict = await submitDirectly(page, { rule: 'the box is required' });
    expect(verdict.verdict).toBe(expected);
    await page.close();
  });

  test.each([
    ['/unenforced', 'accepted'],
    ['/enforced', 'refused'],
  ])('%s: the empty submission is sent and read (%s)', async (path, expected) => {
    const page = await browser.newPage();
    await page.goto(base + path);
    const verdict = await submitDirectly(page, { omit: ['consent'], rule: 'the box is required' });
    expect(verdict.verdict).toBe(expected);
    await page.close();
  });
});
