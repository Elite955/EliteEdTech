import { pool } from '../db/pool.js';
import { decryptField } from '../security/fieldEncryption.js';

function credentialPayload(row) {
  if (!row) return null;
  return {
    teacherId: row.teacher_id,
    provider: row.provider,
    googleEmail: row.google_email,
    calendarId: row.calendar_id,
    scopes: row.scopes ?? [],
    status: row.status,
    connectedAt: row.connected_at,
    lastUsedAt: row.last_used_at,
    lastError: row.last_error,
  };
}

export async function loadTeacherMeetingCredential(teacherId) {
  const { rows } = await pool.query(
    `SELECT teacher_id, provider, google_email, refresh_token_encrypted, calendar_id, scopes,
            status, connected_at, last_used_at, last_error
     FROM teacher_meeting_credentials
     WHERE teacher_id = $1 AND provider = 'google_calendar'`,
    [teacherId],
  );
  const row = rows[0];
  if (!row) return null;

  let refreshToken = null;
  let decryptionError = null;
  try {
    refreshToken = decryptField(row.refresh_token_encrypted);
  } catch (error) {
    decryptionError = error.message;
  }
  return {
    ...credentialPayload(row),
    refreshToken,
    decryptionError,
  };
}

export async function saveTeacherMeetingCredential({
  teacherId,
  googleEmail,
  refreshTokenEncrypted,
  calendarId = 'primary',
  scopes = [],
}) {
  const { rows } = await pool.query(
    `INSERT INTO teacher_meeting_credentials
       (teacher_id, provider, google_email, refresh_token_encrypted, calendar_id, scopes,
        status, connected_at, updated_at, last_error)
     VALUES ($1, 'google_calendar', $2, $3, $4, $5, 'connected', now(), now(), NULL)
     ON CONFLICT (teacher_id) DO UPDATE SET
       google_email = EXCLUDED.google_email,
       refresh_token_encrypted = EXCLUDED.refresh_token_encrypted,
       calendar_id = EXCLUDED.calendar_id,
       scopes = EXCLUDED.scopes,
       status = 'connected',
       connected_at = now(),
       updated_at = now(),
       last_error = NULL
     RETURNING teacher_id, provider, google_email, calendar_id, scopes, status, connected_at, last_used_at, last_error`,
    [teacherId, googleEmail, refreshTokenEncrypted, calendarId, scopes],
  );
  return credentialPayload(rows[0]);
}

export async function markTeacherCredentialRevoked(teacherId, message) {
  await pool.query(
    `UPDATE teacher_meeting_credentials
     SET status = 'revoked', last_error = $2, updated_at = now()
     WHERE teacher_id = $1 AND provider = 'google_calendar'`,
    [teacherId, message ?? 'Google Calendar access was revoked.'],
  );
}

export async function touchTeacherCredential(teacherId) {
  await pool.query(
    `UPDATE teacher_meeting_credentials
     SET last_used_at = now(), updated_at = now(), last_error = NULL
     WHERE teacher_id = $1 AND provider = 'google_calendar'`,
    [teacherId],
  );
}

export async function deleteTeacherMeetingCredential(teacherId) {
  const { rows } = await pool.query(
    `DELETE FROM teacher_meeting_credentials
     WHERE teacher_id = $1 AND provider = 'google_calendar'
     RETURNING teacher_id, google_email, refresh_token_encrypted`,
    [teacherId],
  );
  return rows[0] ?? null;
}
