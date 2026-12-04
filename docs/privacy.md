# Privacy and data handling

WorkPulse records work activity on office computers. This page sets out exactly what it collects, who can see it, how long it is kept, and how to delete it, so that you can explain it to employees honestly. It ends with a notice template you can adapt.

All data stays on the server you run. WorkPulse sends nothing to FinDeependence, to the authors, or to any third party. There is no analytics or tracking code in the dashboard or agent, and fonts are bundled rather than loaded from the internet.

## What is recorded

Only while tracking is on. Tracking stops when the employee stops it (if allowed), signs out or quits the agent, and pauses automatically while the screen is locked or the computer sleeps.

| Data | Detail | Can be turned off |
|---|---|---|
| Working time | When tracking started and stopped, and why (stopped, locked, slept, shut down, signed out, agent closed). | No: this is the core of the product. |
| Activity per minute | Seconds tracked, seconds idle, seconds with any keyboard or mouse input, and a count of key presses and mouse actions. | No |
| Applications | The name of the app in front, for example `EXCEL.EXE`. | No |
| Window titles | For example the document name in Excel. | Settings → Tracking & privacy → *Record window titles* |
| Websites | The **site name only**, for example `mail.google.com`. Never the page address, search terms or page contents. | Settings → *Record websites* |
| Screenshots | A set number per hour (default 12) at random moments, of every screen, with the app and activity at that moment. | Settings → *Screenshots per hour* = 0. Blurring: *Blur screenshots* (blurred on the computer, before upload). |
| Computer | Computer name, operating system and version, agent version, and how far its clock is off. | No |
| HR records | Leave and offline-time requests, approvals, attendance corrections and holidays entered in the dashboard. | n/a |

## What is never recorded

- What is typed: no keystroke contents, passwords, messages or clipboard. The agent counts *that* a key was pressed, never *which* key.
- Full web addresses, search terms, or the content of pages, emails, chats or files.
- Camera, microphone or location.
- Anything while tracking is stopped, the screen is locked or the computer is asleep.
- IP addresses (none are stored in the database).

## Who can see it

| Role | Can see |
|---|---|
| **Employee** | All of their own data: their day, apps and websites, screenshots, attendance, timesheets and leave. They cannot see anyone else's. |
| **Manager** | Data for the employees in the teams they manage, and approvals for them. Not other teams, and not their own approvals. |
| **Admin** | Everything, plus settings, employees and the audit log. Only admins can delete screenshots or employees. |

Every settings change, attendance correction, approval and deletion is written to the **audit log** (Settings → Audit log) with who did it and when.

## How long it is kept

Old data is removed automatically (the check runs every six hours):

| Data | Default | Setting |
|---|---|---|
| Screenshots (images and records) | 90 days | Settings → Tracking & privacy → *Keep screenshots for*, 1 to 3650 days |
| Activity minutes and app/website records | 730 days | *Keep activity data for*, at least 30 days |
| Upload receipts (used to prevent double counting) | 30 days | fixed |
| Accounts, sessions, leave, offline time, corrections, audit log | until the employee is deleted | n/a |

Attendance, timesheets and reports are calculated from activity data, so days older than the activity retention window no longer show worked time. Export the reports you need to keep (Reports → CSV) before then.

## Deleting an employee's data

1. **Employees & teams** → *Edit* → **Disable employee**. They are signed out everywhere and their computers stop uploading, but their data is kept (for example for final settlement).
2. When the data is no longer needed: open them again (tick *Show disabled*) → **Delete permanently**, and type their name to confirm. This erases their account and everything recorded about them, including screenshot files on disk. The audit log keeps a line saying who deleted whom, and nothing else.

To remove a single screenshot, open it in **Screenshots** and choose *Delete* (admins only).

Backups made with `npm run backup` are separate copies: delete or rotate them according to your policy (14 are kept by default).

## Security

- Use HTTPS in production (the Docker Compose setup does this automatically). Data is then encrypted on the network.
- Passwords are stored as bcrypt hashes. Dashboard sessions use HttpOnly, SameSite=Strict cookies, and write requests require a header that other websites cannot send. Sign-in attempts are rate-limited.
- Each computer has its own token, stored encrypted by the operating system's key store. Disabling the employee, or revoking the computer under Employees & teams → Devices, invalidates it immediately. Resetting a password signs the person out of the dashboard.
- Screenshots are only served to signed-in users allowed to see that employee.
- The server's data folder holds everything. Restrict access to that machine and to its backups.

## Telling employees

The agent shows every employee a notice before the first recording. It names your company and states what is recorded under your current settings (screenshots per hour, whether websites are recorded) and what is never recorded. The employee must accept before anything is recorded.

That on-screen notice is short. Most employers also give a written notice, and put monitoring in the employment contract or IT policy.

**India (Digital Personal Data Protection Act, 2023).** Personal data processed for employment purposes can fall under the Act's "legitimate uses" (section 7), but the Act also gives employees rights to information, correction and erasure, and to a way of raising grievances. Data should be limited to what is needed and kept only as long as needed, which the settings above support. Rules under the Act are being phased in. **This page is not legal advice:** check your notice and retention periods with your legal adviser.

## Notice template

Adapt the parts in [brackets]. Delete rows for anything you have switched off.

---

**[Company name]: notice about work-time and activity monitoring**

**What we use and why.** We use WorkPulse on company computers to record working time and attendance, to prepare timesheets and reports, to approve leave and offline work, and to protect company and client information. [Add or remove purposes.]

**What is recorded, only while tracking is on during work:**

- when you start and stop work, and idle time (no keyboard or mouse input for [5] minutes or more);
- how many keyboard and mouse actions occur each minute, never what you type;
- the application in use, [the window title,] [and the name of the website, such as mail.google.com];
- [[12] screenshots per hour, taken at random moments, of all screens [blurred]];
- the computer's name and operating system.

**What is never recorded:** what you type, passwords, messages, full web addresses or search terms, your camera, microphone or location, or anything while tracking is stopped, the screen is locked or the computer is asleep.

**Who can see it.** You can see all of your own data in the dashboard at [server address]. Your reporting manager can see data for their team. [HR / administrators] can see all data. Every change and deletion is logged.

**How long it is kept.** Screenshots for [90] days; activity data for [24 months]; leave and attendance records for [the duration of employment plus N years / as required by law].

**Your rights.** You can ask [contact] for a summary of your data, to correct it (for example through an attendance correction or an offline-time request), or to delete it when it is no longer needed for the purposes above or required by law. For concerns or grievances, contact [name, email]. [If you are in India, you may also approach the Data Protection Board of India after using this route.]

**Personal use.** Please do not use the company computer for private matters while tracking is on. [If employees may stop tracking: You can stop tracking for breaks and personal time from the WorkPulse tray icon; nothing is recorded while it is stopped.]

I have read and understood this notice.

Name: ______________________  Signature: ______________________  Date: ____________

---
