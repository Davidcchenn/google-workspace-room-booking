# Google Workspace Room Booking

A small Google Apps Script web app for booking shared rooms in 30-minute slots. Select a room and date, see which times are available, book a slot, or cancel your own reservation. The interface uses the browser's time zone. Other users see busy times without meeting titles or organizer addresses.

## Set up a workspace

1. Create a dedicated secondary Google Calendar for each room. Give the Apps Script deploying account permission to edit each calendar. Use this app as the booking entry point for those calendars.
2. Create a standalone project at [Google Apps Script](https://script.google.com/). Copy `apps-script/Code.gs` and `apps-script/Index.html` into files named `Code.gs` and `Index.html`. In **Project Settings**, enable **Show appsscript.json manifest file in editor**. Replace the manifest with the supplied `apps-script/appsscript.json`.
3. In a Google Cloud project you control, enable **Google Calendar API**. In Apps Script **Project Settings → Google Cloud Platform (GCP) Project**, link that project's number. Configure internal OAuth consent if your workspace requires it.
4. In **Project Settings → Script properties** set `ALLOWED_DOMAIN` to your actual Workspace domain. Set `ROOMS_JSON` to a JSON array like the example below. Replace both sample calendar IDs using **Calendar settings → Integrate calendar → Calendar ID**. Set each IANA time zone to match its calendar.
5. Add a daily time-driven trigger for `purgeExpiredSlots_` in the Apps Script editor to clear old reservation records. Calendar events keep their normal retention.
6. Choose **Deploy → New deployment → Web app**. Execute as the deploying account and limit access to users in your Workspace domain. Authorize Calendar access and share the resulting web-app URL with colleagues. The app requires Google to supply the active user's email. An empty identity is denied.
7. Test with two accounts in the same domain. Book one future time as the first user, then refresh as the second. The slot should show **Busy** to the second user. Cancel as the first user and check that the slot reopens in both sessions.

```json
[
  {"id":"fern","name":"Fern","calendarId":"fern@example.invalid","timeZone":"Asia/Ho_Chi_Minh"},
  {"id":"cedar","name":"Cedar","calendarId":"cedar@example.invalid","timeZone":"Asia/Ho_Chi_Minh"}
]
```

## Booking behavior

The schedule offers 20 consecutive half-hour slots each day, starting at the first UTC half-hour boundary at or after 08:00 in the browser's time zone. Bookings can be made up to 60 days ahead. Existing Calendar events that mark time as busy block overlapping slots, including all-day events. Meetings can start exactly when a preceding event ends.

Requests from this script share a script lock. Before writing the Calendar event, the app reserves the slot in Script Properties with a unique event ID. If Calendar writes the event but the response is lost, the owner can refresh and retry a pending reservation using that ID, or cancel it. Cancellation checks the signed-in user's ownership on the server. Reservation records contain the owner's email. Access to the Apps Script project should be limited to its administrators.

Use one script project per set of room calendars. Calendar clients and other scripts can write outside this app's lock. A simultaneous external edit can create an overlap. Manage app-created reservations through the app because direct edits to those events do not update reservation records. This starter is sized for small teams and uses Apps Script storage and execution quotas.

## Run the tests

With Node.js 18 or later, run `node --test tests/booking.test.cjs` from the repository root. Tests use in-memory replacements for Google services and require no credentials. The two-account check above covers live identity, Calendar access and the deployed web app.
