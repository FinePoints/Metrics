# WaltonCast project instructions

WaltonCast is a static website with a Firebase backend. GitHub repository: FinePoints/Metrics. Production site: https://metric.novixops.app. Firebase project: `opdslide`.

## Where to work

- `index.html` is Studio. Preserve the alignment of generated text and artwork on existing static slide backgrounds. Keep legacy themes and backgrounds available during migration.
- `display.html` is room administration and kiosk playback. Keep the slideshow in kiosk mode. Preserve room isolation, TV pairing, offline playback and existing schedules.
- `admin.html` is Control Center. Master Admin manages all rooms. Room Admin permissions stay scoped to the assigned room.
- `operations.js` and `operations.css` contain shared behavior and styles. `sw.js`, `updates.js` and the web manifests control installed app updates.
- `functions/index.js`, `firestore.rules` and `storage.rules` enforce backend permissions. Keep email-based sign-in and recovery disabled. Confirm through the UI before deleting user content or accounts.

## Keep changes focused

- Verify the requested branch or PR. Use `main` as the starting point for new work unless the user supplies another base. Review patches and search relevant sections of the HTML before reading whole files.
- Preserve unrelated edits. Reuse existing behavior and styles. Keep temporary feature switches easy to restore. New scheduled replacements in Studio are currently paused. Ordinary slide scheduling and immediate sends remain available.
- Avoid extra polling, listeners, writes and scheduled jobs when existing mechanisms suffice. Explain any meaningful Firebase usage change.
- Match verification to the change. Use syntax and focused mobile checks for UI changes. Run `node --test tests/playback.test.cjs` for playback changes and `node --test tests/auth.test.cjs` for backend authentication changes. Use the Firebase emulators and `tests/rules.cjs` for rules changes, with representative existing records.

## Publish

- Open a focused PR and summarize the tests and any rollout steps. Use the next patch version for app releases and keep the page versions, asset references and service worker cache version consistent. Documentation-only changes can keep the app version.
- Leave production deployment and PR merge to the user unless they explicitly ask you to perform them. For backend releases, give one copy-and-paste Google Cloud Shell command using the exact release commit and deploy only the changed Firebase targets. Follow the release order in `ROLLOUT.md`, then have the user verify one online kiosk before refreshing the rest.
