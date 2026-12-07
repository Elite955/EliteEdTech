import {
  createGoogleMeetSpace,
  createTestGoogleMeetSpace,
  googleMeetConfigurationStatus,
} from '../integrations/googleMeet.js';
import { createTestJitsiMeeting, jitsiConfigurationStatus } from '../integrations/jitsi.js';
import {
  createGoogleCalendarMeeting,
  googleCalendarConfigurationStatus,
} from '../integrations/googleCalendar.js';
import { ProviderError } from '../integrations/providerError.js';

// New installations create one Meet link per teacher through Google Calendar.
// `google_meet` remains available for a single Workspace-hosted platform
// account, and `jitsi` remains the provider-independent fallback.
const DEFAULT_MEETING_PROVIDER = 'google_calendar';
const SUPPORTED_PROVIDERS = new Set(['google_calendar', 'google_meet', 'jitsi']);

export function selectedMeetingProviderId(env = process.env) {
  const configured = typeof env.MEETING_PROVIDER === 'string' ? env.MEETING_PROVIDER.trim().toLowerCase() : '';
  return configured || DEFAULT_MEETING_PROVIDER;
}

export function meetingProviderConfigurationStatus({
  env = process.env,
  testModeOnly = false,
} = {}) {
  const id = selectedMeetingProviderId(env);
  if (id === 'jitsi') {
    return {
      id,
      title: 'Jitsi Meet',
      ...jitsiConfigurationStatus(env),
    };
  }

  if (id === 'google_calendar') {
    const configuration = googleCalendarConfigurationStatus(env);
    return {
      id,
      title: 'Google Calendar & Meet',
      configured: configuration.configured,
      missingKeys: configuration.missingKeys,
      redirectUri: configuration.redirectUri,
      calendarId: configuration.calendarId,
      perTeacher: true,
    };
  }

  if (id === 'google_meet') {
    const missingKeys = [...googleMeetConfigurationStatus(env).missingKeys];
    if (testModeOnly || env.NODE_ENV !== 'production') {
      if (env.GOOGLE_MEET_TEST_MODE !== 'true') missingKeys.push('GOOGLE_MEET_TEST_MODE=true');
      if (!['development', 'test'].includes(env.NODE_ENV)) {
        missingKeys.push('NODE_ENV=development or test');
      }
    }
    return {
      id,
      title: 'Google Meet',
      configured: missingKeys.length === 0,
      missingKeys,
      perTeacher: false,
    };
  }

  return {
    id,
    title: 'Meeting provider',
    configured: false,
    missingKeys: [`MEETING_PROVIDER must be one of ${[...SUPPORTED_PROVIDERS].join(', ')}`],
    perTeacher: false,
  };
}

export async function createSelectedMeeting({
  env = process.env,
  fetchImpl = fetch,
  randomBytesImpl,
  sleepImpl,
  testModeOnly = false,
  session = null,
  credential = null,
} = {}) {
  const configuration = meetingProviderConfigurationStatus({ env, testModeOnly });
  if (!configuration.configured) {
    throw new ProviderError(
      `${configuration.title} is not configured. Missing: ${configuration.missingKeys.join(', ')}.`,
      { status: 503 },
    );
  }

  if (configuration.id === 'jitsi') {
    return {
      provider: configuration.id,
      ...createTestJitsiMeeting({ env, randomBytesImpl }),
    };
  }

  if (configuration.id === 'google_calendar') {
    if (!session) {
      throw new ProviderError('A class session is required to create a Google Calendar meeting.', {
        status: 500,
      });
    }
    if (!credential?.refreshToken) {
      throw new ProviderError(
        'The teacher has not connected Google Calendar. Ask the teacher to connect it from their profile.',
        { status: 409, code: 'teacher_google_not_connected' },
      );
    }
    return createGoogleCalendarMeeting({ env, session, credential, fetchImpl, sleepImpl });
  }

  const useTestConfiguration = testModeOnly || env.NODE_ENV !== 'production';
  const meeting = useTestConfiguration
    ? await createTestGoogleMeetSpace({ env, fetchImpl })
    : await createGoogleMeetSpace({ env, fetchImpl });
  return { provider: configuration.id, ...meeting };
}
