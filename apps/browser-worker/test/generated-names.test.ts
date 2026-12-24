import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DiscoveryCompletionReport } from '@qa-nxt/shared-types';
import { BrowserPool } from '../src/browser/browser-pool.js';
import { Crawler } from '../src/discovery/crawler.js';
import { Logger } from '../src/util/logger.js';

/**
 * TSC-042: an application built the way bundlers and CSS-in-JS ship it — one minified script that
 * draws the screen, hashed class names, ids from React's useId and a component library — is mapped,
 * and no stored locator leans on a generated id or class. A hand-written id is still used.
 */
describe('an application with minified code and generated names', () => {
  let server: Server;
  let pool: BrowserPool;
  let artifactDir: string;
  let base: string;
  const logger = new Logger('error', {}, () => {});
  // Minified on purpose: one line, short names, no whitespace, markup built in script.
  const bundle = `(()=>{const e=document.getElementById("root"),t=(n,a,c)=>{const o=document.createElement(n);for(const k in a)o.setAttribute(k,a[k]);(c||[]).forEach(x=>o.append(x));return o};`
    + `e.append(t("main",{class:"css-1q2w3e4 sc-AxjAm"},[t("h1",{class:"css-9z8y7x"},["Orders"]),`
    + `t("div",{id:":r3:",class:"css-k2j3h4"},[t("button",{class:"css-1x2y3z sc-bdVaJa"},["Save order"]),t("div",{class:"jss812",role:"button",tabindex:"0"},[])]),`
    + `t("form",{id:"headlessui-dialog-panel-7",action:"/orders",method:"post",class:"css-f00ba1"},[`
    + `t("div",{id:"mui-48213",class:"MuiBox-root css-0"},[t("label",{for:"email",class:"css-l4b3l"},["Email"]),t("input",{id:"email",name:"email",type:"email",class:"css-1n7v3ny"},[]),`
    + `t("label",{for:"mui-55120"},["Phone"]),t("input",{id:"mui-55120",name:"phone",type:"tel"},[]),t("input",{type:"text",class:"css-x9y8z7"},[])]),`
    + `t("div",{id:"react-select-4-container"},[t("label",{for:"«r9»"},["Quantity"]),t("input",{id:"«r9»",name:"qty",type:"number"},[])]),`
    + `t("button",{type:"submit",id:"field-3f9a1c2b",class:"css-b7n8m9"},["Place order"])])]))})();`;

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/static/js/main.4f9a1c.js') { res.writeHead(200, { 'content-type': 'text/javascript' }); return res.end(bundle); }
      res.writeHead(200, { 'content-type': 'text/html' });
      res.end('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Orders</title></head><body><div id="root"></div><script src="/static/js/main.4f9a1c.js"></script></body></html>');
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    pool = new BrowserPool(true, logger);
    artifactDir = await mkdtemp(join(tmpdir(), 'qanxt-generated-'));
  }, 120_000);

  afterAll(async () => {
    await pool?.close();
    if (artifactDir) await rm(artifactDir, { recursive: true, force: true });
    await new Promise<void>(resolve => server?.close(() => resolve()));
  });

  const locators = (value: unknown, out: { strategy: string; value: string }[] = []) => {
    if (Array.isArray(value)) value.forEach(v => locators(v, out));
    else if (value && typeof value === 'object') {
      const o = value as Record<string, unknown>;
      if (typeof o.strategy === 'string' && typeof o.value === 'string') out.push(o as { strategy: string; value: string });
      Object.values(o).forEach(v => locators(v, out));
    }
    return out;
  };

  test('the screen is mapped and no stored locator uses a generated id or class', async () => {
    const context = await pool.createContext('chromium', { defaultTimeoutMs: 8000, navigationTimeoutMs: 15_000 });
    let report: DiscoveryCompletionReport;
    try {
      report = await new Crawler(context, {
        baseUrl: `${base}/`, artifactDir, navigationTimeoutMs: 15_000, auth: { strategy: 'none' },
        budget: {
          allowedHosts: ['127.0.0.1'], excludedPathPrefixes: [], maxDepth: 1, maxPages: 3, maxActions: 10,
          maxInstancesPerRouteShape: 3, timeoutSeconds: 120, allowPrivateNetworks: true, respectRobotsTxt: false,
          interactionMode: 'links', allowStateChangingClicks: false, seedUrls: [], useSitemap: false
        } as never
      }, logger).run('generated', 'worker-test');
    } finally { await context.close().catch(() => undefined); }

    const home = report.pages.find(p => p.route === '/')!;
    const names = home.elements.map(e => e.accessibleName ?? e.label ?? '');
    expect(names).toEqual(expect.arrayContaining(['Save order', 'Email', 'Quantity', 'Place order']));
    expect(home.forms?.length).toBe(1);

    const all = locators(report.pages);
    expect(all.length).toBeGreaterThan(10);
    const generated = all.filter(l => /:r3:|«r9»|mui-48213|mui-55120|headlessui|react-select|field-3f9a1c2b|css-|sc-|jss/.test(l.value));
    expect(generated, JSON.stringify(generated)).toEqual([]);
    expect(all.some(l => l.value === '#email'), 'a hand-written id is still used').toBe(true);
    // The unnamed control inside the generated container is pinned down from the nearest stable
    // id above it (#root), not from the generated one (:r3:) it sits in.
    const unnamed = home.elements.find(e => e.ariaRole === 'button' && !e.accessibleName)!;
    expect(unnamed.preferredLocator.value).toMatch(/^#root > main:nth-of-type\(1\) > div:nth-of-type\(1\) > div:nth-of-type\(1\)$/);
    // The form's key is how it is recognised next run: not the generated id.
    expect(home.forms![0]!.key).not.toContain('headlessui');
  }, 180_000);
});
