import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createGoogleCalendarMeeting,
  exchangeGoogleCalendarCode,
  googleCalendarConfigurationStatus,
} from './googleCalendar.js';

const calendarEnv = {
  NODE_ENV: 'production',
  GOOGLE_CALENDAR_CLIENT_ID: 'calendar-client',
  GOOGLE_CALENDAR_CLIENT_SECRET: 'calendar-secret',
  PUBLIC_ORIGIN: 'https://elite.example.com',
  GOOGLE_CALENDAR_SEND_UPDATES: 'all',
};

const session = {
  id: '11111111-1111-4111-8111-111111111111',
  booking_id: '22222222-2222-4222-8222-222222222222',
  teacher_id: '33333333-3333-4333-8333-333333333333',
  teacher_name: 'Asha Teacher',
  student_name: 'Ravi Student',
  student_email: 'ravi@example.com',
  starts_at: '2026-12-10T10:00:00.000Z',
  ends_at: '2026-12-10T11:00:00.000Z',
};

function response(status, payload) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  };
}

test('Google Calendar configuration derives the public callback URL', () => {
  const configuration = googleCalendarConfigurationStatus(calendarEnv);
  assert.equal(configuration.configured, true);
  assert.equal(configuration.redirectUri, 'https://elite.example.com/api/teacher/integrations/google/callback');
  assert.deepEqual(configuration.missingKeys, []);
  assert.equal(
    googleCalendarConfigurationStatus({ ...calendarEnv, GOOGLE_CALENDAR_CLIENT_SECRET: '' }).configured,
    false,
  );
});

test('Calendar event creation requests a Meet link and sends invites', async () => {
  const requests = [];
  const result = await createGoogleCalendarMeeting({
    env: calendarEnv,
    session,
    credential: { refreshToken: 'teacher-refresh-token', calendarId: 'primary' },
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (url.endsWith('/token')) {
        return response(200, { access_token: 'teacher-access-token' });
      }
      return response(200, {
        id: 'event-123',
        hangoutLink: 'https://meet.google.com/abc-defg-hij',
      });
    },
  });

  assert.equal(result.eventId, 'event-123');
  assert.equal(result.joinUrl, 'https://meet.google.com/abc-defg-hij');
  assert.equal(result.meetingCode, 'abc-defg-hij');
  assert.equal(result.organizerId, session.teacher_id);

  const eventRequest = requests.find((request) => request.url.includes('/calendars/primary/events'));
  assert.ok(eventRequest.url.includes('conferenceDataVersion=1'));
  assert.ok(eventRequest.url.includes('sendUpdates=all'));
  const body = JSON.parse(eventRequest.options.body);
  assert.deepEqual(body.conferenceData.createRequest.conferenceSolutionKey, { type: 'hangoutsMeet' });
  assert.equal(body.conferenceData.createRequest.requestId, `elite-${session.id}`);
  assert.deepEqual(body.attendees, [{ email: 'ravi@example.com' }]);
  assert.equal(body.extendedProperties.private.eliteSessionId, session.id);
  assert.equal(body.guestsCanInviteOthers, false);
});

test('Calendar event creation retries when the Meet link is not ready immediately', async () => {
  const requests = [];
  const result = await createGoogleCalendarMeeting({
    env: calendarEnv,
    session,
    credential: { refreshToken: 'teacher-refresh-token', calendarId: 'primary' },
    sleepImpl: async () => {},
    fetchImpl: async (url) => {
      requests.push(url);
      if (url.endsWith('/token')) return response(200, { access_token: 'teacher-access-token' });
      if (url.includes('/events/event-pending')) {
        return response(200, {
          id: 'event-pending',
          hangoutLink: 'https://meet.google.com/ready-later',
        });
      }
      return response(200, {
        id: 'event-pending',
        conferenceData: { createRequest: { status: { statusCode: 'pending' } } },
      });
    },
  });

  assert.equal(result.joinUrl, 'https://meet.google.com/ready-later');
  assert.ok(requests.some((url) => url.includes('/events/event-pending')));
});

test('A revoked refresh token asks the teacher to reconnect', async () => {
  await assert.rejects(
    createGoogleCalendarMeeting({
      env: calendarEnv,
      session,
      credential: { refreshToken: 'revoked-token', calendarId: 'primary' },
      fetchImpl: async () => response(400, { error: 'invalid_grant' }),
    }),
    (error) => error.code === 'google_reconnect_required' && error.status === 409,
  );
});

test('OAuth code exchange stores the account email from the userinfo endpoint', async () => {
  const result = await exchangeGoogleCalendarCode({
    env: calendarEnv,
    code: 'auth-code',
    fetchImpl: async (url) => {
      if (url.endsWith('/token')) {
        return response(200, {
          access_token: 'access-token',
          refresh_token: 'refresh-token',
          scope: 'openid email https://www.googleapis.com/auth/calendar.events',
          id_token: `header.${Buffer.from(JSON.stringify({ email: 'fallback@example.com' })).toString('base64url')}.signature`,
        });
      }
      return response(200, { email: 'teacher@example.com' });
    },
  });

  assert.equal(result.refreshToken, 'refresh-token');
  assert.equal(result.googleEmail, 'teacher@example.com');
  assert.ok(result.scopes.includes('https://www.googleapis.com/auth/calendar.events'));
});
