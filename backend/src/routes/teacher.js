import { Router } from 'express';
import express from 'express';
import { z } from 'zod';
import { pool } from '../db/pool.js';
import { requireAuthenticatedUser } from '../security/authMiddleware.js';
import { writeAudit } from '../security/audit.js';
import { createGoogleOAuthState, verifyGoogleOAuthState } from '../security/oauthState.js';
import { encryptField, decryptField } from '../security/fieldEncryption.js';
import {
  cancelSessionMeeting,
  clearManualMeetingLink,
  ensureSessionMeeting,
  setManualMeetingLink,
} from '../meetings/service.js';
import {
  deleteTeacherMeetingCredential,
  loadTeacherMeetingCredential,
  saveTeacherMeetingCredential,
} from '../meetings/credentials.js';
import { selectedMeetingProviderId } from '../meetings/provider.js';
import {
  buildGoogleCalendarAuthorizationUrl,
  buildTeacherIntegrationRedirect,
  exchangeGoogleCalendarCode,
  googleCalendarConfigurationStatus,
  revokeGoogleToken,
} from '../integrations/googleCalendar.js';
import { jaasJoinDetails } from '../integrations/jaas.js';
import { sendBookingDetails } from '../notifications/notifier.js';

export const teacherRouter = Router();

const IST_ZONE = 'Asia/Kolkata';
const BOOKING_STATUSES = new Set(['pending', 'approved', 'rejected', 'paid', 'completed', 'cancelled']);
const SESSION_STATUSES = new Set(['scheduled', 'ongoing', 'completed', 'cancelled']);

function requireTeacher(req, res, next) {
  if (req.auth.account_role !== 'teacher') {
    return res.status(403).json({ error: 'This area is available to teacher accounts only.' });
  }
  return next();
}

function validationError(res, result) {
  return res.status(400).json({ error: 'Some details are missing or invalid.', details: result.error.issues });
}

const isoTimestamp = z.string().refine((value) => !Number.isNaN(Date.parse(value)), 'Expected an ISO date-time.');

const listQuerySchema = z.object({
  status: z.string().trim().max(120).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  from: isoTimestamp.optional(),
  to: isoTimestamp.optional(),
});

const idSchema = z.string().uuid();

function parseStatusFilter(value, allowed) {
  if (!value) return null;
  const statuses = value.split(',').map((status) => status.trim()).filter(Boolean);
  if (!statuses.length || statuses.some((status) => !allowed.has(status))) return undefined;
  return [...new Set(statuses)];
}

function bookingRowSql() {
  return `b.id, b.student_id, b.teacher_id, b.status, b.amount, b.created_at,
    b.starts_at, b.ends_at,
    s.name AS student_name, s.email AS student_email,
    to_char(b.starts_at AT TIME ZONE '${IST_ZONE}', 'YYYY-MM-DD') AS date,
    to_char(b.starts_at AT TIME ZONE '${IST_ZONE}', 'HH24:MI') AS start_time,
    to_char(b.ends_at AT TIME ZONE '${IST_ZONE}', 'HH24:MI') AS end_time`;
}

function bookingPayload(row) {
  return {
    id: row.id,
    student_id: row.student_id,
    teacher_id: row.teacher_id,
    student_name: row.student_name,
    student_email: row.student_email,
    starts_at: row.starts_at,
    ends_at: row.ends_at,
    status: row.status,
    amount: Number(row.amount),
    created_at: row.created_at,
    date: row.date,
    start_time: row.start_time,
    end_time: row.end_time,
    student: { id: row.student_id, name: row.student_name },
  };
}

function sessionRowSql() {
  return `cs.id, cs.booking_id, cs.meeting_provider, cs.meeting_url, cs.meeting_creation_status,
    cs.meeting_code, cs.meeting_last_error,
    cs.status, cs.started_at, cs.ended_at, cs.recording_url, cs.recording_consent, cs.created_at,
    b.teacher_id, b.student_id, b.starts_at, b.ends_at, b.amount, b.status AS booking_status,
    s.name AS student_name, s.email AS student_email`;
}

function sessionPayload(row) {
  const paid = ['paid', 'completed'].includes(row.booking_status);
  return {
    id: row.id,
    booking_id: row.booking_id,
    meeting_provider: row.meeting_provider,
    meeting_url: paid ? row.meeting_url : null,
    canJoin: paid,
    meeting_creation_status: row.meeting_creation_status,
    meeting_code: row.meeting_code,
    meeting_last_error: row.meeting_last_error,
    status: row.status,
    started_at: row.started_at,
    ended_at: row.ended_at,
    recording_url: paid ? row.recording_url : null,
    recording_consent: row.recording_consent,
    created_at: row.created_at,
    teacher_id: row.teacher_id,
    student_id: row.student_id,
    student_name: row.student_name,
    student_email: row.student_email,
    starts_at: row.starts_at,
    ends_at: row.ends_at,
    amount: Number(row.amount),
    booking_status: row.booking_status,
  };
}

async function loadProfile(teacherId) {
  const { rows } = await pool.query(
    `SELECT u.id AS user_id, u.name, u.email, u.phone, tp.subjects, tp.bio, tp.hourly_rate, tp.approved
     FROM users u JOIN teacher_profiles tp ON tp.user_id = u.id
     WHERE u.id = $1`,
    [teacherId],
  );
  if (!rows.length) return null;
  const row = rows[0];
  return {
    user_id: row.user_id,
    name: row.name,
    email: row.email,
    phone: row.phone,
    subjects: row.subjects ?? [],
    bio: row.bio,
    hourly_rate: row.hourly_rate === null ? null : Number(row.hourly_rate),
    approved: row.approved,
  };
}

async function loadSession(teacherId, sessionId) {
  const { rows } = await pool.query(
    `SELECT ${sessionRowSql()}
     FROM class_sessions cs
     JOIN bookings b ON b.id = cs.booking_id
     JOIN users s ON s.id = b.student_id
     WHERE cs.id = $1 AND b.teacher_id = $2`,
    [sessionId, teacherId],
  );
  return rows[0] ?? null;
}

async function listBookings(teacherId, query) {
  const clauses = ['b.teacher_id = $1'];
  const params = [teacherId];
  if (query.statuses) {
    params.push(query.statuses);
    clauses.push(`b.status = ANY($${params.length})`);
  }
  if (query.from) {
    params.push(query.from);
    clauses.push(`b.starts_at >= $${params.length}`);
  }
  if (query.to) {
    params.push(query.to);
    clauses.push(`b.starts_at < $${params.length}`);
  }
  let limitClause = '';
  if (query.limit) {
    params.push(query.limit);
    limitClause = `LIMIT $${params.length}`;
  }
  const { rows } = await pool.query(
    `SELECT ${bookingRowSql()}
     FROM bookings b JOIN users s ON s.id = b.student_id
     WHERE ${clauses.join(' AND ')}
     ORDER BY b.starts_at DESC
     ${limitClause}`,
    params,
  );
  return rows.map(bookingPayload);
}

teacherRouter.get('/profile', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    const profile = await loadProfile(req.auth.id);
    if (!profile) return res.status(404).json({ error: 'Teacher profile not found.' });
    return res.json({ profile });
  } catch (error) {
    return next(error);
  }
});

const profileUpdateSchema = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  phone: z.string().trim().max(20).nullable().optional(),
  bio: z.string().trim().max(600).nullable().optional(),
  subjects: z.array(z.string().trim().min(1).max(40)).max(8).optional(),
});

teacherRouter.patch('/profile', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  const parsed = profileUpdateSchema.safeParse(req.body ?? {});
  if (!parsed.success) return validationError(res, parsed);
  if (!Object.keys(parsed.data).length) {
    return res.status(400).json({ error: 'Provide at least one profile field to update.' });
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const { name, phone, bio, subjects } = parsed.data;
    if (name !== undefined || phone !== undefined) {
      const result = await client.query(
        `UPDATE users
         SET name = COALESCE($2, name),
             phone = CASE WHEN $4 THEN $3 ELSE phone END,
             updated_at = now()
         WHERE id = $1 AND role = 'teacher'
         RETURNING id`,
        [req.auth.id, name ?? null, phone ?? null, phone !== undefined],
      );
      if (!result.rowCount) {
        await client.query('ROLLBACK');
        return res.status(404).json({ error: 'Teacher profile not found.' });
      }
    }
    const teacherUpdate = await client.query(
      `UPDATE teacher_profiles
       SET subjects = COALESCE($2, subjects),
           bio = CASE WHEN $4 THEN $3 ELSE bio END
       WHERE user_id = $1
       RETURNING user_id`,
      [req.auth.id, subjects ?? null, bio ?? null, bio !== undefined],
    );
    if (!teacherUpdate.rowCount) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Teacher profile not found.' });
    }
    await client.query('COMMIT');
    await writeAudit(req, { actorId: req.auth.id, event: 'teacher_profile_updated', module: 'profile', targetId: req.auth.id });
    return res.json({ profile: await loadProfile(req.auth.id) });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

teacherRouter.get('/integrations/google/status', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    const configuration = googleCalendarConfigurationStatus();
    const credential = await loadTeacherMeetingCredential(req.auth.id);
    const connected = credential?.status === 'connected' && Boolean(credential?.refreshToken);
    return res.json({
      provider: selectedMeetingProviderId(),
      configured: configuration.configured,
      missingKeys: configuration.missingKeys,
      redirectUri: configuration.redirectUri,
      connected,
      status: credential?.status ?? 'not_connected',
      googleEmail: credential?.googleEmail ?? null,
      calendarId: credential?.calendarId ?? configuration.calendarId,
      scopes: credential?.scopes ?? [],
      connectedAt: credential?.connectedAt ?? null,
      lastUsedAt: credential?.lastUsedAt ?? null,
      lastError: credential?.decryptionError ?? credential?.lastError ?? null,
    });
  } catch (error) {
    return next(error);
  }
});

teacherRouter.get('/integrations/google/connect', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    const configuration = googleCalendarConfigurationStatus();
    if (!configuration.configured) {
      return res.status(503).json({
        error: 'Google Calendar is not configured on this deployment yet.',
        missingKeys: configuration.missingKeys,
      });
    }
    const state = createGoogleOAuthState({ teacherId: req.auth.id });
    const authUrl = buildGoogleCalendarAuthorizationUrl({ state, loginHint: req.auth.email });
    await writeAudit(req, {
      event: 'google_calendar_connection_started',
      module: 'integrations',
      targetId: req.auth.id,
    });
    return res.json({ authUrl });
  } catch (error) {
    return next(error);
  }
});

// Google redirects the teacher's browser here after consent. SameSite=strict
// session cookies are not sent on a cross-site navigation, so the signed,
// short-lived state token is what binds the returned code to this teacher.
teacherRouter.get('/integrations/google/callback', async (req, res, next) => {
  let teacherId = null;
  try {
    const state = verifyGoogleOAuthState(req.query.state);
    if (!state) {
      return res.redirect(302, buildTeacherIntegrationRedirect(process.env, {
        status: 'error',
        message: 'The Google connection request expired. Open your profile and try again.',
      }) || '/teacher/dashboard?google=error');
    }
    teacherId = state.teacherId;

    if (typeof req.query.error === 'string' && req.query.error) {
      const description = typeof req.query.error_description === 'string'
        ? req.query.error_description
        : 'Google access was not granted.';
      return res.redirect(302, buildTeacherIntegrationRedirect(process.env, {
        status: 'error',
        message: description,
      }) || '/teacher/dashboard?google=error');
    }

    const result = await exchangeGoogleCalendarCode({ code: req.query.code });
    const configuration = googleCalendarConfigurationStatus();
    await saveTeacherMeetingCredential({
      teacherId,
      googleEmail: result.googleEmail,
      refreshTokenEncrypted: encryptField(result.refreshToken),
      calendarId: configuration.calendarId,
      scopes: result.scopes,
    });
    await writeAudit(req, {
      actorId: teacherId,
      event: 'google_calendar_connected',
      module: 'integrations',
      targetId: teacherId,
      details: { googleEmail: result.googleEmail, calendarId: configuration.calendarId },
    });
    return res.redirect(302, buildTeacherIntegrationRedirect(process.env, {
      status: 'connected',
    }) || '/teacher/dashboard?google=connected');
  } catch (error) {
    console.error('Google Calendar connection failed:', error.message);
    if (teacherId) {
      try {
        await writeAudit(req, {
          actorId: teacherId,
          event: 'google_calendar_connection_failed',
          module: 'integrations',
          targetId: teacherId,
          details: { error: String(error.message).slice(0, 300) },
        });
      } catch (auditError) {
        console.error('Google Calendar connection audit failed:', auditError.message);
      }
    }
    return res.redirect(302, buildTeacherIntegrationRedirect(process.env, {
      status: 'error',
      message: error.message,
    }) || '/teacher/dashboard?google=error');
  }
});

teacherRouter.post('/integrations/google/disconnect', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    const credential = await deleteTeacherMeetingCredential(req.auth.id);
    if (credential?.refresh_token_encrypted) {
      try {
        await revokeGoogleToken({ token: decryptField(credential.refresh_token_encrypted) });
      } catch (error) {
        if (!error.message.includes('FIELD_ENCRYPTION_KEY')) {
          console.error('Google token revocation failed:', error.message);
        }
      }
    }
    await writeAudit(req, {
      event: 'google_calendar_disconnected',
      module: 'integrations',
      targetId: req.auth.id,
      details: { googleEmail: credential?.google_email ?? null },
    });
    return res.json({
      disconnected: Boolean(credential),
      googleEmail: credential?.google_email ?? null,
    });
  } catch (error) {
    return next(error);
  }
});

const manualMeetingLinkSchema = z.object({
  meetingUrl: z.string().trim().max(500).url().refine((value) => {
    try {
      return new URL(value).protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Enter a full HTTPS meeting link.'),
});

teacherRouter.post('/sessions/:id/meeting-link', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success) {
      return res.status(404).json({ error: 'Class session not found.' });
    }
    const parsed = manualMeetingLinkSchema.safeParse(req.body ?? {});
    if (!parsed.success) return validationError(res, parsed);
    const row = await loadSession(req.auth.id, req.params.id);
    if (!row) return res.status(404).json({ error: 'Class session not found.' });

    const result = await setManualMeetingLink(row.id, parsed.data.meetingUrl);
    if (result.status === 'not_found') return res.status(404).json({ error: result.error });
    if (result.status === 'unavailable') return res.status(409).json({ error: result.error });
    await writeAudit(req, {
      event: 'class_meeting_link_manual',
      module: 'live_classes',
      targetId: row.id,
      details: { meetingUrl: parsed.data.meetingUrl },
    });
    return res.json({
      status: 'created',
      joinUrl: result.joinUrl,
      warning: result.warning ?? null,
      session: result.session ? sessionPayload(result.session) : null,
    });
  } catch (error) {
    return next(error);
  }
});

teacherRouter.delete('/sessions/:id/meeting-link', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success) {
      return res.status(404).json({ error: 'Class session not found.' });
    }
    const row = await loadSession(req.auth.id, req.params.id);
    if (!row) return res.status(404).json({ error: 'Class session not found.' });
    const result = await clearManualMeetingLink(row.id);
    if (result.status === 'not_found') return res.status(404).json({ error: result.error });
    if (result.status === 'not_manual') return res.status(409).json({ error: result.error });
    await writeAudit(req, {
      event: 'class_meeting_link_manual_cleared',
      module: 'live_classes',
      targetId: row.id,
    });
    return res.json({ status: 'cleared', session: result.session ? sessionPayload(result.session) : null });
  } catch (error) {
    return next(error);
  }
});

teacherRouter.get('/availability', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, teacher_id, weekday, to_char(start_time, 'HH24:MI') AS start_time,
              to_char(end_time, 'HH24:MI') AS end_time, subject, hourly_rate
       FROM teacher_availability
       WHERE teacher_id = $1
       ORDER BY weekday, start_time`,
      [req.auth.id],
    );
    return res.json({
      items: rows.map((row) => ({
        id: row.id,
        teacher_id: row.teacher_id,
        day_of_week: row.weekday,
        start_time: row.start_time,
        end_time: row.end_time,
        subject: row.subject ?? null,
        hourly_rate: row.hourly_rate === null ? null : Number(row.hourly_rate),
      })),
    });
  } catch (error) {
    return next(error);
  }
});

const availabilitySchema = z.object({
  slots: z
    .array(
      z
        .object({
          day_of_week: z.number().int().min(0).max(6),
          start_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
          end_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
          subject: z.string().trim().min(1).max(120).nullable().optional(),
          hourlyRate: z.number().min(0).max(4999),
        })
        .refine((slot) => slot.end_time > slot.start_time, { message: 'Each slot must end after it starts.' }),
    )
    .max(50),
});

teacherRouter.put('/availability', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  const parsed = availabilitySchema.safeParse(req.body ?? {});
  if (!parsed.success) return validationError(res, parsed);
  const slots = parsed.data.slots;
  const seen = new Set();
  for (const slot of slots) {
    const key = `${slot.day_of_week}|${slot.start_time}|${slot.end_time}`;
    if (seen.has(key)) return res.status(400).json({ error: 'Availability contains duplicate slots.' });
    seen.add(key);
  }
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('DELETE FROM teacher_availability WHERE teacher_id = $1', [req.auth.id]);
    for (const slot of slots) {
      await client.query(
        `INSERT INTO teacher_availability (teacher_id, weekday, start_time, end_time, subject, hourly_rate)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [req.auth.id, slot.day_of_week, slot.start_time, slot.end_time, slot.subject ?? null, slot.hourlyRate],
      );
    }
    await client.query('COMMIT');
    await writeAudit(req, {
      actorId: req.auth.id,
      event: 'teacher_availability_updated',
      module: 'availability',
      targetId: req.auth.id,
      details: { slots: slots.length },
    });
    const { rows } = await pool.query(
      `SELECT id, teacher_id, weekday, to_char(start_time, 'HH24:MI') AS start_time,
              to_char(end_time, 'HH24:MI') AS end_time, subject, hourly_rate
       FROM teacher_availability
       WHERE teacher_id = $1
       ORDER BY weekday, start_time`,
      [req.auth.id],
    );
    return res.json({
      items: rows.map((row) => ({
        id: row.id,
        teacher_id: row.teacher_id,
        day_of_week: row.weekday,
        start_time: row.start_time,
        end_time: row.end_time,
        subject: row.subject ?? null,
        hourly_rate: row.hourly_rate === null ? null : Number(row.hourly_rate),
      })),
    });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

teacherRouter.get('/bookings', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) return validationError(res, parsed);
    const statuses = parseStatusFilter(parsed.data.status, BOOKING_STATUSES);
    if (statuses === undefined) return res.status(400).json({ error: 'Unknown booking status filter.' });
    const items = await listBookings(req.auth.id, {
      statuses,
      from: parsed.data.from,
      to: parsed.data.to,
      limit: parsed.data.limit,
    });
    return res.json({ items, bookings: items });
  } catch (error) {
    return next(error);
  }
});

async function decideBooking(req, res, next, id, action) {
  if (!idSchema.safeParse(id).success) return res.status(404).json({ error: 'Booking not found.' });
  const status = action === 'approve' ? 'approved' : 'rejected';
  try {
    const { rows } = await pool.query(
      `UPDATE bookings b SET status = $2
       WHERE b.id = $1 AND b.teacher_id = $3 AND b.status = 'pending'
       RETURNING id`,
      [id, status, req.auth.id],
    );
    if (!rows.length) {
      return res.status(400).json({ error: 'Only your own pending bookings can be decided.' });
    }
    await writeAudit(req, {
      actorId: req.auth.id,
      event: `booking_${action}d`,
      module: 'bookings',
      targetId: id,
    });
    const { rows: bookingRows } = await pool.query(
      `SELECT ${bookingRowSql()}
       FROM bookings b JOIN users s ON s.id = b.student_id
       WHERE b.id = $1`,
      [id],
    );
    const booking = bookingRows[0];
    if (action === 'approve') {
      // Reserve the class session now. The meeting link is created only after
      // payment so a Google Calendar invitation is never sent for an unpaid
      // booking. Non-Calendar providers can prepare their room in advance.
      let { rows: sessionRows } = await pool.query('SELECT id FROM class_sessions WHERE booking_id = $1', [id]);
      if (!sessionRows.length) {
        sessionRows = (await pool.query(
          `INSERT INTO class_sessions (booking_id, meeting_provider, status)
           VALUES ($1, $2, 'scheduled') RETURNING id`,
          [id, selectedMeetingProviderId()],
        )).rows;
      }
      if (selectedMeetingProviderId() !== 'google_calendar') {
        try {
          await ensureSessionMeeting(sessionRows[0].id, { allowBeforeStart: true });
        } catch (error) {
          console.error('Advance meeting creation failed:', error.message);
        }
      }
    }
    const personResult = await pool.query(
      `SELECT u.id, u.name, u.email, u.phone, u.role
       FROM users u WHERE u.id = ANY($1::uuid[])`,
      [[booking.student_id, booking.teacher_id]],
    );
    const studentRecipient = personResult.rows.find((row) => row.role === 'student');
    void sendBookingDetails(pool, studentRecipient ? [studentRecipient] : [], {
      bookingId: booking.id,
      kind: action === 'approve' ? 'booking_approved' : 'booking_rejected',
      studentName: personResult.rows.find((row) => row.role === 'student')?.name ?? 'Student',
      teacherName: personResult.rows.find((row) => row.role === 'teacher')?.name ?? 'your teacher',
      date: booking.date,
      startTime: booking.start_time,
      endTime: booking.end_time,
      amount: Number(booking.amount),
      meetingUrl: null,
    }).catch((error) => console.error('Booking decision notification failed:', error.message));
    return res.json({ booking: bookingPayload(bookingRows[0]) });
  } catch (error) {
    return next(error);
  }
}

teacherRouter.post('/bookings/:id/approve', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  return decideBooking(req, res, next, req.params.id, 'approve');
});

teacherRouter.post('/bookings/:id/reject', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  return decideBooking(req, res, next, req.params.id, 'reject');
});

const decisionSchema = z.object({ action: z.enum(['approve', 'reject']) });

teacherRouter.patch('/bookings/:id', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  const parsed = decisionSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'Send action: approve or reject.' });
  return decideBooking(req, res, next, req.params.id, parsed.data.action);
});

teacherRouter.get('/sessions', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) return validationError(res, parsed);
    const statuses = parseStatusFilter(parsed.data.status, SESSION_STATUSES);
    if (statuses === undefined) return res.status(400).json({ error: 'Unknown session status filter.' });
    const clauses = ['b.teacher_id = $1'];
    const params = [req.auth.id];
    if (statuses) {
      params.push(statuses);
      clauses.push(`cs.status = ANY($${params.length})`);
    }
    if (parsed.data.from) {
      params.push(parsed.data.from);
      clauses.push(`b.starts_at >= $${params.length}`);
    }
    if (parsed.data.to) {
      params.push(parsed.data.to);
      clauses.push(`b.starts_at < $${params.length}`);
    }
    let limitClause = '';
    if (parsed.data.limit) {
      params.push(parsed.data.limit);
      limitClause = `LIMIT $${params.length}`;
    }
    const { rows } = await pool.query(
      `SELECT ${sessionRowSql()}
       FROM class_sessions cs
       JOIN bookings b ON b.id = cs.booking_id
       JOIN users s ON s.id = b.student_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY b.starts_at DESC
       ${limitClause}`,
      params,
    );
    return res.json({ items: rows.map(sessionPayload) });
  } catch (error) {
    return next(error);
  }
});

teacherRouter.get('/sessions/:id', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success) {
      return res.status(404).json({ error: 'Class session not found.' });
    }
    const row = await loadSession(req.auth.id, req.params.id);
    if (!row) return res.status(404).json({ error: 'Class session not found.' });
    const { rows: attendanceRows } = await pool.query(
      `SELECT ar.id, ar.session_id, ar.user_id, u.name AS user_name, ar.joined_at, ar.left_at
       FROM attendance_records ar JOIN users u ON u.id = ar.user_id
       WHERE ar.session_id = $1
       ORDER BY ar.joined_at NULLS LAST, u.name`,
      [row.id],
    );
    return res.json({ session: sessionPayload(row), attendance: attendanceRows });
  } catch (error) {
    return next(error);
  }
});

teacherRouter.post('/sessions/:id/meeting', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success) {
      return res.status(404).json({ error: 'Class session not found.' });
    }
    const row = await loadSession(req.auth.id, req.params.id);
    if (!row) return res.status(404).json({ error: 'Class session not found.' });
    if (['cancelled', 'completed'].includes(row.status)) {
      return res.status(400).json({ error: 'This class is no longer available to join.' });
    }
    if (!['paid', 'completed'].includes(row.booking_status)) {
      return res.status(403).json({ error: 'The student has not paid for this class yet.' });
    }

    const result = await ensureSessionMeeting(row.id, { allowBeforeStart: true });
    const httpStatus = result.status === 'not_found' ? 404
      : result.status === 'not_configured' ? 503
        : ['teacher_not_connected', 'creating', 'busy'].includes(result.status) ? 409
          : ['failed', 'unknown'].includes(result.status) ? 502
            : result.status === 'unavailable' ? 400
              : 200;
    const joinUrl = result.joinUrl ?? result.session?.meeting_url ?? null;
    return res.status(httpStatus).json({
      status: result.status,
      joinUrl,
      jaas: jaasJoinDetails({ joinUrl, user: req.auth, moderator: true }),
      meetingId: result.meetingId ?? null,
      error: result.error ?? null,
      missingKeys: result.missingKeys ?? [],
    });
  } catch (error) {
    return next(error);
  }
});

async function ensureMeeting(row) {
  if (row.meeting_url) return row;
  // Calendar invitations are only created for paid classes. Starting an
  // approved-but-unpaid session must never email the student a Meet invite.
  if (selectedMeetingProviderId() === 'google_calendar' && !['paid', 'completed'].includes(row.booking_status)) {
    return row;
  }
  await ensureSessionMeeting(row.id);
  return (await loadSession(row.teacher_id, row.id)) ?? row;
}

teacherRouter.post('/sessions/:id/start', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success) {
      return res.status(404).json({ error: 'Class session not found.' });
    }
    let row = await loadSession(req.auth.id, req.params.id);
    if (!row) return res.status(404).json({ error: 'Class session not found.' });
    if (row.status !== 'scheduled') {
      return res.status(400).json({ error: 'Only a scheduled class session can be started.' });
    }
    try {
      row = await ensureMeeting(row);
    } catch (error) {
      console.error('Teacher meeting creation failed:', error.message);
      row = (await loadSession(req.auth.id, req.params.id)) ?? row;
    }
    if (!row) return res.status(404).json({ error: 'Class session not found.' });
    const { rows } = await pool.query(
      `UPDATE class_sessions
       SET status = 'ongoing', started_at = now()
       WHERE id = $1 AND status = 'scheduled'
       RETURNING id`,
      [row.id],
    );
    if (!rows.length) {
      return res.status(400).json({ error: 'Only a scheduled class session can be started.' });
    }
    await pool.query(
      `INSERT INTO attendance_records (session_id, user_id, joined_at)
       VALUES ($1, $2, now())
       ON CONFLICT (session_id, user_id) DO UPDATE SET joined_at = COALESCE(attendance_records.joined_at, now())`,
      [row.id, req.auth.id],
    );
    await writeAudit(req, {
      actorId: req.auth.id,
      event: 'class_session_started',
      module: 'live_classes',
      targetId: row.id,
    });
    return res.json({ session: sessionPayload(await loadSession(req.auth.id, row.id)) });
  } catch (error) {
    return next(error);
  }
});

teacherRouter.post('/sessions/:id/end', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  const client = await pool.connect();
  try {
    if (!idSchema.safeParse(req.params.id).success) {
      return res.status(404).json({ error: 'Class session not found.' });
    }
    await client.query('BEGIN');
    const { rows } = await client.query(
      `SELECT cs.id, cs.status, cs.booking_id
       FROM class_sessions cs JOIN bookings b ON b.id = cs.booking_id
       WHERE cs.id = $1 AND b.teacher_id = $2
       FOR UPDATE OF cs`,
      [req.params.id, req.auth.id],
    );
    if (!rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({ error: 'Class session not found.' });
    }
    const session = rows[0];
    if (!['scheduled', 'ongoing'].includes(session.status)) {
      await client.query('ROLLBACK');
      return res.status(400).json({ error: 'Only a scheduled or ongoing class session can be ended.' });
    }
    await client.query(
      `UPDATE class_sessions
       SET status = 'completed', started_at = COALESCE(started_at, now()), ended_at = now()
       WHERE id = $1`,
      [session.id],
    );
    await client.query(
      `UPDATE bookings SET status = 'completed'
       WHERE id = $1 AND status IN ('paid', 'completed')`,
      [session.booking_id],
    );
    await client.query(
      `INSERT INTO attendance_records (session_id, user_id, left_at)
       VALUES ($1, $2, now())
       ON CONFLICT (session_id, user_id) DO UPDATE SET left_at = now()`,
      [session.id, req.auth.id],
    );
    await client.query('COMMIT');
    await writeAudit(req, {
      actorId: req.auth.id,
      event: 'class_session_ended',
      module: 'live_classes',
      targetId: session.id,
    });
    return res.json({ session: sessionPayload(await loadSession(req.auth.id, session.id)) });
  } catch (error) {
    await client.query('ROLLBACK');
    return next(error);
  } finally {
    client.release();
  }
});

const consentSchema = z.object({ consent: z.boolean() });

teacherRouter.patch('/sessions/:id/recording-consent', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success) {
      return res.status(404).json({ error: 'Class session not found.' });
    }
    const parsed = consentSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(400).json({ error: 'Send consent as true or false.' });
    const { rows } = await pool.query(
      `UPDATE class_sessions cs SET recording_consent = $3
       FROM bookings b
       WHERE cs.id = $1 AND cs.booking_id = b.id AND b.teacher_id = $2
       RETURNING cs.id`,
      [req.params.id, req.auth.id, parsed.data.consent],
    );
    if (!rows.length) return res.status(404).json({ error: 'Class session not found.' });
    await writeAudit(req, {
      actorId: req.auth.id,
      event: 'recording_consent_updated',
      module: 'live_classes',
      targetId: req.params.id,
      details: { consent: parsed.data.consent },
    });
    return res.json({ session: sessionPayload(await loadSession(req.auth.id, req.params.id)) });
  } catch (error) {
    return next(error);
  }
});

const recordingSchema = z.object({
  url: z.string().trim().url().refine((value) => {
    try {
      return ['http:', 'https:'].includes(new URL(value).protocol);
    } catch {
      return false;
    }
  }, 'Use an http(s) recording link.').nullable(),
});

teacherRouter.patch('/sessions/:id/recording', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success) {
      return res.status(404).json({ error: 'Class session not found.' });
    }
    const parsed = recordingSchema.safeParse(req.body ?? {});
    if (!parsed.success) return validationError(res, parsed);

    const { rows } = await pool.query(
      `UPDATE class_sessions cs
       SET recording_url = $3
       FROM bookings b
       WHERE cs.id = $1 AND cs.booking_id = b.id AND b.teacher_id = $2
         AND cs.recording_consent = true AND cs.status <> 'cancelled'
       RETURNING cs.id`,
      [req.params.id, req.auth.id, parsed.data.url],
    );
    if (!rows.length) {
      return res.status(409).json({ error: 'Enable recording consent for this class before saving a link.' });
    }
    await writeAudit(req, {
      actorId: req.auth.id,
      event: parsed.data.url ? 'recording_link_saved' : 'recording_link_removed',
      module: 'live_classes',
      targetId: req.params.id,
    });
    return res.json({ session: sessionPayload(await loadSession(req.auth.id, req.params.id)) });
  } catch (error) {
    return next(error);
  }
});

teacherRouter.get('/chat/messages', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    const room = req.query.room ?? 'global';
    if (room !== 'global') return res.status(400).json({ error: 'Only the global room is open to teachers.' });
    const { rows } = await pool.query(
      `SELECT m.id, m.sender_id, u.name AS sender_name, u.role AS sender_role, m.content, m.created_at
       FROM chat_messages m JOIN users u ON u.id = m.sender_id
       WHERE m.room = $1 AND m.status = 'visible'
       ORDER BY m.created_at DESC LIMIT 50`,
      [room],
    );
    return res.json({ messages: rows.reverse() });
  } catch (error) {
    return next(error);
  }
});

teacherRouter.get('/feedback', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT f.id, f.booking_id, f.student_id, u.name AS student_name, f.teacher_id,
              f.rating, f.testimony_text, f.allow_display, f.created_at
       FROM feedback f JOIN users u ON u.id = f.student_id
       WHERE f.teacher_id = $1
       ORDER BY f.created_at DESC
       LIMIT 200`,
      [req.auth.id],
    );
    return res.json({ items: rows });
  } catch (error) {
    return next(error);
  }
});

teacherRouter.get('/dashboard/stats', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT
        (SELECT COUNT(*)::int FROM bookings WHERE teacher_id = $1) AS total_bookings,
        (SELECT COUNT(*)::int FROM bookings WHERE teacher_id = $1 AND status = 'pending') AS pending_bookings,
        (SELECT COUNT(*)::int FROM class_sessions cs JOIN bookings b ON b.id = cs.booking_id
          WHERE b.teacher_id = $1 AND cs.status = 'scheduled') AS upcoming_sessions,
        (SELECT COUNT(*)::int FROM class_sessions cs JOIN bookings b ON b.id = cs.booking_id
          WHERE b.teacher_id = $1 AND cs.status = 'completed') AS completed_sessions,
        (SELECT COALESCE(SUM(amount), 0) FROM bookings
          WHERE teacher_id = $1 AND status IN ('paid', 'completed')) AS total_earnings,
        (SELECT COALESCE(ROUND(AVG(rating)::numeric, 2), 0) FROM feedback
          WHERE teacher_id = $1) AS average_rating`,
      [req.auth.id],
    );
    const row = rows[0];
    return res.json({
      stats: {
        totalBookings: row.total_bookings,
        pendingBookings: row.pending_bookings,
        upcomingSessions: row.upcoming_sessions,
        completedSessions: row.completed_sessions,
        totalEarnings: Number(row.total_earnings),
        averageRating: Number(row.average_rating),
      },
    });
  } catch (error) {
    return next(error);
  }
});

// Teacher-initiated cleanup. Only their own sessions; always audited.
teacherRouter.delete('/sessions/:id', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success) {
      return res.status(404).json({ error: 'Class session not found.' });
    }
    const { rows } = await pool.query(
      `SELECT cs.id, cs.booking_id
       FROM class_sessions cs
       JOIN bookings b ON b.id = cs.booking_id
       WHERE cs.id = $1 AND b.teacher_id = $2`,
      [req.params.id, req.auth.id],
    );
    if (!rows.length) return res.status(404).json({ error: 'Class session not found.' });
    const meeting = await cancelSessionMeeting(rows[0].id, {
      reason: 'The teacher deleted the class session.',
    });
    await pool.query('DELETE FROM class_sessions WHERE id = $1', [rows[0].id]);
    await writeAudit(req, {
      actorId: req.auth.id,
      event: 'class_session_deleted',
      module: 'live_classes',
      targetId: rows[0].id,
      details: {
        bookingId: rows[0].booking_id,
        calendarEventDeleted: meeting.calendarEventDeleted ?? false,
        calendarError: meeting.error ?? null,
      },
    });
    return res.json({
      message: 'Class session deleted.',
      calendarEventDeleted: meeting.calendarEventDeleted ?? false,
      calendarWarning: meeting.error ?? null,
    });
  } catch (error) {
    return next(error);
  }
});

// Clears a stored recording regardless of the consent flag, so a teacher can
// always withdraw a recording they no longer want published.
teacherRouter.delete('/sessions/:id/recording', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success) {
      return res.status(404).json({ error: 'Class session not found.' });
    }
    const { rows } = await pool.query(
      `UPDATE class_sessions cs
       SET recording_url = NULL
       FROM bookings b
       WHERE cs.id = $1 AND cs.booking_id = b.id AND b.teacher_id = $2
       RETURNING cs.id`,
      [req.params.id, req.auth.id],
    );
    if (!rows.length) return res.status(404).json({ error: 'Class session not found.' });
    await writeAudit(req, {
      actorId: req.auth.id,
      event: 'recording_deleted',
      module: 'live_classes',
      targetId: req.params.id,
    });
    return res.json({ message: 'Recording removed.' });
  } catch (error) {
    return next(error);
  }
});

// Teacher can cancel a scheduled class or terminate an ongoing one.
teacherRouter.post('/sessions/:id/cancel', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success) {
      return res.status(404).json({ error: 'Class session not found.' });
    }
    const { rows } = await pool.query(
      `UPDATE class_sessions cs
       SET status = 'cancelled'
       FROM bookings b
       WHERE cs.id = $1 AND cs.booking_id = b.id AND b.teacher_id = $2
         AND cs.status IN ('scheduled', 'ongoing')
       RETURNING cs.id`,
      [req.params.id, req.auth.id],
    );
    if (!rows.length) return res.status(404).json({ error: 'Class session not found or already ended.' });
    await pool.query(
      `UPDATE bookings SET status = 'cancelled'
       WHERE id = (SELECT booking_id FROM class_sessions WHERE id = $1)
         AND status IN ('pending', 'approved')`,
      [req.params.id],
    );
    const meeting = await cancelSessionMeeting(req.params.id, {
      reason: 'The teacher cancelled the class.',
    });
    await writeAudit(req, {
      actorId: req.auth.id,
      event: 'class_session_cancelled',
      module: 'live_classes',
      targetId: req.params.id,
      details: {
        calendarEventDeleted: meeting.calendarEventDeleted ?? false,
        calendarError: meeting.error ?? null,
      },
    });
    return res.json({
      message: 'Class cancelled.',
      calendarEventDeleted: meeting.calendarEventDeleted ?? false,
      calendarWarning: meeting.error ?? null,
    });
  } catch (error) {
    return next(error);
  }
});


const MAX_RECORDING_BYTES = 26_214_400;

teacherRouter.post('/sessions/:id/recording/file', requireAuthenticatedUser, requireTeacher, express.json({ limit: '40mb' }), async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success) return res.status(404).json({ error: 'Class session not found.' });
    const input = z.object({
      data: z.string().min(1),
      filename: z.string().trim().min(1).max(120).optional(),
      mimeType: z.string().trim().min(1).max(80).optional(),
    }).safeParse(req.body ?? {});
    if (!input.success) return validationError(res, input.error);

    const buffer = Buffer.from(input.data.data, 'base64');
    if (!buffer.length || buffer.length > MAX_RECORDING_BYTES) {
      return res.status(413).json({ error: 'Recording must be between 1 byte and 25 MB. Keep classes short or use a lower resolution.' });
    }
    const { rows } = await pool.query(
      `SELECT cs.id FROM class_sessions cs JOIN bookings b ON b.id = cs.booking_id
       WHERE cs.id = $1 AND b.teacher_id = $2`,
      [req.params.id, req.auth.id],
    );
    if (!rows.length) return res.status(404).json({ error: 'Class session not found.' });

    const filename = (input.data.filename ?? 'class-recording.webm').replace(/[^a-zA-Z0-9._-]/g, '_');
    const mimeType = input.data.mimeType ?? 'video/webm';
    await pool.query(
      `INSERT INTO class_recordings (session_id, teacher_id, filename, mime_type, size_bytes, content)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (session_id) DO UPDATE SET filename = EXCLUDED.filename,
         mime_type = EXCLUDED.mime_type, size_bytes = EXCLUDED.size_bytes,
         content = EXCLUDED.content, created_at = now()`,
      [req.params.id, req.auth.id, filename, mimeType, buffer.length, buffer],
    );
    const url = `/api/sessions/${req.params.id}/recording/file`;
    await pool.query(
      `UPDATE class_sessions SET recording_url = $2, recording_consent = true WHERE id = $1`,
      [req.params.id, url],
    );
    await writeAudit(req, {
      actorId: req.auth.id, event: 'recording_uploaded', module: 'live_classes',
      targetId: req.params.id, details: { bytes: buffer.length },
    });
    return res.status(201).json({ url, sizeBytes: buffer.length, filename });
  } catch (error) { return next(error); }
});

teacherRouter.get('/sessions/:id/recording/file', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    const { rows } = await pool.query(
      `SELECT r.content, r.mime_type, r.filename
       FROM class_recordings r JOIN bookings b ON b.id = (SELECT booking_id FROM class_sessions WHERE id = r.session_id)
       WHERE r.session_id = $1 AND r.teacher_id = $2`,
      [req.params.id, req.auth.id],
    );
    if (!rows.length) return res.status(404).json({ error: 'Recording not found.' });
    const row = rows[0];
    res.set('Content-Type', row.mime_type);
    res.set('Content-Disposition', `inline; filename="${String(row.filename).replace(/[^a-zA-Z0-9._-]/g, '_')}"`);
    return res.send(row.content);
  } catch (error) { return next(error); }
});

function materialPayload(row) {
  return {
    id: row.id,
    session_id: row.session_id,
    title: row.title,
    description: row.description,
    filename: row.filename,
    mime_type: row.mime_type,
    size_bytes: Number(row.size_bytes),
    external_url: row.external_url,
    has_file: row.has_file === true,
    created_at: row.created_at,
  };
}

function decodeMaterialHeader(value) {
  if (typeof value !== 'string' || !value.trim()) return '';
  try {
    return decodeURIComponent(value).trim();
  } catch {
    return value.trim();
  }
}

const materialLinkSchema = z.object({
  title: z.string().trim().min(1).max(160),
  description: z.string().trim().max(1000).optional().default(''),
  external_url: z.string().trim().url().refine((value) => /^https?:\/\//i.test(value), 'Only http(s) links are allowed.'),
});

teacherRouter.get('/sessions/:id/materials', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success) {
      return res.status(404).json({ error: 'Class session not found.' });
    }
    const session = await loadSession(req.auth.id, req.params.id);
    if (!session) return res.status(404).json({ error: 'Class session not found.' });
    const { rows } = await pool.query(
      `SELECT id, session_id, title, description, filename, mime_type, size_bytes, external_url,
              content IS NOT NULL AS has_file, created_at
       FROM class_materials WHERE session_id = $1 ORDER BY created_at DESC`,
      [session.id],
    );
    return res.json({ materials: rows.map(materialPayload) });
  } catch (error) {
    return next(error);
  }
});

teacherRouter.post('/sessions/:id/materials', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success) {
      return res.status(404).json({ error: 'Class session not found.' });
    }
    const parsed = materialLinkSchema.safeParse(req.body);
    if (!parsed.success) return validationError(res, parsed);
    const session = await loadSession(req.auth.id, req.params.id);
    if (!session) return res.status(404).json({ error: 'Class session not found.' });
    const { rows } = await pool.query(
      `INSERT INTO class_materials (session_id, teacher_id, title, description, external_url)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING id, session_id, title, description, filename, mime_type, size_bytes, external_url,
                 content IS NOT NULL AS has_file, created_at`,
      [session.id, req.auth.id, parsed.data.title, parsed.data.description, parsed.data.external_url],
    );
    return res.status(201).json({ material: materialPayload(rows[0]) });
  } catch (error) {
    return next(error);
  }
});

teacherRouter.post(
  '/sessions/:id/materials/file',
  express.raw({ type: 'application/octet-stream', limit: '10mb' }),
  requireAuthenticatedUser,
  requireTeacher,
  async (req, res, next) => {
    try {
      if (!idSchema.safeParse(req.params.id).success) {
        return res.status(404).json({ error: 'Class session not found.' });
      }
      const session = await loadSession(req.auth.id, req.params.id);
      if (!session) return res.status(404).json({ error: 'Class session not found.' });
      if (!Buffer.isBuffer(req.body) || !req.body.length) {
        return res.status(400).json({ error: 'Choose a file to upload.' });
      }
      if (req.body.length > 10485760) {
        return res.status(413).json({ error: 'Study materials must be 10 MB or smaller.' });
      }
      const title = decodeMaterialHeader(req.get('x-material-title'));
      if (!title || title.length > 160) {
        return res.status(400).json({ error: 'A material title of 1-160 characters is required.' });
      }
      const description = decodeMaterialHeader(req.get('x-material-description')).slice(0, 1000);
      const filename = decodeMaterialHeader(req.get('x-filename')).replace(/[^a-zA-Z0-9._ -]/g, '_').slice(0, 180) || 'material';
      const mimeType = decodeMaterialHeader(req.get('x-material-mime')).slice(0, 120) || 'application/octet-stream';
      const { rows } = await pool.query(
        `INSERT INTO class_materials (session_id, teacher_id, title, description, filename, mime_type, size_bytes, content)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING id, session_id, title, description, filename, mime_type, size_bytes, external_url,
                   content IS NOT NULL AS has_file, created_at`,
        [session.id, req.auth.id, title, description, filename, mimeType, req.body.length, req.body],
      );
      return res.status(201).json({ material: materialPayload(rows[0]) });
    } catch (error) {
      return next(error);
    }
  },
);

teacherRouter.get('/sessions/:id/materials/:materialId/file', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success || !idSchema.safeParse(req.params.materialId).success) {
      return res.status(404).json({ error: 'Study material not found.' });
    }
    const session = await loadSession(req.auth.id, req.params.id);
    if (!session) return res.status(404).json({ error: 'Class session not found.' });
    const { rows } = await pool.query(
      `SELECT filename, mime_type, content FROM class_materials
       WHERE id = $1 AND session_id = $2`,
      [req.params.materialId, session.id],
    );
    const row = rows[0];
    if (!row || !row.content) return res.status(404).json({ error: 'Study material not found.' });
    res.set('Content-Type', row.mime_type);
    res.set('Content-Disposition', `inline; filename="${String(row.filename).replace(/[^a-zA-Z0-9._-]/g, '_')}"`);
    return res.send(row.content);
  } catch (error) {
    return next(error);
  }
});

teacherRouter.delete('/sessions/:id/materials/:materialId', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success || !idSchema.safeParse(req.params.materialId).success) {
      return res.status(404).json({ error: 'Study material not found.' });
    }
    const session = await loadSession(req.auth.id, req.params.id);
    if (!session) return res.status(404).json({ error: 'Class session not found.' });
    const { rows } = await pool.query(
      `DELETE FROM class_materials WHERE id = $1 AND session_id = $2 RETURNING id`,
      [req.params.materialId, session.id],
    );
    if (!rows.length) return res.status(404).json({ error: 'Study material not found.' });
    return res.json({ ok: true });
  } catch (error) {
    return next(error);
  }
});

teacherRouter.get('/sessions/:id/messages', requireAuthenticatedUser, requireTeacher, async (req, res, next) => {
  try {
    if (!idSchema.safeParse(req.params.id).success) {
      return res.status(404).json({ error: 'Class session not found.' });
    }
    const session = await loadSession(req.auth.id, req.params.id);
    if (!session) return res.status(404).json({ error: 'Class session not found.' });
    const { rows } = await pool.query(
      `SELECT m.id, m.session_id, m.sender_id, m.recipient_id, m.content, m.created_at, u.name AS sender_name
       FROM class_messages m JOIN users u ON u.id = m.sender_id
       WHERE m.session_id = $1 ORDER BY m.created_at DESC LIMIT 100`,
      [session.id],
    );
    return res.json({ messages: rows.reverse().map((row) => ({ ...row, sender_role: row.sender_id === session.teacher_id ? 'teacher' : 'student' })) });
  } catch (error) {
    return next(error);
  }
});
