import { afterEach, describe, expect, it, vi } from 'vitest';
import { ControlPlaneClient } from '../src/api/control-plane-client.js';

/**
 * The control plane says whether a person approved a baseline in a header on the same response
 * that carries the image. Anything other than an explicit "true" is not approved, so an older
 * control plane that sends no header understates what a match established rather than inflating it.
 */
const silent = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => silent } as never;
const client = () => new ControlPlaneClient({
  baseUrl: 'https://control.example.test', token: 't', logger: silent, maxAttempts: 1,
  job: { id: 'exec-1', scope: 'execution' }, workerSecret: 's'
});
const query = { name: 'home', browser: 'chromium', width: 1280, height: 720 };
const image = (headers: Record<string, string>) => new Response(new Uint8Array([137, 80, 78, 71]), { status: 200, headers });

describe('reading whether a baseline was approved', () => {
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    [{ 'x-baseline-approved': 'true' }, true],
    [{ 'x-baseline-approved': 'false' }, false],
    [{}, false],
    [{ 'x-baseline-approved': 'yes' }, false]
  ])('%j reads as approved=%s', async (headers, approved) => {
    vi.stubGlobal('fetch', vi.fn(async () => image(headers)));
    const loaded = await client().visualBaselineWithApproval('exec-1', query);
    expect(loaded?.approved).toBe(approved);
    expect([...loaded!.png]).toEqual([137, 80, 78, 71]);
  });

  it('no baseline is null, and the image-only read still returns the bytes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
    expect(await client().visualBaselineWithApproval('exec-1', query)).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => image({ 'x-baseline-approved': 'true' })));
    expect([...(await client().visualBaseline('exec-1', query))!]).toEqual([137, 80, 78, 71]);
  });
});
