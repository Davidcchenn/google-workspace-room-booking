const SLOT = 30 * 60 * 1000;
const HORIZON = 60 * 86400000;

function doGet() {
  return HtmlService.createHtmlOutputFromFile('Index').setTitle('Room booking');
}

function settings_() {
  const props = PropertiesService.getScriptProperties();
  const email = String(Session.getActiveUser().getEmail()).trim().toLowerCase();
  const domain = String(props.getProperty('ALLOWED_DOMAIN') || '').trim().toLowerCase();
  if (!domain || !email || email.split('@')[1] !== domain) throw Error('Sign in with your workspace account.');
  const rooms = JSON.parse(props.getProperty('ROOMS_JSON') || '[]');
  const ids = new Set();
  const calendars = new Set();
  if (!Array.isArray(rooms) || !rooms.length || !rooms.every(room => {
    if (!room || !/^[a-z0-9-]{1,32}$/.test(room.id) || !room.name || !room.calendarId ||
        ids.has(room.id) || calendars.has(room.calendarId)) return false;
    ids.add(room.id);
    calendars.add(room.calendarId);
    return true;
  })) throw Error('Ask your administrator to configure the room calendars.');
  return { props, email, rooms };
}

function getRooms() {
  return settings_().rooms.map(({ id, name }) => ({ id, name }));
}

function room_(settings, id) {
  const room = settings.rooms.find(item => item.id === id);
  if (!room) throw Error('Unknown room.');
  return room;
}

function calendar_(room, method, suffix, body) {
  const url = 'https://www.googleapis.com/calendar/v3/calendars/' +
    encodeURIComponent(room.calendarId) + '/events' + suffix;
  const options = { method, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, muteHttpExceptions: true };
  if (body) {
    options.contentType = 'application/json';
    options.payload = JSON.stringify(body);
  }
  const response = UrlFetchApp.fetch(url, options);
  const code = response.getResponseCode();
  if (code >= 200 && code < 300) return { code, data: JSON.parse(response.getContentText() || '{}') };
  if ([404, 409, 410].includes(code)) return { code };
  throw Error('Calendar request failed (' + code + '). Refresh and try again.');
}

function busy_(room, start, end) {
  const intervals = [];
  let token = '';
  do {
    const params = { timeMin: new Date(start).toISOString(), timeMax: new Date(end).toISOString(),
      singleEvents: 'true', timeZone: 'UTC', maxResults: '2500', fields: 'nextPageToken,items(id,status,transparency,start,end)' };
    if (token) params.pageToken = token;
    const query = Object.keys(params).map(k => k + '=' + encodeURIComponent(params[k])).join('&');
    const result = calendar_(room, 'get', '?' + query);
    if (!result.data) throw Error('Room calendar unavailable.');
    for (const event of result.data.items || []) {
      if (event.status === 'cancelled' || event.transparency === 'transparent') continue;
      // Calendar already applies timeMin/timeMax in the calendar zone for all-day events.
      // Resolve their real boundaries using the calendar time zone before comparing slots.
      intervals.push({ id: event.id, start: boundary_(event.start, room), end: boundary_(event.end, room) });
    }
    token = result.data.nextPageToken;
  } while (token);
  return intervals;
}

function boundary_(value, room) {
  if (value.dateTime) return Date.parse(value.dateTime);
  if (!room.timeZone) throw Error('Configure the room calendar time zone.');
  return Utilities.parseDate(value.date, room.timeZone, 'yyyy-MM-dd').getTime();
}

function checkSlot_(start, now) {
  if (!Number.isSafeInteger(start) || start % SLOT || start <= now || start > now + HORIZON) {
    throw Error('Choose a future 30-minute slot within 60 days.');
  }
}

function slotKey_(room, start) { return 'slot/' + room.id + '/' + start; }

function getAvailability(id, starts) {
  const settings = settings_();
  const room = room_(settings, id);
  if (!Array.isArray(starts) || !starts.length || starts.length > 48 ||
      !starts.every((s, i) => Number.isSafeInteger(s) && s % SLOT === 0 && (!i || s === starts[i-1] + SLOT))) {
    throw Error('Invalid schedule.');
  }
  const now = Date.now();
  if (starts[0] < now - 2 * 86400000 || starts[0] > now + HORIZON) throw Error('Choose a date within 60 days.');
  const events = busy_(room, starts[0], starts[starts.length - 1] + SLOT);
  const props = settings.props.getProperties();
  return starts.map(start => {
    const record = JSON.parse(props[slotKey_(room, start)] || 'null');
    if (start <= now || start > now + HORIZON) return 'closed';
    if (record) return record.owner === settings.email ? (record.confirmed ? 'mine' : 'pending') : 'busy';
    return events.some(e => e.start < start + SLOT && start < e.end) ? 'busy' : 'free';
  });
}

function changeBooking(id, start, action) {
  const settings = settings_();
  const room = room_(settings, id);
  if (!['book', 'cancel'].includes(action)) throw Error('Unknown action.');
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    checkSlot_(start, Date.now());
    const key = slotKey_(room, start);
    let record = JSON.parse(settings.props.getProperty(key) || 'null');
    if (record && record.owner !== settings.email) throw Error('Another user has booked this slot.');
    if (action === 'cancel') {
      if (record) {
        const result = calendar_(room, 'delete', '/' + record.eventId);
        if (![200, 204, 404, 410].includes(result.code)) throw Error('Cancellation failed. Try again.');
        settings.props.deleteProperty(key);
      }
      return 'Cancelled';
    }
    if (record && record.confirmed) return 'Booked';
    const events = busy_(room, start, start + SLOT);
    if (events.some(e => (!record || e.id !== record.eventId) && e.start < start + SLOT && start < e.end)) {
      throw Error('This slot is busy. Choose another time.');
    }
    if (!record) {
      record = { owner: settings.email, eventId: Utilities.getUuid().replace(/-/g, ''), confirmed: false };
      settings.props.setProperty(key, JSON.stringify(record));
    }
    const event = { id: record.eventId, summary: 'Room reservation',
      start: { dateTime: new Date(start).toISOString() }, end: { dateTime: new Date(start + SLOT).toISOString() } };
    const result = calendar_(room, 'post', '', event);
    if (result.code === 409) {
      const existing = calendar_(room, 'get', '/' + record.eventId);
      if (!existing.data || existing.data.status === 'cancelled') throw Error('Refresh and cancel the pending reservation.');
    } else if (!result.data) throw Error('Booking was not confirmed. Refresh and retry.');
    record.confirmed = true;
    settings.props.setProperty(key, JSON.stringify(record));
    return 'Booked';
  } finally { lock.releaseLock(); }
}

// Install a daily time-driven trigger in the Apps Script editor.
function purgeExpiredSlots_() {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const props = PropertiesService.getScriptProperties();
    const cutoff = Date.now() - SLOT;
    for (const key of props.getKeys()) {
      if (key.startsWith('slot/') && Number(key.split('/')[2]) < cutoff) props.deleteProperty(key);
    }
  } finally { lock.releaseLock(); }
}
