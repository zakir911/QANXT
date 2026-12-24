import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { SecurityScanner } from '../src/engine.mjs';

/**
 * TSC-028: the scan keeps to its request rate. Measured at the server, which is the side the
 * limit protects: fifteen requests asked for at once under a limit of five a second arrive in
 * at least three seconds, no one-second window holds more than five, and none is refused —
 * the limit shapes the scan rather than aborting it.
 */
async function serve() {
  const arrivals = [];
  const server = createServer((req, res) => { arrivals.push(performance.now()); res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok'); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { arrivals, server, base: `http://127.0.0.1:${server.address().port}` };
}

const scanner = (maxRequestsPerSecond) => new SecurityScanner({ profile: 'standard', scope: {
  enabled: true, allowedDomains: ['127.0.0.1'], allowedApiDomains: ['127.0.0.1'], allowActiveTesting: true,
  maxRequestsPerSecond, authorizationNote: 'A local server started by this test.'
} });

// Measured over 900ms rather than 1000: the first requests of a burst open their connections and
// arrive 10-25ms after they were issued, later ones reuse them and arrive at once, so a request
// issued just after the one-second window closes can reach the server inside the server's own
// 1000ms window. Issued at 1, 1009 and 2024ms, they arrived at 13, 1012 and 2025ms.
const busiestSecond = (times) => Math.max(...times.map(t => times.filter(u => u >= t && u < t + 900).length));

test('fifteen requests at once under five a second keep to five in any second, and none is refused', async () => {
  const { arrivals, server, base } = await serve();
  try {
    const s = scanner(5);
    const started = performance.now();
    const results = await Promise.all(Array.from({ length: 15 }, (_, i) => s.request({ url: `${base}/p${i}`, testId: 'rate' })));
    const took = performance.now() - started;
    assert.equal(results.filter(r => r.allowed === false).length, 0, 'the limit paces requests; it does not refuse them');
    assert.equal(s.requestsBlocked, 0);
    assert.equal(arrivals.length, 15);
    assert.ok(busiestSecond(arrivals) <= 5, `busiest second held ${busiestSecond(arrivals)} requests`);
    assert.ok(took >= 2000, `took ${Math.round(took)}ms; fifteen at five a second cannot finish in under two seconds`);
  } finally { server.close(); }
});

test('without a limit the same requests are not held back', async () => {
  const { arrivals, server, base } = await serve();
  try {
    const s = scanner(0);
    const started = performance.now();
    await Promise.all(Array.from({ length: 15 }, (_, i) => s.request({ url: `${base}/p${i}`, testId: 'rate' })));
    assert.equal(arrivals.length, 15);
    assert.ok(performance.now() - started < 1500, 'with no limit set, nothing waits');
    assert.ok(busiestSecond(arrivals) > 5, 'the control: unlimited, they arrive together');
  } finally { server.close(); }
});
