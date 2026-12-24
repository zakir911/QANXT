#!/usr/bin/env node
/**
 * DEP-006: compare the settings two or more environments of one application show from outside.
 *
 *   node cli/compare-environments.mjs staging=https://staging.example.com production=https://www.example.com
 *
 * One GET to each address. Prints each difference with both values. Exits 1 when an environment
 * did not answer (nothing was compared for it), 0 otherwise; a difference is information for the
 * owner rather than a failure, because which side is right is theirs to say.
 */
import { compareEnvironments } from '../src/environment-diff.mjs';

const environments = process.argv.slice(2).map(arg => {
  const at = arg.indexOf('=');
  return at > 0 ? { name: arg.slice(0, at), url: arg.slice(at + 1) } : { name: arg, url: arg };
});
if (environments.length < 2) {
  console.error('Usage: compare-environments.mjs name=url name=url [name=url ...]');
  process.exit(2);
}
const result = await compareEnvironments({ environments });
for (const e of result.environments) console.log(`${e.name}: ${e.url} ${e.error ? `NOT COMPARED, ${e.error}` : `answered ${e.status}`}`);
if (result.compared < 2) console.log('\nFewer than two environments answered, so nothing was compared.');
else if (result.differences.length === 0) console.log(`\nNo difference in the ${result.compared} environments' headers, cookie settings or stated versions.`);
else {
  console.log(`\n${result.differences.length} difference(s):`);
  for (const d of result.differences) console.log(`  ${d.setting}: ${d.between.map(n => `${n} = ${d[n]}`).join(' | ')}`);
}
process.exit(result.environments.some(e => e.error) ? 1 : 0);
