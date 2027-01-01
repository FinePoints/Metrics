# WaltonCast project instructions

WaltonCast is a static website with a Firebase backend. GitHub repository: FinePoints/Metrics. Production site: https://metric.novixops.app. Firebase project: `opdslide`.

## Where to work

- `index.html` is Studio. Preserve the alignment of generated text and artwork on existing static slide backgrounds. Keep legacy themes and backgrounds available during migration.
- `display.html` is room administration and kiosk playback. Keep the slideshow in kiosk mode. Preserve room isolation, TV pairing, offline playback and existing schedules.
- `admin.html` is Control Center. Master Admin manages all rooms. Named Store Leads can assign individual logins within their store. Shared room passwords stay scoped to their room.
- `operations.js` and `operations.css` contain shared behavior and styles. `sw.js`, `updates.js` and the web manifests control installed app updates.
- `functions/index.js`, `firestore.rules` and `storage.rules` enforce backend permissions. Keep email-based sign-in and recovery disabled. Confirm through the UI before deleting user content or accounts.

## Keep changes focused

- Verify the requested branch or PR. Always check for an open PR and add the work there by default. Open a separate PR only when there is no suitable open PR or the work needs independent review or release. Explain why in the handoff. Use `main` as the base for a new PR unless the user supplies another base. Review patches and search relevant sections of the HTML before reading whole files.
- Preserve unrelated edits. Reuse existing behavior and styles. Keep temporary feature switches easy to restore. New scheduled replacements in Studio are currently paused. Ordinary slide scheduling and immediate sends remain available.
- Avoid extra polling, listeners, writes and scheduled jobs when existing mechanisms suffice. Explain any meaningful Firebase usage change.
- Match verification to the change. Use syntax and focused mobile checks for UI changes. Run `node --test tests/playback.test.cjs` for playback changes and `node --test tests/auth.test.cjs` for backend authentication changes. Use the Firebase emulators and `tests/rules.cjs` for rules changes, with representative existing records.

## Publish

- Open a focused PR and summarize the tests and any rollout steps. Use the next patch version for app releases and keep the page versions, asset references and service worker cache version consistent. Documentation-only changes can keep the app version.
- Leave production deployment and PR merge to the user unless they explicitly ask you to perform them.
- Check the Firebase diff before giving deployment instructions. Distinguish new functions from updates to existing functions. Whenever Firebase deployment is required, include a copyable Google Cloud Shell command in both the final chat response and the PR, including for updated functions, rules, or other Firebase targets. Omit deployment commands when no deployment is needed.
- For Cloud Shell, reuse the checkout at `~/Metrics` and the installed Firebase CLI. Give a fenced bash command that starts with `cd ~/Metrics && git fetch origin && git checkout RELEASE_COMMIT`, replacing `RELEASE_COMMIT` with the exact release commit. Deploy only the changed targets with `firebase deploy --project opdslide --only TARGETS`. Skip `npm ci` for rules-only deployments. For function deployments, include `npm ci --prefix functions` only if dependencies need installing or the lockfile changed. Follow the release order in `ROLLOUT.md`, then have the user verify one online kiosk before refreshing the rest.
- **Live kiosk impact.** Explicitly alert the user in both the PR description (`Rollout`) and final chat response whenever a change could cause currently running kiosks to crash, reload, lose pairing, or stop working (such as changes to `trustedKiosks`, `kioskEpoch`, rules/session checks, or cached asset/service-worker contracts). State clearly when a change is safe for running kiosks.

## Write on GitHub

- **PR titles.** Name the change in plain language and use WaltonCast’s UI terms where relevant. For an app release, lead with the version, as in `v1.3.3 shows progress when sending to the slideshow`. For maintenance and documentation, use a short action title, as in `Use Node.js 24 runtimes for checkout and setup-node`.
- **Commit subjects.** Start with an action verb and describe the specific change, as in `Show upload and publication progress when sending a slide`.
- **PR descriptions.** Use `Summary` and `Verification`, and add `Rollout` when someone needs to take a step. Explain what changes for the user or operator. Name the checks that ran and their results, and distinguish simulated checks from live verification. State any failed or skipped checks that affect confidence. Include deployment targets or manual verification only when they apply.
- **PR and issue comments.** Post comments when there is a decision, blocker, new result, or handoff the reader needs. Lead with the outcome, link the relevant commit, code line, or workflow run, and say who needs to act when there is a next step. For a review finding, link the affected code and explain what breaks and when.
- **Follow-up edits.** Keep the existing PR title and description current as the scope or verification changes. Put the lasting summary there so the next maintainer or agent can understand the PR without reading the whole comment thread.
