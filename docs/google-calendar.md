# Google Calendar in the morning brief

Zeus's main calendar source. Before each morning brief, Zeus asks one small **hidden T3 session** to read your Google Calendar, checks what came back, and keeps it as the calendar copy the reminders use. There is nothing to set up in Zeus except making sure the account has the Google connector.

## What you need

- A T3 account that has **Google Calendar connected** (the claude.ai connector). Zeus uses the account named in **Settings, Calendar**. The default is `claudeAgent`. If your main chat runs on another account, the calendar still reads through this one.
- Zeus connected to T3 Code when the brief runs.

## What it does

1. Zeus makes one hidden session called `[zeus-internal] Calendar reader` on a small model with low effort, in T3's `auto` mode. It stays out of Zeus's session list and sends no alerts. The same session is reused every day.
2. It tells the session to find the Google Calendar tools (searching for them, and waiting a little, because the connector can still be connecting when a session starts), list your calendars, and list each one's events for the next 45 days.
3. The session answers with title, start, end, all-day and calendar name for each event. Notes, places, guests and links are left out.
4. Zeus **checks the work** before keeping it, from the session's own tool activity:
   - a completed calendar list and event read can be seen, and no page was left unread;
   - no other tool ran, and the events returned are the ones the tools replied with;
   - the dates can be read. A time written with an offset keeps its exact moment, and the day and clock time are worked out in the event's **own time zone** (else this computer's), never the calendar's default zone, so a calendar shown in one zone that holds events made in another does not show an hour wrong.
5. It keeps only title, days, calendar name and the moment, in the data folder (`calendar-google.json`). Each good read replaces the last.

## When it cannot read

A missing connector, a sign-in that has expired, a timeout, a session that waits for an approval, a list that is cut off, or a read that fails the checks above counts as **"couldn't read"**. The old copy is kept and keeps ageing, **an empty answer is never taken as a free calendar**, and the brief still arrives with one line saying the calendar could not be read and why. Settings, Calendar says the same in plain words, with **Check now** to try again.

## Is it really read-only?

**Only partly, and Zeus cannot make it more.** The session is told to read and nothing else, and to treat event text as data. That is an instruction. T3 gives Zeus no way to allow some tools and refuse others for a session, so nothing technical stops a session that ignores it. Two things limit the harm: the session runs in `auto` mode rather than full access, and Zeus reads its activity afterwards and **throws away** the read (and says so) if any tool other than the two calendar reads, and the search that finds them, was used. That detects a misstep; it does not undo one.

## Settings

Settings, Calendar shows the source, the account (a list of the Claude accounts T3 has), when Google was last read, how many events and calendars, **Check now**, and **Turn off**. Turned off, Zeus makes no session and no read.
