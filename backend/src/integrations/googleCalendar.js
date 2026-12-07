import { ProviderError } from './providerError.js';

const DEFAULT_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const DEFAULT_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DEFAULT_USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo';
const DEFAULT_CALENDAR_API_BASE_URL = 'https://www.googleapis.com/calendar/v3';
const CALENDAR_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const OAUTH_SCOPES = `openid email ${CALENDAR_SCOPE}`;
const IST_ZONE = 'Asia/Kolkata';

function envValue(env, key) {
  const value = env[key];
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function trimTrailingSlash(value) {
  return value.replace(/\/+$/, '');
}

function oauthAuthUrl(env) {
  return trimTrailingSlash(envValue(env, 'GOOGLE_OAUTH_AUTH_URL') || DEFAULT_AUTH_URL);
}

function oauthTokenUrl(env) {
  return trimTrailingSlash(envValue(env, 'GOOGLE_OAUTH_TOKEN_URL') || DEFAULT_TOKEN_URL);
}

function oauthUserInfoUrl(env) {
  return trimTrailingSlash(envValue(env, 'GOOGLE_OAUTH_USERINFO_URL') || DEFAULT_USERINFO_URL);
}

function calendarApiBaseUrl(env) {
  return trimTrailingSlash(envValue(env, 'GOOGLE_CALENDAR_API_BASE_URL') || DEFAULT_CALENDAR_API_BASE_URL);
}

export function googleCalendarRedirectUri(env = process.env) {
  const explicit = envValue(env, 'GOOGLE_CALENDAR_REDIRECT_URI');
  if (explicit) return explicit;
  const publicOrigin = envValue(env, 'PUBLIC_ORIGIN');
  return publicOrigin
    ? `${trimTrailingSlash(publicOrigin)}/api/teacher/integrations/google/callback`
    : '';
}

export function googleCalendarTeacherPortalUrl(env = process.env) {
  const explicit = envValue(env, 'TEACHER_PORTAL_URL');
  if (explicit) return explicit.endsWith('/') ? explicit : `${explicit}/`;
  const publicOrigin = envValue(env, 'PUBLIC_ORIGIN');
  return publicOrigin ? `${trimTrailingSlash(publicOrigin)}/teacher/` : '';
}

export function buildTeacherIntegrationRedirect(env, { status, message = '' } = {}) {
  const base = googleCalendarTeacherPortalUrl(env);
  if (!base) return '';
  const url = new URL('dashboard', base);
  url.searchParams.set('google', status === 'connected' ? 'connected' : 'error');
  if (message) url.searchParams.set('message', String(message).slice(0, 300));
  return url.toString();
}

export function googleCalendarCredentials(env = process.env) {
  return {
    // A single Google OAuth client can serve both the legacy Meet provider and
    // the per-teacher Calendar provider.
    clientId: envValue(env, 'GOOGLE_CALENDAR_CLIENT_ID') || envValue(env, 'GOOGLE_MEET_CLIENT_ID'),
    clientSecret: envValue(env, 'GOOGLE_CALENDAR_CLIENT_SECRET') || envValue(env, 'GOOGLE_MEET_CLIENT_SECRET'),
    redirectUri: googleCalendarRedirectUri(env),
    calendarId: envValue(env, 'GOOGLE_CALENDAR_ID') || 'primary',
    sendUpdates: ['all', 'externalOnly', 'none'].includes(envValue(env, 'GOOGLE_CALENDAR_SEND_UPDATES'))
      ? envValue(env, 'GOOGLE_CALENDAR_SEND_UPDATES')
      : 'all',
  };
}

export function googleCalendarConfigurationStatus(env = process.env) {
  const { clientId, clientSecret, redirectUri, calendarId } = googleCalendarCredentials(env);
  const missingKeys = [];
  if (!clientId) missingKeys.push('GOOGLE_CALENDAR_CLIENT_ID');
  if (!clientSecret) missingKeys.push('GOOGLE_CALENDAR_CLIENT_SECRET');
  if (!redirectUri) missingKeys.push('GOOGLE_CALENDAR_REDIRECT_URI');
  return {
    configured: missingKeys.length === 0,
    missingKeys,
    redirectUri,
    calendarId,
  };
}

export function buildGoogleCalendarAuthorizationUrl({ env = process.env, state, loginHint = '' } = {}) {
  const configuration = googleCalendarConfigurationStatus(env);
  if (!configuration.configured) {
    throw new ProviderError(
      `Google Calendar is not configured. Missing: ${configuration.missingKeys.join(', ')}.`,
      { status: 503, code: 'google_calendar_not_configured' },
    );
  }
  if (!state) throw new ProviderError('An OAuth state value is required.', { status: 500 });

  const { clientId, redirectUri } = googleCalendarCredentials(env);
  const url = new URL(oauthAuthUrl(env));
  url.searchParams.set('client_id', clientId);
  url.searchParams.set('redirect_uri', redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', OAUTH_SCOPES);
  url.searchParams.set('access_type', 'offline');
  url.searchParams.set('prompt', 'consent');
  url.searchParams.set('include_granted_scopes', 'true');
  url.searchParams.set('state', state);
  if (loginHint) url.searchParams.set('login_hint', loginHint);
  return url.toString();
}

async function parseResponseBody(response) {
  if (response.status === 204) return {};
  if (typeof response.json === 'function') {
    try {
      return await response.json();
    } catch {
      // Fall through to text parsing for a clearer error message.
    }
  }
  if (typeof response.text === 'function') {
    try {
      const text = await response.text();
      return text ? JSON.parse(text) : {};
    } catch {
      return {};
    }
  }
  return {};
}

function googleErrorMessage(payload, fallback) {
  if (payload && typeof payload === 'object') {
    const direct = payload.error_description || payload.message;
    if (typeof direct === 'string' && direct.trim()) return direct.trim();
    if (typeof payload.error === 'string' && payload.error.trim()) return payload.error.trim();
    if (payload.error && typeof payload.error === 'object' && typeof payload.error.message === 'string') {
      return payload.error.message;
    }
  }
  return fallback;
}

function decodeIdTokenEmail(idToken) {
  if (typeof idToken !== 'string' || !idToken.includes('.')) return '';
  try {
    const payload = JSON.parse(Buffer.from(idToken.split('.')[1], 'base64url').toString('utf8'));
    return typeof payload.email === 'string' ? payload.email : '';
  } catch {
    return '';
  }
}

async function fetchGoogleEmail({ env, accessToken, idToken, fetchImpl }) {
  let response;
  try {
    response = await fetchImpl(oauthUserInfoUrl(env), {
      method: 'GET',
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    response = null;
  }
  if (response?.ok) {
    const payload = await parseResponseBody(response);
    if (typeof payload.email === 'string' && payload.email) return payload.email;
  }
  const fromToken = decodeIdTokenEmail(idToken);
  if (fromToken) return fromToken;
  throw new ProviderError('Google did not return the connected account email.', {
    status: 502,
    code: 'google_email_missing',
  });
}

export async function exchangeGoogleCalendarCode({ env = process.env, code, fetchImpl = fetch } = {}) {
  const { clientId, clientSecret, redirectUri } = googleCalendarCredentials(env);
  if (!clientId || !clientSecret || !redirectUri) {
    throw new ProviderError('Google Calendar is not configured.', {
      status: 503,
      code: 'google_calendar_not_configured',
    });
  }
  if (!code) {
    throw new ProviderError('Google did not return an authorization code.', {
      status: 400,
      code: 'google_code_missing',
    });
  }

  let response;
  try {
    response = await fetchImpl(oauthTokenUrl(env), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: clientId,
        client_secret: clientSecret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new ProviderError('Google authentication could not be reached. Try connecting again.', {
      status: 503,
      code: 'google_unreachable',
    });
  }

  const payload = await parseResponseBody(response);
  if (!response.ok) {
    throw new ProviderError(googleErrorMessage(payload, 'Google rejected the authorization code.'), {
      status: response.status >= 500 ? 502 : 400,
      code: typeof payload?.error === 'string' ? payload.error : 'google_authorization_failed',
    });
  }
  if (typeof payload.access_token !== 'string' || !payload.access_token) {
    throw new ProviderError('Google did not return an access token.', {
      status: 502,
      code: 'google_access_token_missing',
    });
  }
  if (typeof payload.refresh_token !== 'string' || !payload.refresh_token) {
    throw new ProviderError(
      'Google did not return a refresh token. Remove this app from your Google account permissions, then connect again.',
      { status: 400, code: 'google_refresh_token_missing' },
    );
  }

  const googleEmail = await fetchGoogleEmail({
    env,
    accessToken: payload.access_token,
    idToken: payload.id_token,
    fetchImpl,
  });
  return {
    refreshToken: payload.refresh_token,
    accessToken: payload.access_token,
    googleEmail,
    scopes: typeof payload.scope === 'string' ? payload.scope.split(/\s+/).filter(Boolean) : [],
  };
}

export async function refreshGoogleAccessToken({ env = process.env, refreshToken, fetchImpl = fetch } = {}) {
  const { clientId, clientSecret } = googleCalendarCredentials(env);
  if (!clientId || !clientSecret) {
    throw new ProviderError('Google Calendar is not configured.', {
      status: 503,
      code: 'google_calendar_not_configured',
    });
  }
  if (!refreshToken) {
    throw new ProviderError('The teacher must connect Google Calendar again.', {
      status: 409,
      code: 'google_reconnect_required',
    });
  }

  let response;
  try {
    response = await fetchImpl(oauthTokenUrl(env), {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: 'refresh_token',
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new ProviderError('Google authentication could not be reached. Try again in a moment.', {
      status: 503,
      code: 'google_unreachable',
    });
  }

  const payload = await parseResponseBody(response);
  if (!response.ok) {
    const providerCode = typeof payload?.error === 'string' ? payload.error : '';
    if (providerCode === 'invalid_grant') {
      throw new ProviderError('Google Calendar access was revoked. Reconnect Google Calendar in the teacher profile.', {
        status: 409,
        code: 'google_reconnect_required',
      });
    }
    throw new ProviderError(googleErrorMessage(payload, 'Google authentication failed.'), {
      status: response.status >= 500 ? 502 : 400,
      code: providerCode || 'google_authentication_failed',
    });
  }
  if (typeof payload.access_token !== 'string' || !payload.access_token) {
    throw new ProviderError('Google did not return an access token.', {
      status: 502,
      code: 'google_access_token_missing',
    });
  }
  return payload.access_token;
}

async function calendarRequest({
  env,
  accessToken,
  path,
  method = 'GET',
  body,
  fetchImpl = fetch,
  outcomeUncertain = false,
} = {}) {
  const url = `${calendarApiBaseUrl(env)}${path}`;
  let response;
  try {
    response = await fetchImpl(url, {
      method,
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
  } catch {
    throw new ProviderError('Google Calendar could not be reached. Try again in a moment.', {
      status: 503,
      outcomeUncertain,
      code: 'google_calendar_unreachable',
    });
  }

  if (response.status === 204) return {};
  const payload = await parseResponseBody(response);
  if (!response.ok) {
    throw new ProviderError(googleErrorMessage(payload, 'Google Calendar rejected the request.'), {
      status: response.status >= 500 ? 502 : response.status,
      outcomeUncertain: outcomeUncertain && response.status >= 500,
      code: typeof payload?.error === 'string'
        ? payload.error
        : payload?.error?.status ?? 'google_calendar_request_failed',
    });
  }
  return payload;
}

function eventStartEnd(session) {
  if (!session?.starts_at || !session?.ends_at) {
    throw new ProviderError('The class session is missing its start or end time.', {
      status: 500,
      code: 'session_time_missing',
    });
  }
  return {
    start: { dateTime: new Date(session.starts_at).toISOString(), timeZone: IST_ZONE },
    end: { dateTime: new Date(session.ends_at).toISOString(), timeZone: IST_ZONE },
  };
}

function calendarEventPath(calendarId, eventId = '') {
  const base = `/calendars/${encodeURIComponent(calendarId || 'primary')}/events`;
  return eventId ? `${base}/${encodeURIComponent(eventId)}` : base;
}

export async function createGoogleCalendarEvent({
  env = process.env,
  accessToken,
  calendarId = 'primary',
  session,
  fetchImpl = fetch,
} = {}) {
  if (!accessToken) throw new ProviderError('Google Calendar access is missing.', { status: 500 });
  if (!session?.id) throw new ProviderError('The class session is missing its ID.', { status: 500 });

  const { sendUpdates } = googleCalendarCredentials(env);
  const { start, end } = eventStartEnd(session);
  const attendees = session.student_email ? [{ email: session.student_email }] : [];
  const body = {
    summary: `ELITE Class - ${session.student_name || 'Student'}`,
    description: [
      `ELITE class booking ${session.booking_id || ''}`.trim(),
      `Teacher: ${session.teacher_name || 'Teacher'}`,
      `Student: ${session.student_name || 'Student'}`,
      'Join from the ELITE portal or the Google Calendar invite.',
    ].join('\n'),
    start,
    end,
    attendees,
    guestsCanInviteOthers: false,
    guestsCanModify: false,
    guestsCanSeeOtherGuests: false,
    conferenceData: {
      createRequest: {
        requestId: `elite-${session.id}`,
        conferenceSolutionKey: { type: 'hangoutsMeet' },
      },
    },
    extendedProperties: {
      private: {
        eliteSessionId: String(session.id),
        eliteBookingId: String(session.booking_id || ''),
      },
    },
    reminders: { useDefault: true },
  };

  const url = `${calendarEventPath(calendarId)}?conferenceDataVersion=1&sendUpdates=${encodeURIComponent(sendUpdates)}`;
  const event = await calendarRequest({
    env,
    accessToken,
    path: url,
    method: 'POST',
    body,
    fetchImpl,
    outcomeUncertain: true,
  });
  return { event, calendarId };
}

export async function getGoogleCalendarEvent({
  env = process.env,
  accessToken,
  calendarId = 'primary',
  eventId,
  fetchImpl = fetch,
} = {}) {
  if (!eventId) throw new ProviderError('A Google Calendar event ID is required.', { status: 500 });
  return calendarRequest({
    env,
    accessToken,
    path: calendarEventPath(calendarId, eventId),
    fetchImpl,
  });
}

export async function findGoogleCalendarEventBySessionId({
  env = process.env,
  accessToken,
  calendarId = 'primary',
  sessionId,
  fetchImpl = fetch,
} = {}) {
  if (!sessionId) throw new ProviderError('A class session ID is required.', { status: 500 });
  const query = new URLSearchParams({
    privateExtendedProperty: `eliteSessionId=${sessionId}`,
    maxResults: '1',
    singleEvents: 'true',
    showDeleted: 'false',
  });
  const payload = await calendarRequest({
    env,
    accessToken,
    path: `${calendarEventPath(calendarId)}?${query.toString()}`,
    fetchImpl,
  });
  return Array.isArray(payload.items) && payload.items.length ? payload.items[0] : null;
}

function meetCodeFromUrl(joinUrl) {
  try {
    const parts = new URL(joinUrl).pathname.split('/').filter(Boolean);
    return parts.at(-1) ?? null;
  } catch {
    return null;
  }
}

function assertMeetUrl(joinUrl) {
  let url;
  try {
    url = new URL(joinUrl);
  } catch {
    throw new ProviderError('Google returned an invalid Meet link.', {
      status: 502,
      outcomeUncertain: true,
      code: 'google_meet_invalid_link',
    });
  }
  if (url.protocol !== 'https:' || url.hostname !== 'meet.google.com') {
    throw new ProviderError('Google returned an unexpected Meet link.', {
      status: 502,
      outcomeUncertain: true,
      code: 'google_meet_invalid_link',
    });
  }
  return { joinUrl: url.toString(), meetingCode: meetCodeFromUrl(url.toString()) };
}

export async function waitForGoogleMeetLink({
  env = process.env,
  accessToken,
  calendarId = 'primary',
  event,
  fetchImpl = fetch,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  attempts = 5,
} = {}) {
  let current = event;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (current?.hangoutLink) {
      return { event: current, ...assertMeetUrl(current.hangoutLink) };
    }
    const conferenceStatus = current?.conferenceData?.createRequest?.status?.statusCode;
    if (conferenceStatus === 'failure') {
      throw new ProviderError('Google could not create the Meet link for this event.', {
        status: 502,
        code: 'google_meet_failed',
        eventId: current?.id ?? null,
        calendarId,
      });
    }
    if (attempt < attempts - 1) {
      await sleepImpl(1000);
      current = await getGoogleCalendarEvent({
        env, accessToken, calendarId, eventId: current?.id, fetchImpl,
      });
    }
  }
  throw new ProviderError(
    'Google Calendar created the event, but the Meet link is still pending. Retry in a moment; the existing event will be reused.',
    {
      status: 502,
      outcomeUncertain: true,
      code: 'google_meet_pending',
      eventId: current?.id ?? null,
      calendarId,
    },
  );
}

export async function createGoogleCalendarMeeting({
  env = process.env,
  session,
  credential,
  fetchImpl = fetch,
  sleepImpl,
} = {}) {
  if (!credential?.refreshToken) {
    throw new ProviderError('The teacher must connect Google Calendar before a meeting link can be created.', {
      status: 409,
      code: 'teacher_google_not_connected',
    });
  }
  const accessToken = await refreshGoogleAccessToken({
    env, refreshToken: credential.refreshToken, fetchImpl,
  });
  const calendarId = credential.calendarId || googleCalendarCredentials(env).calendarId || 'primary';
  const { event } = await createGoogleCalendarEvent({
    env, accessToken, calendarId, session, fetchImpl,
  });
  const ready = await waitForGoogleMeetLink({
    env, accessToken, calendarId, event, fetchImpl, sleepImpl,
  });
  return {
    provider: 'google_calendar',
    id: ready.event.id,
    eventId: ready.event.id,
    calendarId,
    joinUrl: ready.joinUrl,
    meetingCode: ready.meetingCode,
    organizerId: session.teacher_id,
  };
}

export async function patchGoogleCalendarEvent({
  env = process.env,
  accessToken,
  calendarId = 'primary',
  eventId,
  session,
  fetchImpl = fetch,
} = {}) {
  if (!eventId) throw new ProviderError('A Google Calendar event ID is required.', { status: 500 });
  const { start, end } = eventStartEnd(session);
  const { sendUpdates } = googleCalendarCredentials(env);
  return calendarRequest({
    env,
    accessToken,
    path: `${calendarEventPath(calendarId, eventId)}?sendUpdates=${encodeURIComponent(sendUpdates)}`,
    method: 'PATCH',
    body: { start, end },
    fetchImpl,
  });
}

export async function deleteGoogleCalendarEvent({
  env = process.env,
  accessToken,
  calendarId = 'primary',
  eventId,
  sendUpdates,
  fetchImpl = fetch,
} = {}) {
  if (!eventId) return { deleted: false };
  const updates = sendUpdates ?? googleCalendarCredentials(env).sendUpdates;
  const url = `${calendarApiBaseUrl(env)}${calendarEventPath(calendarId, eventId)}?sendUpdates=${encodeURIComponent(updates)}`;
  let response;
  try {
    response = await fetchImpl(url, {
      method: 'DELETE',
      headers: { authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new ProviderError('Google Calendar could not be reached to cancel the event.', {
      status: 503,
      code: 'google_calendar_unreachable',
    });
  }
  if (response.status === 204 || response.status === 404 || response.status === 410) {
    return { deleted: response.status === 204 };
  }
  const payload = await parseResponseBody(response);
  throw new ProviderError(googleErrorMessage(payload, 'Google Calendar could not delete the event.'), {
    status: 502,
    code: 'google_calendar_delete_failed',
  });
}

export async function revokeGoogleToken({ env = process.env, token, fetchImpl = fetch } = {}) {
  if (!token) return false;
  try {
    const response = await fetchImpl(`${trimTrailingSlash(oauthTokenUrl(env).replace(/\/token$/, ''))}/revoke`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(10000),
    });
    return Boolean(response?.ok);
  } catch {
    return false;
  }
}
