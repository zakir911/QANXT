import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { chromium, type Browser } from 'playwright';
import { assertDisclosuresWork } from '../src/execution/disclosure-oracle.js';
import { InconclusiveError, OracleError } from '../src/execution/form-oracles.js';

/** UIV-034: each kind of control that reveals content, working and broken. */
let browser: Browser;
beforeAll(async () => { browser = await chromium.launch(); }, 60_000);
afterAll(async () => { await browser?.close(); });

const toggle = `function t(b){const p=document.getElementById(b.getAttribute('aria-controls'));const o=b.getAttribute('aria-expanded')==='true';b.setAttribute('aria-expanded',String(!o));p.hidden=o;}`;
const PAGES: Record<string, string> = {
  accordion: `<button aria-expanded="false" aria-controls="a1" onclick="t(this)">Shipping</button><div id="a1" hidden>Ships in 2 days</div><script>${toggle}</script>`,
  'menu-escape': `<button aria-haspopup="menu" aria-expanded="false" aria-controls="m" onclick="t(this)">Account</button><ul id="m" role="menu" hidden><li>Profile</li></ul>
    <script>${toggle} document.addEventListener('keydown',e=>{if(e.key==='Escape'){const b=document.querySelector('[aria-haspopup]');if(b.getAttribute('aria-expanded')==='true')t(b);}});</script>`,
  'menu-no-escape': `<button aria-haspopup="menu" aria-expanded="false" aria-controls="m" onclick="t(this)">Account</button><ul id="m" role="menu" hidden><li>Profile</li></ul><script>${toggle}</script>`,
  'no-state-change': `<button aria-expanded="false" aria-controls="a1" onclick="document.getElementById('a1').hidden=!document.getElementById('a1').hidden">Shipping</button><div id="a1" hidden>Ships in 2 days</div>`,
  'says-open-shows-nothing': `<button aria-expanded="false" aria-controls="a1" onclick="this.setAttribute('aria-expanded','true')">Shipping</button><div id="a1" hidden>Ships in 2 days</div>`,
  'wont-close': `<button aria-expanded="false" aria-controls="a1" onclick="this.setAttribute('aria-expanded','true');document.getElementById('a1').hidden=false">Shipping</button><div id="a1" hidden>Ships in 2 days</div>`,
  'says-closed-showing': `<button aria-expanded="false" aria-controls="a1">Shipping</button><div id="a1">Ships in 2 days</div>`,
  'starts-open': `<button aria-expanded="true" aria-controls="a1" onclick="t(this)">Shipping</button><div id="a1">Ships in 2 days</div><script>${toggle}</script>`,
  tabs: `<div role="tablist"><button role="tab" aria-selected="true" aria-controls="p1" id="t1">Overview</button><button role="tab" aria-selected="false" aria-controls="p2" id="t2">Fees</button></div>
    <div role="tabpanel" id="p1">Overview text</div><div role="tabpanel" id="p2" hidden>Fees text</div>
    <script>document.querySelectorAll('[role=tab]').forEach(b=>b.onclick=()=>{document.querySelectorAll('[role=tab]').forEach(x=>{x.setAttribute('aria-selected',String(x===b));document.getElementById(x.getAttribute('aria-controls')).hidden=x!==b;});});</script>`,
  'tabs-panels-stay': `<div role="tablist"><button role="tab" aria-selected="true" aria-controls="p1">Overview</button><button role="tab" aria-selected="false" aria-controls="p2">Fees</button></div>
    <div role="tabpanel" id="p1">Overview text</div><div role="tabpanel" id="p2" hidden>Fees text</div>
    <script>document.querySelectorAll('[role=tab]').forEach(b=>b.onclick=()=>{b.setAttribute('aria-selected','true');document.getElementById(b.getAttribute('aria-controls')).hidden=false;});</script>`,
  'tab-not-selected': `<div role="tablist"><button role="tab" aria-selected="true" aria-controls="p1">Overview</button><button role="tab" aria-selected="false" aria-controls="p2">Fees</button></div>
    <div role="tabpanel" id="p1">Overview text</div><div role="tabpanel" id="p2" hidden>Fees text</div>
    <script>document.querySelectorAll('[role=tab]').forEach(b=>b.onclick=()=>{document.querySelectorAll('[role=tabpanel]').forEach(p=>p.hidden=p.id!==b.getAttribute('aria-controls'));});</script>`,
  details: `<details><summary>More</summary>Hidden detail</details>`,
  'details-stuck': `<details><summary onclick="event.preventDefault()">More</summary>Hidden detail</details>`,
  // A tooltip meeting WCAG 1.4.13: the trigger and the tip share one hover area, so the pointer
  // can move onto the tip; focus shows it too; Escape hides it.
  tooltip: `<span onmouseenter="tip.hidden=false" onmouseleave="tip.hidden=true"><button aria-describedby="tip" onfocus="tip.hidden=false" onblur="tip.hidden=true">?</button><div id="tip" role="tooltip" hidden>Your card's 3 digits</div></span>
    <script>document.addEventListener('keydown',e=>{if(e.key==='Escape')tip.hidden=true;});</script>`,
  'tooltip-not-hoverable': `<button aria-describedby="tip" onmouseenter="tip.hidden=false" onmouseleave="tip.hidden=true" onfocus="tip.hidden=false" onblur="tip.hidden=true">?</button><div id="tip" role="tooltip" hidden style="margin-top:10px">Your card's 3 digits</div>
    <script>document.addEventListener('keydown',e=>{if(e.key==='Escape')tip.hidden=true;});</script>`,
  'tooltip-no-focus': `<span onmouseenter="tip.hidden=false" onmouseleave="tip.hidden=true"><button aria-describedby="tip">?</button><div id="tip" role="tooltip" hidden>Your card's 3 digits</div></span>
    <script>document.addEventListener('keydown',e=>{if(e.key==='Escape')tip.hidden=true;});</script>`,
  'tooltip-under': `<span onmouseenter="tip.hidden=false" onmouseleave="tip.hidden=true"><button aria-describedby="tip" onfocus="tip.hidden=false" onblur="tip.hidden=true">?</button><div id="tip" role="tooltip" hidden>Your card's 3 digits</div></span>
    <div style="position:fixed;top:30px;left:0;width:100%;height:200px;z-index:10;background:rgba(255,255,255,0.01)">veil</div>
    <script>document.addEventListener('keydown',e=>{if(e.key==='Escape')tip.hidden=true;});</script>`,
  'menu-under': `<button aria-expanded="false" aria-haspopup="menu" aria-controls="m1" onclick="t(this)">Account</button><ul id="m1" role="menu" hidden style="position:relative"><li><a href="#p">Profile</a></li></ul>
    <div style="position:fixed;top:30px;left:0;width:100%;height:200px;z-index:10;background:rgba(255,255,255,0.01)">banner</div>
    <script>${toggle}document.addEventListener('keydown',e=>{if(e.key==='Escape'){m1.hidden=true;document.querySelector('[aria-controls=m1]').setAttribute('aria-expanded','false');}});</script>`,
  'tooltip-no-escape': `<button aria-describedby="tip" onmouseenter="tip.hidden=false" onmouseleave="tip.hidden=true">?</button><div id="tip" role="tooltip" hidden>Your card's 3 digits</div>`,
  'tooltip-never': `<button aria-describedby="tip">?</button><div id="tip" role="tooltip" hidden>Your card's 3 digits</div>`,
  carousel: `<section aria-roledescription="carousel" aria-label="Offers"><p id="s">Slide 1: 0% APR</p><button onclick="s.textContent='Slide 2: cashback'">Next</button></section>`,
  'carousel-stuck': `<section aria-roledescription="carousel" aria-label="Offers"><p>Slide 1: 0% APR</p><button>Next</button></section>`,
  'carousel-no-next': `<section aria-roledescription="carousel" aria-label="Offers"><p>Slide 1: 0% APR</p></section>`,
  plain: `<h1>Hello</h1><p>Nothing to open.</p>`
};

async function check(name: string) {
  const page = await browser.newPage();
  await page.setContent(`<!doctype html><meta charset="utf-8"><body>${PAGES[name]}</body>`);
  try { return { ok: await assertDisclosuresWork(page), error: null as Error | null }; }
  catch (e) { return { ok: null, error: e as Error }; }
  finally { await page.close(); }
}

describe('controls that reveal content', () => {
  test.each([
    ['accordion', /Opened, read and closed 1 menu or accordion\./],
    ['menu-escape', /1 menu or accordion/],
    ['starts-open', /1 menu or accordion/],
    ['tabs', /2 tabs/],
    ['details', /1 details block/],
    ['tooltip', /1 tooltip/],
    ['carousel', /1 carousel/]
  ])('%s that works passes', async (name, message) => {
    const r = await check(name);
    expect(r.error).toBeNull();
    expect(r.ok).toMatch(message);
  }, 30_000);

  test.each([
    ['menu-no-escape', /"Account" could not be closed again with Escape/],
    ['no-state-change', /"Shipping" shows its content but still says aria-expanded="false"/],
    ['says-open-shows-nothing', /"Shipping" says it is expanded, but nothing it controls appeared/],
    ['wont-close', /"Shipping" could not be closed again by pressing it/],
    ['says-closed-showing', /"Shipping" says it is collapsed \(aria-expanded="false"\) while what it controls is showing/],
    ['tabs-panels-stay', /with the tab "Fees" selected, 1 other tab panel is still showing/],
    ['tab-not-selected', /the tab "Fees" was pressed but is not marked selected/],
    ['details-stuck', /"More" did not open when its summary was pressed/],
    ['tooltip-no-escape', /cannot be dismissed with Escape/],
    ['tooltip-never', /hovering "\?" did not show its tooltip/],
    ['tooltip-not-hoverable', /the tooltip of "\?" disappears when the pointer moves onto it/],
    ['tooltip-no-focus', /focusing "\?" does not show its tooltip/],
    ['tooltip-under', /the tooltip of "\?" is drawn under div "veil"/],
    ['menu-under', /what "Account" opens is drawn under div "banner"/],
    ['carousel-stuck', /pressing Next in the Offers carousel did not change what it shows/],
    ['carousel-no-next', /the Offers carousel has no Next control/]
  ])('%s fails', async (name, message) => {
    const r = await check(name);
    expect(r.error).toBeInstanceOf(OracleError);
    expect(r.error!.message).toMatch(message);
  }, 30_000);

  test('a page with nothing to open reaches no verdict', async () => {
    expect((await check('plain')).error).toBeInstanceOf(InconclusiveError);
  }, 30_000);
});
