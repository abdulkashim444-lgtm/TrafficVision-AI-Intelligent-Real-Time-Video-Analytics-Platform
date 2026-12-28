import { describe, expect, it } from 'vitest';
import {
  CHUNKED_UPLOAD_THRESHOLD_BYTES, SESSION_EXPIRED_MESSAGE, friendlyMessage,
  isSessionExpired, missingChunkIndexes, planChunks, shouldRedirectToLogin,
  shouldUseChunkedUpload,
} from './api';

describe('chunk planning', () => {
  it('splits into sequential chunks covering the whole file', () => {
    expect(planChunks(10, 4)).toEqual([
      { index: 0, start: 0, end: 4 },
      { index: 1, start: 4, end: 8 },
      { index: 2, start: 8, end: 10 },
    ]);
  });
  it('exact multiple has no trailing empty chunk', () => {
    expect(planChunks(8, 4)).toHaveLength(2);
  });
  it('empty file has no chunks; bad chunk size falls back to a default', () => {
    expect(planChunks(0, 4)).toEqual([]);
    const chunks = planChunks(1024, 0);
    expect(chunks).toEqual([{ index: 0, start: 0, end: 1024 }]);
  });
  it('8MB file with 3MB chunks plans 3 chunks', () => {
    const chunks = planChunks(8 * 1024 * 1024, 3 * 1024 * 1024);
    expect(chunks.map(c => c.end - c.start)).toEqual([3 * 1024 * 1024, 3 * 1024 * 1024, 2 * 1024 * 1024]);
  });
});

describe('chunked upload threshold', () => {
  it('files up to 3.5MB upload in one request, larger files chunk', () => {
    expect(shouldUseChunkedUpload(CHUNKED_UPLOAD_THRESHOLD_BYTES)).toBe(false);
    expect(shouldUseChunkedUpload(CHUNKED_UPLOAD_THRESHOLD_BYTES + 1)).toBe(true);
    expect(shouldUseChunkedUpload(8 * 1024 * 1024)).toBe(true);
    expect(shouldUseChunkedUpload(1024)).toBe(false);
  });
});

describe('401 session-expiry handling', () => {
  it('TOKEN_EXPIRED / TOKEN_INVALID always mean session expired', () => {
    expect(isSessionExpired(401, 'TOKEN_EXPIRED', true, '/api/v1/videos')).toBe(true);
    expect(isSessionExpired(401, 'TOKEN_INVALID', false, '/api/v1/analyses')).toBe(true);
  });
  it('any 401 on an authed request means session expired', () => {
    expect(isSessionExpired(401, 'http_error', true, '/api/v1/auth/me')).toBe(true);
  });
  it('401 without a token or token code is not session expiry', () => {
    expect(isSessionExpired(401, 'http_error', false, '/api/v1/analyses')).toBe(false);
  });
  it('login/register 401 is bad credentials, never a session redirect', () => {
    expect(isSessionExpired(401, 'TOKEN_INVALID', true, '/api/v1/auth/login')).toBe(false);
    expect(isSessionExpired(401, undefined, true, '/api/v1/auth/register')).toBe(false);
  });
  it('non-401 is never session expiry', () => {
    expect(isSessionExpired(403, 'TOKEN_EXPIRED', true, '/api/v1/videos')).toBe(false);
    expect(isSessionExpired(413, undefined, true, '/api/v1/videos')).toBe(false);
  });
  it('never redirects public pages (no login loop, guest stays usable)', () => {
    for (const p of ['/', '/guest', '/login', '/register']) expect(shouldRedirectToLogin(p)).toBe(false);
    for (const p of ['/app', '/app/new', '/app/live/abc']) expect(shouldRedirectToLogin(p)).toBe(true);
  });
});

describe('friendly error messages', () => {
  it('never surfaces the raw token error', () => {
    expect(friendlyMessage(401, 'TOKEN_EXPIRED', 'Invalid or expired token')).toBe(SESSION_EXPIRED_MESSAGE);
    expect(friendlyMessage(401, undefined, 'Invalid or expired token')).toBe(SESSION_EXPIRED_MESSAGE);
  });
  it('413 explains the size limit and points at Guest Mode', () => {
    const msg = friendlyMessage(413, undefined, 'Request Entity Too Large');
    expect(msg).toContain('too large');
    expect(msg).toContain('Guest Mode');
  });
  it('other backend messages pass through', () => {
    expect(friendlyMessage(400, 'bad_request', 'Unsupported format')).toBe('Unsupported format');
    expect(friendlyMessage(500, undefined, undefined)).toBe('Request failed (500)');
  });
});

describe('missing chunk indexes from /complete', () => {
  it('reads the common shapes and ignores junk', () => {
    expect(missingChunkIndexes({ missing_chunks: [1, 3] })).toEqual([1, 3]);
    expect(missingChunkIndexes({ error: { missing_chunks: [0] } })).toEqual([0]);
    expect(missingChunkIndexes({ missing: [2, 'x', -1, 1.5] })).toEqual([2]);
    expect(missingChunkIndexes({ error: { message: 'nope' } })).toEqual([]);
    expect(missingChunkIndexes(null)).toEqual([]);
  });
});
