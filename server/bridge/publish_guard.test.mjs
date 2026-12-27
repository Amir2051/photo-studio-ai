import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildYouTubeInsertRequest, assertOAuthFresh, PublishGuardError } from './publish_guard.mjs';

const NOW = Date.UTC(2026, 11, 25, 12, 0, 0);

test('immediate upload: explicit private, no publishAt, notify false', () => {
  const r = buildYouTubeInsertRequest({ title: 'Clip' }, NOW);
  assert.equal(r.requestBody.status.privacyStatus, 'private');
  assert.equal('publishAt' in r.requestBody.status, false);
  assert.equal(r.notifySubscribers, false);
  assert.deepEqual(r.part, ['snippet', 'status']);
});

test('privacyStatus is never omitted (YT would default omitted → public)', () => {
  for (const input of [{ title: 'a' }, { title: 'b', privacyStatus: 'unlisted' }, { title: 'c', schedule: NOW + 3600_000, confirmPublic: true }]) {
    const r = buildYouTubeInsertRequest(input, NOW);
    assert.ok(r.requestBody.status.privacyStatus, 'privacyStatus must always be set');
  }
});

test('retry: forced private, no publishAt, notify false', () => {
  const r = buildYouTubeInsertRequest({ title: 'Clip', isRetry: true, privacyStatus: 'public' }, NOW);
  assert.equal(r.requestBody.status.privacyStatus, 'private');
  assert.equal('publishAt' in r.requestBody.status, false);
  assert.equal(r.notifySubscribers, false);
});

test('scheduled future: private + ISO publishAt, notify false', () => {
  const at = NOW + 3600_000;
  const r = buildYouTubeInsertRequest({ title: 'Later', schedule: at, confirmPublic: true }, NOW);
  assert.equal(r.requestBody.status.privacyStatus, 'private');
  assert.equal(r.requestBody.status.publishAt, new Date(at).toISOString());
  assert.equal(r.notifySubscribers, false);
});

test('scheduled in the past is rejected', () => {
  assert.throws(() => buildYouTubeInsertRequest({ title: 'Past', schedule: NOW - 1000 }, NOW),
    (e) => e instanceof PublishGuardError && e.code === 'schedule_in_past');
});

test('scheduled with non-date is rejected', () => {
  assert.throws(() => buildYouTubeInsertRequest({ title: 'Bad', schedule: 'not-a-date' }, NOW),
    (e) => e.code === 'bad_schedule');
});

test('retry must not carry a schedule', () => {
  assert.throws(() => buildYouTubeInsertRequest({ title: 'x', isRetry: true, schedule: NOW + 1000 }, NOW),
    (e) => e.code === 'retry_schedule');
});

test('missing title rejected', () => {
  assert.throws(() => buildYouTubeInsertRequest({}, NOW), (e) => e.code === 'bad_title');
});

test('OAuth: expired token fails closed', () => {
  assert.throws(() => assertOAuthFresh({ access_token: 't', expiry_date: NOW - 1 }, NOW),
    (e) => e.code === 'oauth_expired');
});

test('OAuth: missing token / access_token fails closed', () => {
  assert.throws(() => assertOAuthFresh(null, NOW), (e) => e.code === 'oauth_missing');
  assert.throws(() => assertOAuthFresh({ expiry_date: NOW + 1e6 }, NOW), (e) => e.code === 'oauth_missing');
});

test('OAuth: unknown expiry fails closed', () => {
  assert.throws(() => assertOAuthFresh({ access_token: 't' }, NOW), (e) => e.code === 'oauth_unknown_expiry');
});

test('OAuth: fresh token passes', () => {
  assert.equal(assertOAuthFresh({ access_token: 't', expiry_date: NOW + 3600_000 }, NOW), true);
});

test('immediate public without confirmPublic is rejected', () => {
  assert.throws(() => buildYouTubeInsertRequest({ title: 'Pub', privacyStatus: 'public' }, NOW),
    (e) => e.code === 'public_unconfirmed');
});

test('immediate public WITH confirmPublic succeeds', () => {
  const r = buildYouTubeInsertRequest({ title: 'Pub', privacyStatus: 'public', confirmPublic: true }, NOW);
  assert.equal(r.requestBody.status.privacyStatus, 'public');
  assert.equal(r.notifySubscribers, false);
});

test('scheduled publish without confirmPublic is rejected', () => {
  assert.throws(() => buildYouTubeInsertRequest({ title: 'S', schedule: NOW + 3600_000 }, NOW),
    (e) => e.code === 'public_unconfirmed');
});

test('private/unlisted immediate need no confirmPublic', () => {
  assert.equal(buildYouTubeInsertRequest({ title: 'p' }, NOW).requestBody.status.privacyStatus, 'private');
  assert.equal(buildYouTubeInsertRequest({ title: 'u', privacyStatus: 'unlisted' }, NOW).requestBody.status.privacyStatus, 'unlisted');
});
