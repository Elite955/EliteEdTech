export class ProviderError extends Error {
  constructor(message, {
    status = 502,
    outcomeUncertain = false,
    code = null,
    eventId = null,
    calendarId = null,
  } = {}) {
    super(message);
    this.name = 'ProviderError';
    this.status = status;
    this.outcomeUncertain = outcomeUncertain;
    this.code = code;
    this.eventId = eventId;
    this.calendarId = calendarId;
  }
}
