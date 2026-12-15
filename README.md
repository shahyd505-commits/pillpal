# Pillpal

Pillpal is a medication tracker that counts down to your next dose. It runs in the browser, installs to your phone's home screen, works offline, and keeps all of its data on your device.

## Features

- **Prescriptions**: attach a photo or PDF of the prescription when you add a medication. View it later from the medication or from Settings.
- **First doses**: when adding a medication, say whether you are taking it now, took it at an earlier time, or have not started yet.
- **Dose timers**: each medication shows a live countdown to its next dose. It turns amber when the dose is due within 10 minutes and red when overdue.
- **Taken now**: one tap records the current time, and the next dose is scheduled from that time, not from the original plan.
- **Enter time**: log a dose you took earlier. Every logged dose can be undone or deleted from History.
- **History**: every dose, grouped by day.
- **Completed courses**: when a course reaches its number of doses or end date, or you mark it complete, it moves to the Completed tab with its dates, doses taken, late doses and full dose list. You can start the same course again from there.
- **Reminders**: optional notifications when a dose is due, while the app is open or in the background.
- **Backup**: save a backup file and restore it on this or another device. Nothing is ever uploaded.

## Privacy

Pillpal has no server and no account. Medications, doses and prescription files are stored in the browser's IndexedDB on your device. Clearing site data or uninstalling deletes them, so use **Settings → Save backup file** now and then.

## Running it

It is a static site with no build step.

```sh
npm start          # serves on http://localhost:8080
npm test           # unit tests for the dose scheduling logic
```

Any static file server works. To install it on a phone, host the folder on any HTTPS static host, open it in the phone's browser, and choose **Add to Home Screen** (iPhone) or **Install app** (Android).

## Project layout

```
index.html            page and dialogs
styles.css            styles, light and dark
src/app.js            UI and events
src/db.js             on-device storage (IndexedDB) and backup
src/schedule.js       dose timing logic, no DOM
sw.js                 offline cache and notification clicks
tests/                unit tests (node --test)
```

## Limits

- Pillpal does not read the text of a prescription. You enter the medicine name, dose and interval yourself.
- Phones may hold back reminders while the app is fully closed. The timers are always correct when you open it.

## Hosting on GitHub Pages

Pushes to `main` deploy automatically through `.github/workflows/pages.yml`. One-time setup: in the repository's **Settings → Pages**, set **Source** to **GitHub Actions**. GitHub Pages needs either a public repository or a paid GitHub plan.
