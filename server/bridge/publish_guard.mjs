// Offline YouTube publish-request boundary (no network, no SDK).
//
// ANY real upload/publish MUST build its request through this module. The YouTube Data API
// treats an OMITTED status.privacyStatus as PUBLIC, so every request this boundary emits sets
// privacyStatus EXPLICITLY and never leaves it to the default. notifySubscribers is always
// false for these flows. Immediate uploads and retries carry NO publishAt; scheduled uploads
// require a future publishAt and are forced private until then. OAuth is checked fail-closed.

export class PublishGuardError extends Error {
  constructor(code, message) { super(message); this.name = 'PublishGuardError'; this.code = code; }
}

const ALLOWED_PRIVACY = new Set(['private', 'unlisted', 'public']);

/** Fail closed: throw unless an OAuth token is present and not expired. */
export function assertOAuthFresh(token, now = Date.now(), skewMs = 30_000) {
  if (!token || typeof token !== 'object') throw new PublishGuardError('oauth_missing', 'No OAuth token available.');
  if (!token.access_token) throw new PublishGuardError('oauth_missing', 'OAuth token has no access_token.');
  const exp = typeof token.expiry_date === 'number' ? token.expiry_date
    : typeof token.expiry === 'number' ? token.expiry
    : token.expiry ? Date.parse(token.expiry) : NaN;
  if (!Number.isFinite(exp)) throw new PublishGuardError('oauth_unknown_expiry', 'OAuth token expiry is unknown; refusing (fail closed).');
  if (exp - skewMs <= now) throw new PublishGuardError('oauth_expired', 'OAuth token is expired; refusing to publish (fail closed).');
  return true;
}

/**
 * Build a YouTube videos.insert request (body + params), safe by construction.
 * input: { title, description?, tags?, categoryId?, privacyStatus?, schedule?, isRetry? }
 *  - schedule == null  → immediate/retry: privacyStatus explicit (default 'private'; retries forced 'private'), no publishAt
 *  - schedule != null  → scheduled: must be a FUTURE time; privacyStatus forced 'private'; publishAt set (ISO)
 */
export function buildYouTubeInsertRequest(input = {}, now = Date.now()) {
  const { title, description = '', tags, categoryId = '22', privacyStatus = 'private', schedule = null, isRetry = false, confirmPublic = false } = input;
  if (!title || typeof title !== 'string') throw new PublishGuardError('bad_title', 'A video title is required.');

  const status = { selfDeclaredMadeForKids: false };

  if (schedule == null) {
    const effective = isRetry ? 'private' : privacyStatus; // retries must be private
    if (!ALLOWED_PRIVACY.has(effective)) throw new PublishGuardError('bad_privacy', `Invalid privacyStatus: ${String(privacyStatus)}`);
    if (effective === 'public' && confirmPublic !== true) throw new PublishGuardError('public_unconfirmed', 'Public publish requires explicit confirmPublic=true.');
    status.privacyStatus = effective;          // ALWAYS explicit — never omitted
    // no publishAt for immediate/retry uploads
  } else {
    const at = typeof schedule === 'number' ? schedule : Date.parse(schedule);
    if (!Number.isFinite(at)) throw new PublishGuardError('bad_schedule', 'publishAt is not a valid time.');
    if (at <= now) throw new PublishGuardError('schedule_in_past', 'publishAt must be in the future.');
    if (isRetry) throw new PublishGuardError('retry_schedule', 'A retry must not carry a schedule.');
    if (confirmPublic !== true) throw new PublishGuardError('public_unconfirmed', 'A scheduled publish becomes public at publishAt; explicit confirmPublic=true is required.');
    status.privacyStatus = 'private';          // forced private until publishAt
    status.publishAt = new Date(at).toISOString();
  }

  const snippet = {
    title: title.slice(0, 100),
    description: String(description).slice(0, 5000),
    categoryId: String(categoryId),
  };
  if (Array.isArray(tags) && tags.length) snippet.tags = tags.slice(0, 500);

  const req = {
    part: ['snippet', 'status'],
    notifySubscribers: false,                   // ALWAYS false for these flows
    requestBody: { snippet, status },
  };

  // Final invariants (defence in depth): privacyStatus present; notify false; retries never scheduled.
  if (!req.requestBody.status.privacyStatus) throw new PublishGuardError('invariant', 'privacyStatus missing.');
  if (req.notifySubscribers !== false) throw new PublishGuardError('invariant', 'notifySubscribers must be false.');
  if (isRetry && 'publishAt' in req.requestBody.status) throw new PublishGuardError('invariant', 'retry must not carry publishAt.');
  return req;
}
