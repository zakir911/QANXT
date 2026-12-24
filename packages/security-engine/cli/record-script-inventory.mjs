#!/usr/bin/env node
/**
 * Record the scripts a build runs, as an inventory to review and keep (SEC-118, PCI DSS 6.4.3).
 *
 *   node packages/security-engine/cli/record-script-inventory.mjs https://staging.example.test/checkout ... > inventory.json
 *
 * Point it at a build you trust. Review every entry: recording a compromised build approves the
 * compromise. Then give the file to the scan (QANXT_SCRIPT_INVENTORY on the worker) and any other
 * build is compared with it. Pages are read with GET only.
 */
import { SecurityScanner } from '../src/engine.mjs';
import { recordScriptInventory } from '../src/checks-scripts.mjs';

const urls = process.argv.slice(2);
if (urls.length === 0) {
  console.error('usage: record-script-inventory.mjs <page url> [<page url> ...]');
  process.exit(2);
}
const hosts = [...new Set(urls.map(u => new URL(u).hostname))];
const scanner = new SecurityScanner({ profile: 'standard', scope: { enabled: true, allowedDomains: hosts, allowedApiDomains: hosts,
  authorizationNote: 'Recording the script inventory of pages named on the command line.' } });
const inventory = await recordScriptInventory(scanner, urls);
process.stdout.write(`${JSON.stringify(inventory, null, 2)}\n`);
console.error(`${inventory.length} scripts recorded from ${urls.length} page(s). Review each before using this as the approved list.`);
