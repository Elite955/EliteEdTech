import { pool } from '../db/pool.js';
import { createSelectedMeeting, meetingProviderConfigurationStatus, selectedMeetingProviderId } from './provider.js';
import {
  loadTeacherMeetingCredential,
  markTeacherCredentialRevoked,
  touchTeacherCredential,
} from './credentials.js';
import {
  deleteGoogleCalendarEvent,
  findGoogleCalendarEventBySessionId,
  getGoogleCalendarEvent,
  patchGoogleCalendarEvent,
  refreshGoogleAccessToken,
  waitForGoogleMeetLink,
} from '../integrations/googleCalendar.js';
import { notificationConfiguration, sendBookingDetails } from '../notifications/notifier.js';

const IST_ZONE = 'Asia/Kolkata';

const sessionSql = `
  SELECT cs.id, cs.booking_id, cs.status AS session_status, cs.meeting_provider, cs.meeting_url,
         cs.meeting_creation_status, cs.meeting_external_id, cs.meeting_calendar_id,
         cs.meeting_organizer_id, cs.meeting_code, cs.meeting_created_at, cs.meeting_last_error,
         cs.started_at, cs.ended_at,
         b.status AS booking_status, b.starts_at, b.ends_at, b.amount,
         s.id AS student_id, s.name AS student_name, s.email AS student_email, s.phone AS student_phone,
         t.id AS teacher_id, t.name AS teacher_name, t.email AS teacher_email, t.phone AS teacher_phone
  FROM class_sessions cs
  JOIN bookings b ON b.id = cs.booking_id
  JOIN users s ON s.id = b.student_id
  JOIN users t ON t.id = b.teacher_id
`;

const meetingCheckSql = `
  SELECT cs.id, cs.booking_id, cs.status AS session_status, cs.meeting_provider, cs.meeting_url,
         cs.meeting_creation_status, cs.meeting_external_id, cs.meeting_calendar_id,
         cs.meeting_organizer_id, cs.meeting_code, cs.meeting_created_at, cs.meeting_last_error,
         cs.started_at, cs.ended_at,
         b.status AS booking_status, b.starts_at, b.ends_at, b.amount,
         s.id AS student_id, s.name AS student_name, s.email AS student_email, s.phone AS student_phone,
         t.id AS teacher_id, t.name AS teacher_name, t.email AS teacher_email, t.phone AS teacher_phone,
         tmc.status AS teacher_calendar_status, tmc.google_email AS teacher_google_email,
         tmc.last_error AS teacher_calendar_error, tmc.connected_at AS teacher_calendar_connected_at
  FROM class_sessions cs
  JOIN bookings b ON b.id = cs.booking_id
  JOIN users s ON s.id = b.student_id
  JOIN users t ON t.id = b.teacher_id
  LEFT JOIN teacher_meeting_credentials tmc ON tmc.teacher_id = t.id
`;

async function loadSession(sessionId) {
  const { rows } = await pool.query(`${sessionSql} WHERE cs.id = $1`, [sessionId]);
  return rows[0] ?? null;
}

function durationMinutes(row) {
  return Math.max(15, Math.round((new Date(row.ends_at).getTime() - new Date(row.starts_at).getTime()) / 60000));
}

function displayDate(value) {
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric', month: 'short', year: 'numeric', timeZone: IST_ZONE,
  }).format(new Date(value));
}

function displayTime(value) {
  return new Intl.DateTimeFormat('en-IN', {
    hour: '2-digit', minute: '2-digit', hour12: false, timeZone: IST_ZONE,
  }).format(new Date(value));
}

function errorMessage(error) {
  return String(error?.message || 'The meeting provider request failed.').slice(0, 500);
}

function meetingFailureStatus(error) {
  return error?.outcomeUncertain || error?.eventId ? 'unknown' : 'failed';
}

export function meetingContext(row) {
  return {
    kind: 'join_details',
    bookingId: row.booking_id,
    studentName: row.student_name,
    teacherName: row.teacher_name,
    date: displayDate(row.starts_at),
    startTime: displayTime(row.starts_at),
    endTime: displayTime(row.ends_at),
    amount: Number(row.amount),
    meetingUrl: row.meeting_url,
  };
}

async function persistMeeting(sessionId, meeting) {
  await pool.query(
    `UPDATE class_sessions
     SET meeting_provider = $2, meeting_url = $3, meeting_creation_status = 'created',
         meeting_external_id = $4, meeting_calendar_id = $5, meeting_organizer_id = $6,
         meeting_code = $7, meeting_created_at = now(), meeting_last_error = NULL
     WHERE id = $1`,
    [
      sessionId,
      meeting.provider,
      meeting.joinUrl,
      meeting.eventId ?? meeting.id ?? null,
      meeting.calendarId ?? null,
      meeting.organizerId ?? null,
      meeting.meetingCode ?? null,
    ],
  );
}

async function recordMeetingFailure(sessionId, error) {
  await pool.query(
    `UPDATE class_sessions
     SET meeting_creation_status = $2,
         meeting_external_id = COALESCE($3, meeting_external_id),
         meeting_calendar_id = COALESCE($4, meeting_calendar_id),
         meeting_organizer_id = COALESCE($5, meeting_organizer_id),
         meeting_last_error = $6
     WHERE id = $1 AND meeting_url IS NULL`,
    [
      sessionId,
      meetingFailureStatus(error),
      error?.eventId ?? null,
      error?.calendarId ?? null,
      error?.organizerId ?? null,
      errorMessage(error),
    ],
  );
}

async function teacherCredentialForSession(row) {
  const credential = await loadTeacherMeetingCredential(row.teacher_id);
  if (!credential) {
    return {
      credential: null,
      error: 'The teacher has not connected Google Calendar. Ask the teacher to connect it in their profile, or paste a meeting link manually.',
    };
  }
  if (credential.status !== 'connected') {
    return {
      credential: null,
      error: credential.status === 'revoked'
        ? 'The teacher’s Google Calendar access was revoked. Ask the teacher to reconnect it in their profile, or paste a meeting link manually.'
        : 'The teacher’s Google Calendar connection needs attention. Ask the teacher to reconnect it, or paste a meeting link manually.',
    };
  }
  if (!credential.refreshToken) {
    return {
      credential: null,
      error: credential.decryptionError
        ? 'The stored Google Calendar access could not be read. Ask the teacher to reconnect Google Calendar.'
        : 'The teacher’s Google Calendar connection is incomplete. Ask the teacher to reconnect it.',
    };
  }
  return { credential, error: null };
}

async function recoverCalendarMeeting(row, credential) {
  const accessToken = await refreshGoogleAccessToken({ refreshToken: credential.refreshToken });
  const calendarId = row.meeting_calendar_id || credential.calendarId || 'primary';
  let event = null;

  if (row.meeting_external_id) {
    try {
      event = await getGoogleCalendarEvent({
        accessToken, calendarId, eventId: row.meeting_external_id,
      });
    } catch (error) {
      if ([404, 410].includes(error?.status) || ['notFound', 'deleted'].includes(error?.code)) {
        return null;
      }
      throw error;
    }
  } else {
    event = await findGoogleCalendarEventBySessionId({
      accessToken, calendarId, sessionId: row.id,
    });
  }

  if (!event) return null;
  const ready = await waitForGoogleMeetLink({
    accessToken, calendarId, event, attempts: 1,
  });
  return {
    provider: 'google_calendar',
    eventId: ready.event.id,
    calendarId,
    joinUrl: ready.joinUrl,
    meetingCode: ready.meetingCode,
    organizerId: row.teacher_id,
  };
}

export async function ensureSessionMeeting(sessionId, { allowBeforeStart = false, testModeOnly = false } = {}) {
  const row = await loadSession(sessionId);
  if (!row) return { status: 'not_found', error: 'Class session not found.', session: null };
  if (row.meeting_url) return { status: 'existing', session: row };
  if (!['scheduled', 'ongoing'].includes(row.session_status)) {
    return { status: 'unavailable', error: 'This class is no longer scheduled.', session: row };
  }
  if (['cancelled', 'rejected'].includes(row.booking_status)) {
    return { status: 'unavailable', error: 'This booking is not active.', session: row };
  }
  if (!allowBeforeStart && Date.now() < new Date(row.starts_at).getTime()) {
    const seconds = Math.max(1, Math.ceil((new Date(row.starts_at).getTime() - Date.now()) / 1000));
    return {
      status: 'unavailable',
      error: `The session has not started yet. It starts in ${Math.floor(seconds / 60)}m ${seconds % 60}s.`,
      session: row,
    };
  }

  const providerId = selectedMeetingProviderId();
  const useTestConfiguration = testModeOnly;
  const providerConfiguration = meetingProviderConfigurationStatus({ testModeOnly: useTestConfiguration });
  if (!providerConfiguration.configured) {
    return {
      status: 'not_configured',
      error: `${providerConfiguration.title} is not configured.`,
      missingKeys: providerConfiguration.missingKeys,
      session: row,
    };
  }

  let credential = null;
  if (providerId === 'google_calendar') {
    const teacherCredential = await teacherCredentialForSession(row);
    if (!teacherCredential.credential) {
      await pool.query(
        `UPDATE class_sessions
         SET meeting_creation_status = 'failed', meeting_last_error = $2
         WHERE id = $1 AND meeting_url IS NULL`,
        [sessionId, teacherCredential.error],
      );
      return {
        status: 'teacher_not_connected',
        error: teacherCredential.error,
        session: await loadSession(sessionId),
      };
    }
    credential = teacherCredential.credential;
  }

  const shouldRecover = providerId === 'google_calendar'
    && (Boolean(row.meeting_external_id) || ['creating', 'unknown'].includes(row.meeting_creation_status));
  if (shouldRecover) {
    let recovered = null;
    let recoveryError = null;
    try {
      recovered = await recoverCalendarMeeting(row, credential);
    } catch (error) {
      recoveryError = error;
    }

    if (recovered) {
      await persistMeeting(sessionId, recovered);
      await touchTeacherCredential(row.teacher_id);
      return {
        status: 'created',
        joinUrl: recovered.joinUrl,
        meetingId: recovered.eventId,
        session: await loadSession(sessionId),
      };
    }
    if (recoveryError) {
      if (recoveryError.code === 'google_reconnect_required') {
        await markTeacherCredentialRevoked(row.teacher_id, recoveryError.message);
      }
      await recordMeetingFailure(sessionId, recoveryError);
      return {
        status: meetingFailureStatus(recoveryError),
        error: recoveryError.message,
        session: await loadSession(sessionId),
      };
    }
  }

  if (row.meeting_creation_status === 'creating') {
    return { status: 'creating', error: 'A meeting link is already being created.', session: row };
  }
  if (row.meeting_creation_status === 'unknown' && providerId !== 'google_calendar') {
    return {
      status: 'unknown',
      error: 'The meeting provider may have created a meeting, but did not confirm the response. Reconcile it with the provider before retrying.',
      session: row,
    };
  }

  const claim = await pool.query(
    `UPDATE class_sessions SET meeting_creation_status = 'creating'
     WHERE id = $1 AND meeting_url IS NULL
       AND meeting_creation_status IN ('not_created', 'failed', 'unknown')
     RETURNING id`,
    [sessionId],
  );
  if (!claim.rowCount) {
    const current = await loadSession(sessionId);
    return {
      status: current?.meeting_url ? 'existing' : current?.meeting_creation_status === 'creating' ? 'creating' : 'busy',
      error: current?.meeting_url ? null : 'A meeting link could not be created right now.',
      session: current,
    };
  }

  try {
    const meeting = await createSelectedMeeting({
      testModeOnly: useTestConfiguration,
      session: row,
      credential,
    });
    await persistMeeting(sessionId, meeting);
    if (meeting.provider === 'google_calendar') await touchTeacherCredential(row.teacher_id);
    return {
      status: 'created',
      joinUrl: meeting.joinUrl,
      meetingId: meeting.eventId ?? meeting.id ?? null,
      session: await loadSession(sessionId),
    };
  } catch (error) {
    if (error?.code === 'google_reconnect_required') {
      await markTeacherCredentialRevoked(row.teacher_id, error.message);
    }
    await recordMeetingFailure(sessionId, error);
    return {
      status: meetingFailureStatus(error),
      error: error.message,
      session: await loadSession(sessionId),
    };
  }
}

async function removeCalendarEventForSession(row) {
  if (row.meeting_provider !== 'google_calendar' || !row.meeting_external_id) {
    return { deleted: false, error: null };
  }
  const teacherId = row.meeting_organizer_id || row.teacher_id;
  const credential = await loadTeacherMeetingCredential(teacherId);
  if (!credential?.refreshToken) {
    return { deleted: false, error: 'Teacher Google Calendar access is unavailable; remove the Calendar event manually.' };
  }
  try {
    const accessToken = await refreshGoogleAccessToken({ refreshToken: credential.refreshToken });
    const result = await deleteGoogleCalendarEvent({
      accessToken,
      calendarId: row.meeting_calendar_id || credential.calendarId || 'primary',
      eventId: row.meeting_external_id,
    });
    return { deleted: result.deleted, error: null };
  } catch (error) {
    if ([404, 410].includes(error?.status) || ['notFound', 'deleted'].includes(error?.code)) {
      return { deleted: false, error: null };
    }
    if (error?.code === 'google_reconnect_required') {
      await markTeacherCredentialRevoked(teacherId, error.message);
    }
    return { deleted: false, error: errorMessage(error) };
  }
}

export async function cancelSessionMeeting(sessionId, { reason = 'The class was cancelled.' } = {}) {
  const row = await loadSession(sessionId);
  if (!row) return { status: 'not_found', error: 'Class session not found.' };

  const removal = await removeCalendarEventForSession(row);
  await pool.query(
    `UPDATE class_sessions
     SET meeting_url = NULL,
         meeting_creation_status = $2,
         meeting_external_id = CASE WHEN $3::boolean THEN NULL ELSE meeting_external_id END,
         meeting_code = CASE WHEN $3::boolean THEN NULL ELSE meeting_code END,
         meeting_last_error = $4
     WHERE id = $1`,
    [
      sessionId,
      removal.error ? 'failed' : 'not_created',
      !removal.error,
      removal.error ?? null,
    ],
  );
  return {
    status: 'cancelled',
    calendarEventDeleted: removal.deleted,
    error: removal.error,
    session: await loadSession(sessionId),
  };
}

export async function setManualMeetingLink(sessionId, meetingUrl) {
  const row = await loadSession(sessionId);
  if (!row) return { status: 'not_found', error: 'Class session not found.' };
  if (['cancelled', 'completed'].includes(row.session_status)) {
    return { status: 'unavailable', error: 'This class is no longer available to edit.', session: row };
  }

  const removal = await removeCalendarEventForSession(row);
  const note = removal.error
    ? `Manual link saved. The previous Calendar event could not be removed: ${removal.error}`
    : null;
  await pool.query(
    `UPDATE class_sessions
     SET meeting_provider = 'manual', meeting_url = $2, meeting_creation_status = 'created',
         meeting_external_id = NULL, meeting_calendar_id = NULL, meeting_organizer_id = NULL,
         meeting_code = NULL, meeting_created_at = now(), meeting_last_error = $3
     WHERE id = $1`,
    [sessionId, meetingUrl, note],
  );
  return {
    status: 'created',
    joinUrl: meetingUrl,
    warning: note,
    session: await loadSession(sessionId),
  };
}

export async function clearManualMeetingLink(sessionId) {
  const row = await loadSession(sessionId);
  if (!row) return { status: 'not_found', error: 'Class session not found.' };
  if (row.meeting_provider !== 'manual') {
    return {
      status: 'not_manual',
      error: 'Only a manually pasted meeting link can be cleared here.',
      session: row,
    };
  }
  await pool.query(
    `UPDATE class_sessions
     SET meeting_provider = $2, meeting_url = NULL, meeting_creation_status = 'not_created',
         meeting_external_id = NULL, meeting_calendar_id = NULL, meeting_organizer_id = NULL,
         meeting_code = NULL, meeting_created_at = NULL, meeting_last_error = NULL
     WHERE id = $1`,
    [sessionId, selectedMeetingProviderId()],
  );
  return { status: 'cleared', session: await loadSession(sessionId) };
}

export async function syncSessionCalendarEvent(sessionId) {
  const row = await loadSession(sessionId);
  if (!row) return { status: 'not_found', error: 'Class session not found.' };
  if (row.meeting_provider !== 'google_calendar' || !row.meeting_external_id) {
    return { status: 'unchanged', session: row };
  }
  const teacherId = row.meeting_organizer_id || row.teacher_id;
  const credential = await loadTeacherMeetingCredential(teacherId);
  if (!credential?.refreshToken) {
    return {
      status: 'failed',
      error: 'Teacher Google Calendar access is unavailable; update the Calendar event manually.',
      session: row,
    };
  }
  try {
    const accessToken = await refreshGoogleAccessToken({ refreshToken: credential.refreshToken });
    const event = await patchGoogleCalendarEvent({
      accessToken,
      calendarId: row.meeting_calendar_id || credential.calendarId || 'primary',
      eventId: row.meeting_external_id,
      session: row,
    });
    await pool.query(
      `UPDATE class_sessions SET meeting_last_error = NULL WHERE id = $1`,
      [sessionId],
    );
    return { status: 'synced', eventId: event.id, session: await loadSession(sessionId) };
  } catch (error) {
    if (error?.code === 'google_reconnect_required') {
      await markTeacherCredentialRevoked(teacherId, error.message);
    }
    await pool.query(
      `UPDATE class_sessions SET meeting_last_error = $2 WHERE id = $1`,
      [sessionId, errorMessage(error)],
    );
    return { status: 'failed', error: error.message, session: await loadSession(sessionId) };
  }
}

export async function sendSessionJoinDetails(sessionId, {
  allowBeforeStart = false,
  testModeOnly = false,
  directMeetingLinkForStudent = false,
  studentOnly = false,
} = {}) {
  const configuration = notificationConfiguration();
  let row = await loadSession(sessionId);
  if (!row) return { status: 'not_found', error: 'Class session not found.', session: null };

  let meeting = null;
  if (!row.meeting_url) {
    meeting = await ensureSessionMeeting(sessionId, { allowBeforeStart, testModeOnly });
    row = meeting.session ?? await loadSession(sessionId);
    if (!row?.meeting_url) {
      return {
        status: 'meeting_missing',
        error: meeting.error ?? 'The meeting link is not ready yet.',
        missingKeys: meeting.missingKeys ?? [],
        meetingStatus: meeting.status,
        configuration,
        session: row,
      };
    }
  }

  const recipients = [
    {
      id: row.student_id, name: row.student_name, email: row.student_email,
      phone: row.student_phone, role: 'student',
    },
    {
      id: row.teacher_id, name: row.teacher_name, email: row.teacher_email,
      phone: row.teacher_phone, role: 'teacher',
    },
  ].filter((recipient) => !studentOnly || recipient.role === 'student');

  if (!configuration.email.configured) {
    return {
      status: 'not_configured',
      error: 'Email is not configured.',
      configuration,
      missingKeys: [
        ...configuration.email.missingKeys,
      ],
      meetingStatus: meeting?.status ?? 'existing',
      session: row,
    };
  }

  const delivery = await sendBookingDetails(pool, recipients, {
    ...meetingContext(row),
    directMeetingLinkForStudent,
  });
  return { status: 'sent', configuration, meetingStatus: meeting?.status ?? 'existing', session: row, delivery };
}

function summarizeNotifications(rows) {
  const summary = {
    email: { lastStatus: null, sent: 0, failed: 0, queued: 0, unknown: 0 },
  };
  for (const row of rows) {
    const channel = row.channel === 'email' ? 'email' : null;
    if (!channel) continue;
    if (!summary[channel].lastStatus) summary[channel].lastStatus = row.status;
    if (Object.hasOwn(summary[channel], row.status)) summary[channel][row.status] += 1;
  }
  return summary;
}

export async function loadMeetingChecks() {
  const [{ rows }, { rows: unlinked }, { rows: calendarRows }] = await Promise.all([
    pool.query(
      `${meetingCheckSql}
       WHERE b.status IN ('paid', 'completed')
         AND b.starts_at >= now() - interval '2 days'
         AND b.starts_at <= now() + interval '90 days'
       ORDER BY b.starts_at ASC
       LIMIT 100`,
    ),
    pool.query(
      `SELECT b.id, b.status, b.starts_at, b.ends_at, b.amount,
              s.id AS student_id, s.name AS student_name,
              t.id AS teacher_id, t.name AS teacher_name,
              tmc.status AS teacher_calendar_status, tmc.google_email AS teacher_google_email
       FROM bookings b
       JOIN users s ON s.id = b.student_id
       JOIN users t ON t.id = b.teacher_id
       LEFT JOIN teacher_meeting_credentials tmc ON tmc.teacher_id = t.id
       LEFT JOIN class_sessions cs ON cs.booking_id = b.id
       WHERE b.status IN ('paid', 'completed') AND b.starts_at >= now() - interval '2 days' AND cs.id IS NULL
       ORDER BY b.starts_at ASC
       LIMIT 50`,
    ),
    pool.query(
      `SELECT
         COUNT(*)::int AS total,
         COUNT(*) FILTER (WHERE tmc.status = 'connected')::int AS connected,
         COUNT(*) FILTER (WHERE tmc.status = 'revoked')::int AS revoked,
         COUNT(*) FILTER (WHERE tmc.status = 'error')::int AS errored
       FROM users u
       LEFT JOIN teacher_meeting_credentials tmc ON tmc.teacher_id = u.id
       WHERE u.role = 'teacher' AND u.status = 'active'`,
    ),
  ]);

  const bookingIds = [...new Set(rows.map((row) => row.booking_id))];
  const notifications = bookingIds.length
    ? (await pool.query(
      `SELECT booking_id, channel, status, created_at
       FROM notifications
       WHERE booking_id = ANY($1::uuid[]) AND kind = 'join_details'
       ORDER BY created_at DESC`,
      [bookingIds],
    )).rows
    : [];

  const byBooking = new Map();
  for (const notification of notifications) {
    const list = byBooking.get(notification.booking_id) ?? [];
    list.push(notification);
    byBooking.set(notification.booking_id, list);
  }

  const meetingProvider = meetingProviderConfigurationStatus();
  const messaging = notificationConfiguration();
  const calendarSummary = calendarRows[0] ?? { total: 0, connected: 0, revoked: 0, errored: 0 };

  return {
    generatedAt: new Date().toISOString(),
    configuration: {
      meetingProvider,
      email: messaging.email,
      teacherCalendars: {
        ...calendarSummary,
        needsAttention: Math.max(0, calendarSummary.total - calendarSummary.connected),
      },
    },
    sessions: rows.map((row) => ({
      id: row.id,
      bookingId: row.booking_id,
      status: row.session_status,
      bookingStatus: row.booking_status,
      meetingProvider: row.meeting_provider,
      meetingUrl: row.meeting_url,
      meetingCreationStatus: row.meeting_creation_status,
      meetingExternalId: row.meeting_external_id,
      meetingCalendarId: row.meeting_calendar_id,
      meetingCode: row.meeting_code,
      meetingLastError: row.meeting_last_error,
      startsAt: row.starts_at,
      endsAt: row.ends_at,
      durationMinutes: durationMinutes(row),
      amount: Number(row.amount),
      student: {
        id: row.student_id, name: row.student_name, email: row.student_email, phone: row.student_phone,
      },
      teacher: {
        id: row.teacher_id, name: row.teacher_name, email: row.teacher_email, phone: row.teacher_phone,
        calendar: {
          status: row.teacher_calendar_status ?? 'not_connected',
          googleEmail: row.teacher_google_email ?? null,
          error: row.teacher_calendar_error ?? null,
          connectedAt: row.teacher_calendar_connected_at ?? null,
        },
      },
      notifications: summarizeNotifications(byBooking.get(row.booking_id) ?? []),
    })),
    unlinkedPaidBookings: unlinked.map((row) => ({
      ...row,
      amount: Number(row.amount),
      student: { id: row.student_id, name: row.student_name },
      teacher: {
        id: row.teacher_id,
        name: row.teacher_name,
        calendar: {
          status: row.teacher_calendar_status ?? 'not_connected',
          googleEmail: row.teacher_google_email ?? null,
        },
      },
    })),
  };
}
