# Pillpal

Pillpal is a medication tracker that counts down to your next dose. It runs in the browser, installs to your phone's home screen, works offline, and keeps all of its data on your device.

## Features

- **Dashboard**: every active prescription, grouped by who it's for, with a live countdown for each medicine and a "Next dose" card. Filter by person.
- **Scan prescriptions**: take a photo or upload one or more photos or PDFs at once. Pillpal reads them on the device and fills in each medicine's name, dose, timing, course length and notes, plus the patient, medical centre, doctor, date and diagnosis. Misread medicine names, common with handwriting, are matched against a built-in list of medicine names and flagged for you to check.
- **Check before saving**: a review screen asks "Is this correct?" for every prescription. Edit anything, say who each prescription is for (Me, Mum, Ali…), and choose whether you've taken the first doses.
- **Taken now / Enter time**: logs a dose and schedules the next one from when it was actually taken. Doses can't be removed, but their time can be corrected while the prescription is active.
- **Edit while active**: medicine details, prescription details and dose times can be corrected until the prescription is completed.
- **Reminders**: notifications when a dose is due, a second reminder if it isn't taken, and a "Taken now" button on the notification (Android). For reminders that work even when Pillpal is closed, **Add reminders to calendar** saves the next two weeks of doses as a calendar file with an alert for each.
- **Refills**: set how many tablets, capsules or ml you have. Pillpal counts down with each dose, warns you before you run out (2 to 7 days ahead, your choice) and takes refills.
- **Export PDF**: a one-page-per-prescription record with patient details, each medicine, doses taken, late doses and every dose time, to share with a doctor.
- **App lock**: an optional PIN, plus Face ID, Touch ID or fingerprint where the phone offers it. With the lock on, notifications don't show medicine names. The PIN can't be recovered: the only way back in is Erase everything.
- **Completing a prescription**: when every medicine's course is finished, a pop-up asks you to mark the prescription complete. You can also complete it yourself from its menu.
- **Completed**: a list of completed prescriptions. Tap one to see its details, every medicine, doses taken, late doses and the full dose log. Completed prescriptions are locked.
- **History**: every dose by day, filterable by person. Doses on completed prescriptions are locked.
- **Settings**: expandable sections for Appearance (automatic, light or dark theme, six colours, text size), Reminders & refills, App lock, Backup & data, Privacy, and Erase everything.
- **No deleting**: records can't be deleted one by one. **Settings → Erase everything** (type ERASE to confirm) is the only way to remove data.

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
src/icons.js          line icons copied from Lucide (ISC licence)
src/lock.js           optional PIN / Face ID lock
src/report.js         PDF record of a prescription
src/ics.js            calendar file with dose reminders
src/drug-names.js     medicine names used to correct misread names
src/db.js             on-device storage (IndexedDB) and backup
src/schedule.js       dose timing logic, no DOM
src/ocr.js            on-device text reading for photos and PDFs
src/rx-parse.js       turns prescription text into medication suggestions
vendor/               Tesseract.js (OCR), PDF.js and jsPDF, bundled so nothing loads from a CDN
sw.js                 offline cache and notification clicks
tests/                unit tests (node --test)
```

## Limits

- Scanning works best on printed or typed prescriptions. Handwriting is often misread, so always check the review screen.
- The first scan downloads the text reader (about 7 MB) from the app's own site. After that it works offline.
- Phones may hold back reminders while the app is fully closed. The timers are always correct when you open it.

## Hosting on GitHub Pages

Pushes to `main` deploy automatically through `.github/workflows/pages.yml`. One-time setup: in the repository's **Settings → Pages**, set **Source** to **GitHub Actions**. GitHub Pages needs either a public repository or a paid GitHub plan.
