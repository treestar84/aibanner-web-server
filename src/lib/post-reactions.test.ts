import assert from 'node:assert/strict';
import test from 'node:test';
import { NextRequest, NextResponse } from 'next/server';
import { createPostReactionsHandler } from './post-reactions';

const req = () => new NextRequest('https://example.com/api/v1/posts/reactions');
test('reactions require authentication before reading any events', async () => {
  let queried = false;
  const handle = createPostReactionsHandler({ authorize: async () => NextResponse.json({}, {status: 401}), load: async () => { queried = true; return []; } });
  assert.equal((await handle(req())).status, 401); assert.equal(queried, false);
});
test('reactions are bounded, deduplicated and expose neither device nor viewer identity', async () => {
  let owner = '';
  const handle = createPostReactionsHandler({ authorize: async () => ({deviceId: 'owner'}), load: async id => {
    owner = id; return [
      {event_id: 'a'.repeat(32), post_id: 4, title: 'A post', created_at: '2026-10-22T01:00:00Z', viewer_hash: 'private', device_id: 'private'},
      {event_id: 'a'.repeat(32), post_id: 4, title: 'Duplicate', created_at: '2026-10-22T01:00:00Z'},
      {event_id: 'bad', post_id: -1, title: 'Invalid', created_at: 'bad'},
    ];
  }, now: () => new Date('2026-10-22T02:00:00Z') });
  const response = await handle(req()); const body = await response.json();
  assert.equal(owner, 'owner'); assert.equal(body.items.length, 1);
  assert.deepEqual(Object.keys(body.items[0]).sort(), ['createdAt','id','postId','title']);
  assert.equal(body.receivedAt, '2026-10-22T02:00:00.000Z');
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
});
test('reactions return generic retryable failure without leaking storage errors', async () => {
  const handle = createPostReactionsHandler({authorize: async () => ({deviceId: 'owner'}), load: async () => { throw new Error('private connection string'); }});
  const response = await handle(req()); assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), {error: 'Reaction updates unavailable'});
});
