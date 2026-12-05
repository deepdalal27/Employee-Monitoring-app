# How WorkPulse calculates every number

The goal is that every figure on the dashboard can be explained to the second and reproduced from the raw data. This page defines each one and explains how double counting, lost data and wrong clocks are prevented.

## The raw data

The agent keeps a per-second ledger while tracking is on, and sends:

| Record | What it holds |
|---|---|
| **Activity minute** | For each clock minute: `tracked_s` (seconds the agent was running, 0–60), `idle_s` (of those, seconds classed idle) and `input_s` (seconds in which a key or the mouse was used). |
| **App segment** | A stretch of time in one foreground app: start, end, app name, window title, website. Split at most every 5 minutes. |
| **Session** | When tracking started and stopped, and why (stopped, screen locked, computer slept, shut down, signed out, agent closed). |
| **Screenshot** | Image, time taken, app/website at that moment, and activity in the minutes before. |

All reports are calculated from these records when you open the page, so changing a setting (work hours, idle threshold for future data, productivity rules, full-day hours) is reflected straight away.

## Definitions

| Figure | Definition |
|---|---|
| **Tracked time** | Sum of `tracked_s`: time the agent was clocked in on the computer, idle included. |
| **Idle time** | Sum of `idle_s`. A stretch with no keyboard or mouse input longer than the idle threshold (Settings, default 5 min) is idle **in full, from its first second**, not just the part after the threshold. |
| **Active time** | Tracked − idle. |
| **Offline time** | Approved manual entries for work away from the computer. They can never overlap tracked minutes. |
| **Worked time** | Active time + approved offline time. This is the figure in timesheets and reports. |
| **Activity %** | `input_s ÷ active seconds`: the share of active seconds with any input. Reading or listening still counts as active time, but lowers activity %. |
| **Productivity %** | Productive time ÷ time in apps & websites. Each app or site is productive, neutral or unproductive according to the rules in Settings, and anything without a rule is neutral. A team-specific rule wins over a company-wide one for that team's members. |
| **First in** | The exact second of the first tracked activity that day, in the office time zone. |
| **Last out** | The exact second of the last tracked activity that day. |
| **Late** | First in after office start + late grace (default 09:30 + 15 min). |
| **Left early** | Last out before office end − early-leave grace. Not shown while the person is still working. |

### Attendance status for a day

Checked in this order, first match wins:

1. **Not joined**: before the employee's joining date.
2. **Holiday**: the date is in the holiday list.
3. **On leave**: approved full-day leave.
4. **Week off**: not a working day (Settings). If they worked anyway, it shows as present (at least half-day hours) or half day.
5. Future dates are blank, or "On leave" for approved future leave.
6. **Approved half-day leave**: half day if they worked at least half-day hours, otherwise on leave.
7. **Present**: counted time ≥ full-day hours (default 8 h).
8. **Present (day in progress)**: today, until one hour after office end, once they have any tracked time.
9. **Half day**: counted time ≥ half-day hours (default 4 h).
10. **Absent**: otherwise.

*Counted time* is tracked time + offline time by default. Settings → Work hours can switch this to active time only (idle excluded).

An admin correction (Attendance → click a day) overrides the calculated status, is marked on the register, and is kept in the audit log. Removing it returns the day to the automatic status.

## Why the numbers can be trusted

### On the computer

- **Wall-clock accounting, not timers.** Every tick accounts for exactly the seconds between the last tick and now, so a busy or slow computer never loses or invents time.
- **Gaps are never counted.** If more than 15 seconds pass between ticks (sleep, a frozen process, someone changing the clock), that gap is left out.
- **Idle is reclassified backwards.** Seconds are held back until the idle threshold (+5 s) has passed. If no input arrived, the whole stretch since the last input becomes idle.
- **Sleep and lock stop the clock.** On lock or sleep, tracking stops; a trailing stretch of 30 s or more without input is marked idle. Tracking resumes on unlock or wake.
- **Nothing is lost offline.** Finished data goes into an on-disk queue first and is uploaded with retries and backoff. It survives restarts and network outages, and is sent when the connection returns.

### On the server

- **Exactly-once upload.** Every batch has an id. A retried batch is recognised and not applied again. App segments and screenshots are also idempotent by id.
- **No minute exceeds 60 seconds.** Partial minutes from separate batches add up, but each minute is capped at 60 s.
- **Two computers are not double counted.** If someone uses two PCs at once, each minute counts once: the larger of the two.
- **Wrong PC clocks are corrected.** The agent sends its own clock with every upload. If it is more than 30 s off the server, all timestamps in that upload are shifted by the difference. Data claiming to be more than 2 minutes in the future is rejected.
- **Days follow the office time zone.** Days run midnight to midnight in the configured zone (default Asia/Kolkata), and daylight-saving changes are handled for offices that have them.
- **Manual time cannot double count.** An offline-time request that overlaps any tracked minute is refused.

## Tests that guard this

`server/test/api.test.js` and `agent/test/*.test.js` check, among others:

- a retried batch is applied exactly once;
- partial minutes from two batches add up but never exceed 60 s;
- a PC clock 10 minutes slow is corrected, and data from the future is rejected;
- two devices in the same minute are not double counted;
- first-in and last-out are exact to the second, and late is flagged;
- activity and productivity percentages, including team-specific rules;
- re-categorising a site updates past reports;
- a day in progress shows present, not half day;
- leave, half days, holidays, week offs and admin corrections;
- manual time cannot overlap tracked time;
- the tracker's second-by-second accounting, idle reclassification, gap handling and stop.

The end-to-end test (`agent/test-e2e/run.js`) runs the real agent against a real server and checks that a measured tracking session arrives on the server with the right duration.

## Limits worth knowing

- The agent measures time **at the computer**. Work away from it needs an offline-time entry.
- If an employee quits the agent from the tray, tracking stops. The session shows "Agent closed" and the person appears offline, so the gap is visible rather than hidden.
- Activity % counts whether input happened, not how much or what. Reading a long document is real work with low activity; judge it alongside the apps in use.
