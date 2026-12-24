# Send your iPhone calendar to Zeus (optional)

> **This is the optional second source.** Zeus reads **Google Calendar** by itself before each brief (see [google-calendar.md](./google-calendar.md)). Use the iPhone Shortcut only if you also want calendars that are not in Google, such as one that lives only on the phone. It stays off until you make a key. When both are on, an event that is in both is listed once.

A web app cannot read an iPhone's calendar. So a small **Shortcut** on the phone sends your upcoming events to Zeus each morning, and Zeus uses them for the morning brief's reminders.

- Zeus keeps only each event's **title, days and calendar name**, only in its own data folder. Notes, guests and places are ignored even if sent.
- Each upload **replaces** the last one, so moved and deleted events disappear.
- An upload with nothing readable in it is **refused** and the old copy is kept. It is never taken for an empty calendar.
- If the copy is more than 12 hours old the brief says so; past 36 hours it says it could not use the calendar.

> **Not tested on a real iPhone.** The action names below come from Apple's Shortcuts guide and community write-ups, and the steps were not run on a phone. The things that could differ are listed at the end. Zeus tells you what it received (Settings, Calendar), so the first run is its own check.

## 1. Make the key (on your computer or phone, in Zeus)

1. Open Zeus on your **phone** (the Home Screen icon), so the address it shows is the phone's.
2. **Settings, Calendar, Make key.**
3. Copy the key and the address. The key is shown once. Zeus stores only a fingerprint of it.

The key can send a calendar and do nothing else. **Replace key** makes the old one stop working at once. **Turn off** refuses uploads without deleting anything. Do not share the Shortcut: the key is inside it.

## 2. Build the Shortcut (Shortcuts app)

Name it **Send calendar to Zeus**. Add these in order (tap **Add Action**, search the name).

1. **Find Calendar Events**
   - Tap **Add Filter**. Choose **Start Date**, then **is in the next**, then **45**, **Days**.
   - Leave **Calendar** unfiltered, so every calendar on the phone counts.
2. **Repeat with Each** (it picks up the events by itself).
   Put the next five actions *inside* it:
3. **Format Date**: Date = **Start Date** of *Repeat Item* (tap the variable, then choose Start Date). Date Format = **ISO 8601**.
4. **Set Variable**: name **Start**.
5. **Format Date**: Date = **End Date** of *Repeat Item*. Date Format = **ISO 8601**.
6. **Set Variable**: name **End**.
7. **Text**: type it exactly like this, filling each word from a variable:

   `Start | End | Is All Day | Calendar | Title`

   (the variables **Start** and **End**, then **Is All Day**, **Calendar** and **Title** of *Repeat Item*; the bars have a space on each side.)
8. After **End Repeat**: **Combine Text**. Combine *Repeat Results*, with **New Lines**.
9. **Get Contents of URL**
   - URL: the address from Zeus.
   - Tap **Show More**. Method: **POST**.
   - Headers: **Add new header**. Key `Authorization`, Text `Bearer ` followed by your key (one space after Bearer).
   - Request Body: **File**, and choose the **Combined Text**.
10. Optional for the first run only: **Show Result** after it, so you can read Zeus's answer. Delete it afterwards.

Run it once by hand. iPhone asks to allow Calendar access and to send data to the address: choose **Always Allow**, or the daily run will stall on the question.

**Check:** in Zeus, Settings, Calendar says "Last arrived just now" and a number of events. If it says some events had dates it could not read, the page shows an example of what the phone sent. Step 3 and 5 (ISO 8601) fix that.

### Other ways it can be sent

Zeus also takes JSON (`{"events":[{"title":..., "start":..., "end":..., "allDay":..., "calendar":...}]}`), which is what to use if you build the list as a Dictionary instead of text. It reads ISO 8601 dates with or without a time zone, and dates written like `Dec 28, 2026 at 9:00 AM`. It does not read dates like `12/05/26`, because they could mean two things.

## 3. Run it every morning on its own

Set it a little before your brief (Settings, Proactive & Brief shows its time; say 8:30). Use **15 minutes before**.

1. Shortcuts, **Automation** tab, **+** (or **New Automation**).
2. **Time of Day**. Set the time. Repeat **Daily**. Next.
3. **Run Shortcut**, choose **Send calendar to Zeus**. Next.
4. Turn off **Ask Before Running** (some versions call it **Run Immediately**), and tap **Don't Ask**.
5. Optional: turn off **Notify When Run** if it shows.

**The phone must reach Zeus through Tailscale.** Zeus is only on your private Tailscale network, so the Tailscale VPN has to be connected when the Shortcut runs. In the Tailscale app, look for **VPN On Demand** and turn it on, so a request to a `.ts.net` address connects it. If a morning's upload does not arrive, Zeus says so in the brief and you can run the Shortcut by hand from the Home Screen.

## What I could not confirm

I looked these up and found no clear answer. Test them on your phone:

| Question | What to do |
|---|---|
| Does the automation run while the phone is **locked**, and does Calendar access work then? Apple's pages do not say; community reports differ, and some say iOS 18 restricts it. | Lock the phone, set the automation two minutes ahead, and look in Settings, Calendar. |
| Is **Ask Before Running** still the label, and where is **Notify When Run**? | Follow what the screen shows. |
| Does Find Calendar Events include **subscribed** calendars (such as holidays), **work or school** (Exchange / Microsoft 365) accounts and **shared** calendars when no Calendar filter is set? One report says holidays and birthdays are included; the others are not documented. | After the first run, compare the event count and look for one event from each. If one kind is missing, add another **Find Calendar Events** for it (Calendar is that calendar) and put its events in the same list. Shortcuts has no "or" across calendars. |
| Are there **limits** on events or days returned? | Zeus accepts 1000 events and 512 KB. If the phone sends more, Zeus refuses and says so; shorten 45 days. |
| Does **Get Contents of URL** work to a Tailscale address when the VPN is off, and does **VPN On Demand** cover Shortcuts? | Test with the VPN off; if it fails, open Tailscale first. |
| How are **all-day events** given (start and end times)? | Zeus reads midnight-to-midnight, to 23:59 and date-only forms. A multi-day all-day event showing a wrong last day would be the sign of another form. |
| Is a **File** body sent as plain text? | The first run's result says. |
| Does an old copy matter? | Not for safety: Zeus never treats a copy older than 36 hours as current. |
