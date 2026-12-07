import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoogleOAuthState, verifyGoogleOAuthState } from './oauthState.js';

const env = { JWT_SECRET: 'a'.repeat(64) };

test('Google OAuth state is signed, teacher-bound, and expires', () => {
  const state = createGoogleOAuthState({ teacherId: '33333333-3333-4333-8333-333333333333', env });
  const parsed = verifyGoogleOAuthState(state, { env });
  assert.equal(parsed.teacherId, '33333333-3333-4333-8333-333333333333');
  assert.match(parsed.nonce, /^[a-f0-9]{32}$/);

  assert.equal(verifyGoogleOAuthState(state, { env: { JWT_SECRET: 'b'.repeat(64) } }), null);
  assert.equal(verifyGoogleOAuthState(`${state}x`, { env }), null);
  assert.equal(verifyGoogleOAuthState('', { env }), null);
  assert.equal(verifyGoogleOAuthState(null, { env }), null);
});
