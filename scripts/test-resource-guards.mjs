// Opt-in real PostgreSQL regression test. Never reads DATABASE_URL/.env files.
// docker run -d --name vibenow-hardening-pg -e POSTGRES_PASSWORD=local-test-only postgres:17-alpine
// TEST_PG_CONTAINER=vibenow-hardening-pg node scripts/test-resource-guards.mjs
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const exec = promisify(execFile);
const container = process.env.TEST_PG_CONTAINER;
if (!container || !/^vibenow-[a-z0-9-]+-pg$/.test(container)) throw Error('Explicit local test container required');
const query = async text => (await exec('docker', ['exec', container, 'psql', '-U', 'postgres', '-qtAc', text, '-v', 'ON_ERROR_STOP=1'])).stdout.trim();
const source = readFileSync('src/lib/db/resource-guards.ts', 'utf8');
const statement = name => source.split(`export async function ${name}`)[1].match(/sql`([\s\S]*?)`/)[1];
const quote = value => `'${String(value).replaceAll("'", "''")}'`;
const render = (text, values) => text.replace(/\$\{([\w.]+)\}/g, (_, key) => {
  if (!(key in values)) throw Error(`Missing SQL parameter ${key}`);
  return quote(values[key]);
});
const migration = readFileSync('scripts/db/migrations/20261022-resource-guards.sql', 'utf8');
await query(migration); await query(migration); // additive/idempotent
await query('TRUNCATE resource_budget, resource_lease, uploaded_images');
const budgets = await Promise.all(Array.from({ length: 32 }, () => query(render(statement('reserveBudget'), { bucket: 'test', limit: 7 }))));
assert.equal(budgets.filter(Boolean).length, 7);
assert.equal(await query("SELECT used FROM resource_budget WHERE bucket='test'"), '7');
const leases = await Promise.all(Array.from({ length: 16 }, (_, i) => query(render(statement('acquireLease'), { key: 'pipeline', owner: `owner-${i}`, seconds: 360 }))));
const winner = leases.find(Boolean);
assert.equal(leases.filter(Boolean).length, 1);
await query(render(statement('releaseLease'), { key: 'pipeline', owner: 'wrong-owner' }));
assert.equal(await query("SELECT owner FROM resource_lease WHERE key='pipeline'"), winner);
await query("UPDATE resource_lease SET expires_at=NOW()-INTERVAL '1 second' WHERE key='pipeline'");
assert.equal(await query(render(statement('acquireLease'), { key: 'pipeline', owner: 'replacement', seconds: 360 })), 'replacement');
await query(render(statement('releaseLease'), { key: 'pipeline', owner: winner }));
assert.equal(await query("SELECT owner FROM resource_lease WHERE key='pipeline'"), 'replacement');
console.log('PASS: idempotent migration; 32 concurrent budget reservations cap at 7; 16 concurrent pipeline leases admit one; expiry and owner fencing');

const telemetry = readFileSync('src/lib/db/telemetry.ts', 'utf8');
for (const match of telemetry.matchAll(/await sql`(\s*CREATE TABLE[\s\S]*?)`/g)) await query(match[1]);
await query('TRUNCATE client_error_groups, analytics_client_daily, analytics_event_daily');
const errorSql = telemetry.split('async function writeClientErrorBatch')[1].match(/await sql`([\s\S]*?)`/)[1];
const payload = JSON.stringify([
  { fingerprint: 'same', message: 'first', stack: 'stack1', fatal: false, count: 2 },
  { fingerprint: 'same', message: 'second', stack: 'stack2', fatal: true, count: 3 },
]);
await Promise.all(Array.from({ length: 5 }, () => query(render(errorSql, {
  'meta.appVersion': 'test', 'meta.platform': 'test', 'meta.osVersion': 'test',
  'meta.deviceModel': 'test', payload,
}))));
assert.equal(await query("SELECT count || ':' || is_fatal || ':' || message || ':' || sample_stack FROM client_error_groups WHERE fingerprint='same'"), '25:true:first:stack1');
console.log('PASS: bulk telemetry preserves duplicate counts and fatal status across concurrent batches');
