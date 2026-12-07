import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';

const STATE_TYPE = 'google_calendar_oauth_state';

function signingSecret(env = process.env) {
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be configured before starting a Google authorization.');
  }
  return env.JWT_SECRET;
}

export function createGoogleOAuthState({ teacherId, env = process.env } = {}) {
  if (!teacherId) throw new Error('A teacher ID is required.');
  return jwt.sign(
    { type: STATE_TYPE, nonce: randomBytes(16).toString('hex') },
    signingSecret(env),
    {
      subject: teacherId,
      expiresIn: '10m',
      issuer: 'elite-edtech',
      audience: 'google-calendar-oauth',
    },
  );
}

export function verifyGoogleOAuthState(state, { env = process.env } = {}) {
  if (typeof state !== 'string' || !state) return null;
  try {
    const payload = jwt.verify(state, signingSecret(env), {
      issuer: 'elite-edtech',
      audience: 'google-calendar-oauth',
    });
    if (payload?.type !== STATE_TYPE || typeof payload.sub !== 'string') return null;
    return { teacherId: payload.sub, nonce: payload.nonce };
  } catch {
    return null;
  }
}
