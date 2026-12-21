# WaltonCast (formerly Slide Metrics, OPD Live Slideshow & Administration)

## Recent Releases

### v1.2.80 (Dec 20, 2026) — Externalized Scripts, Tightened CSP & CI
- Extracted page scripts into `studio.js`, `display.js`, and `admin.js`, removed all inline `<script>` / `onclick` / `onsubmit` attributes, and dropped `'unsafe-inline'` from `script-src` in the CSP.
- Updated `updates.js` to read `data-version` (with backwards-compatible fallback for v1.2.79 clients) and updated `sw.js` to precache `display.js` and allow `studio.js`/`display.js` offline.
- Added GitHub Actions CI (`.github/workflows/test.yml`) running JS/JSON syntax checks and `tests/auth.test.cjs` + `tests/playback.test.cjs`.

### v1.2.79 (Dec 20, 2026) — Shared Assets & Cloud Functions Hardening
- Extracted shared WaltonCast UI theme CSS into `shared.css` and shared Firebase config, `sessionStart`, and Version History / Recycle Bin tools into `shared.js`.
- Hardened Cloud Functions (`deleteRoom` full subcollection/Storage cleanup, chunked batches, `accountKey` pruning, and audit log; `manageTrustedKiosk` pairing rate limits and constant-time digest checks; `renameRoom` audit log; `checkRoomStatus` `rights` guard) and added unit tests in `tests/auth.test.cjs`.

### v1.2.78 (Dec 19, 2026) — Pause New Scheduled Replacements
- Paused new scheduled replacements in Studio via `SCHEDULED_REPLACEMENTS_ENABLED = false` while keeping existing queued replacements cancelable and immediate publishing available.

### v1.2.77 (Dec 19, 2026) — Kiosk Recovery, Security Rules & Studio/Admin Fixes
- Fixed kiosk watchdog listener churn, unblocked offline kiosk startup, fixed duplicate-URL offline readiness, and tightened Firestore `photos` schema and Storage raster upload rules.

---

## Historical Changelog (Pre-WaltonCast)

**Compiled:** December 13, 2026  
**Latest recorded versions:** `index.html` 1.3.3 | `display.html` 1.2.15 | `admin.html` version unknown

This history covers all eleven available HTML snapshots, including the two original baselines. Entries were checked against the actual successive file differences. Earlier releases, exact individual release timestamps, and live deployment status are not available. Entries describe implemented code, not confirmed production behavior.

## Release overview

| Component | Version | Release focus |
|---|---|---|
| Administration (`admin.html`) | Unknown | Standalone source unavailable; related admin workflow documented below |
| Slide Metrics | 1.3.3 | Connection-aware Send to Slideshow button |
| Live Slideshow | 1.2.15 | Fullscreen recovery |
| Slide Metrics | 1.3.2 | Remember Room Code repair |
| Live Slideshow | 1.2.14 | Remember Room Code repair |
| Live Slideshow | 1.2.13 | Network resilience and offline image cache |
| Slide Metrics | 1.3.1 | Remove default room |
| Live Slideshow | 1.2.12 | Remove default room |
| Live Slideshow | 1.2.11 | Long-running kiosk reliability |
| Live Slideshow | 1.2.10 | Shared login workflow |
| Slide Metrics | 1.3.0 | Original supplied baseline |
| Live Slideshow | 1.2.9 | Original supplied baseline |

## Slide Metrics (`index.html`)

### 1.3.3 — Connection-aware Send to Slideshow
- Added a muted slate-gray (`#64748b`) Send to Slideshow button when no verified room connection exists; connected state retains the original blue.
- Button remains clickable while disconnected and opens the Live Slideshow Connection panel.
- Scrolls the login panel into view and focuses Room Code or Admin Password as appropriate.
- Checks connection before slide validation or rendering.
- On detected session expiration or permission denial, reopens login; permission denial also clears the verified connection state.
- Added connection-aware button tooltips and more actionable error messages.

### 1.3.2 — Remember Room Code repair
- Removed unused legacy room lookup from preference restoration.
- Prevented shared-authentication events from overwriting the remembered preference.
- Added cross-tab storage-event handling for room code, remember flag and explicit opt-in marker.
- When remembering is enabled, fills an empty room field from the saved value and begins watching the corresponding shared session.

### 1.3.1 — Remove automatic default room
- Removed the hardcoded room code from the input, configuration and default display/kiosk links.
- Remember Room Code is unchecked by default.
- Requires explicit opt-in marker (`sm_room_manual_v2`) before restoring previously saved room codes.
- Removed fallback to the last-used room during preference restoration.
- Prevented shared authentication from automatically selecting a room in an empty field.
- Added empty-room validation to connection and sending actions.

### 1.3.0 — Original supplied baseline
- Existing Slide Metrics editor, including fulfillment metrics, department metrics, associate rankings, title slide and customer shoutouts.
- Fiscal-week selection, slide preview and JPG export.
- Live Slideshow Connection panel with room/password login, remember preference, shared Firebase session handling and display/kiosk links.
- Existing Send to Slideshow upload workflow and application version checking.

## OPD Live Slideshow (`display.html`)

### 1.2.15 — Fullscreen recovery
- Added fullscreen state detection and fullscreen change/error listeners, including vendor-prefixed events.
- Attempts recovery when focus or page visibility returns and on supported user gestures.
- Added a Restore Fullscreen button when kiosk is active but fullscreen is unavailable.
- Stage taps and eligible keyboard interactions can request fullscreen again.
- Protects intentional kiosk exit against outstanding fullscreen requests.
- Integrates fullscreen UI checks into the kiosk watchdog; playback remains independent of fullscreen state.

### 1.2.14 — Remember Room Code repair
- Saves explicit room preferences on checkbox changes and room input while remembering is enabled, rather than relying solely on successful login.
- Restores saved preference when opening the login modal.
- Updates the saved room when switching rooms with remembering enabled.
- Added shared storage-event handling to synchronize preference controls.
- Removes legacy stored password value when saving room preferences.

### 1.2.13 — Network resilience
- Skips software version checks and automatic reloads during kiosk mode or while offline; checks again on exiting kiosk mode.
- Prevents overlapping version checks and rechecks kiosk/online status before reloading.
- Added in-memory image cache targeting 32 slides and 128 MiB estimated decoded image memory.
- Preloads upcoming slides during online kiosk operation and reuses loaded image elements to avoid repeat network requests.
- Deduplicates in-flight image requests; uses timestamped URLs for updated slide images.
- Preserves the existing slide list when Firestore delivers cached snapshots while slides are already present.
- Retains image failure retry/skip behavior and resumes preloading after connectivity returns.
- Intended to reduce exposure to intermittent browser-level TLS errors by avoiding unnecessary navigation.

### 1.2.12 — Remove automatic default room
- Removed hardcoded room from configuration, room labels and placeholders.
- Shows Not selected before a room is chosen; prompts for room login when no room is available.
- Remember Room Code is unchecked by default; restores only explicitly opted-in saved rooms.
- Retains intentional room query parameters and kiosk URL behavior.
- Guards room-dependent initialization/watchdog behavior against empty room codes.

### 1.2.11 — Long-running kiosk reliability
- Persists kiosk state in the URL (`kiosk=1`) for restoration after reload; removes it on exit.
- Adds wake-lock release recovery with a three-second retry and guards against overlapping requests.
- Introduces a 30-second kiosk watchdog for playback and server connectivity.
- Performs server probes when no recent confirmed server sync exists; uses a 15-second probe timeout and schedules reconnect after repeated failures.
- Guards against callbacks from superseded listeners and image loads.
- Retains the last successfully loaded image while loading the next; adds a 15-second image timeout and retry/skip delays capped at 30 seconds.
- Restarts playback timers after successful image load; detects stalled playback.
- Adds offline connection indicator and protects existing slide data from empty cached snapshots.

### 1.2.10 — Shared login workflow
- Replaces password-only gate with Room Code and Admin Password connection form.
- Adds Show/Hide password control, connecting status, room normalization and required-field checks.
- Uses the same room preference storage keys and server-side `unlockRoom` workflow as Slide Metrics.
- Waits for Firebase authentication readiness and recognizes existing unlocked room sessions.
- Broadcasts successful authentication and switches rooms when requested.
- Adds specific room-not-found, incorrect-password and rate-limit error handling.
- Changes remember-password label to Remember Room Code and removes legacy saved password on successful login.
- Fixes initialization failure from referencing an absent `fill16x9Toggle` control.

### 1.2.9 — Original supplied baseline
- Existing live slideshow with Firebase synchronization, room switching and admin gate.
- Gallery, slide ordering, uploads, captions, playback controls, timing controls, QR links and kiosk mode.
- Existing fullscreen and screen wake-lock requests, automatic update checking and reconnect functionality.

## Administration (`admin.html`) and shared admin workflow

**Standalone Admin page status:** The separate `admin.html` file is acknowledged as a component of NovixOps, but no source snapshot or independently verified version history is available in this export. The following is the known administration functionality and change history evidenced by the supplied `display.html` and `index.html` files. These entries are not claims that the same changes were implemented in `admin.html` itself.

### Known administration functionality (verified in related pages)
- Room-scoped admin authentication using Room Code and Admin Password, Firebase authentication and server-side admin sessions.
- Admin QR code and copyable room-specific admin and kiosk links. The verified QR link opens `display.html` in admin mode (`?room=…&mode=admin`), rather than a standalone `admin.html` route.
- Room switching and admin lock/session clearing.
- Room password setup/change via the `changeRoomPassword` callable function.
- Direct photo uploads with optional captions and upload progress; gallery management including slide deletion and reordering for unlocked admins.
- Live Firebase synchronization of slideshow content and slide uploads from Slide Metrics.

### Known related administration changes
| Related release | Administration change |
|---|---|
| Display 1.2.9 / Index 1.3.0 | Baseline admin gate, room management, QR access and authenticated slide management. |
| Display 1.2.10 | Shared room/password login, show/hide password, authentication readiness, session recognition and improved login errors. |
| Index 1.3.1 / Display 1.2.12 | Removed default room code and required explicit room selection or remembered-room opt-in. |
| Index 1.3.2 / Display 1.2.14 | Repaired remembered-room preference and cross-tab synchronization. |
| Index 1.3.3 | Disconnected Send to Slideshow opens login; expired sessions or permission failures prompt reconnection. |

No standalone Admin page release dates, version numbers, source diffs or deployment claims have been fabricated. The technical diff export remains limited to the eleven available Index and Display snapshots.

## Current operational behavior and limitations
- New, edited, deleted or reordered slides are intended to synchronize through Firebase without a full page reload, including in kiosk mode.
- Software updates and slide-content updates are separate: automatic display software reloads are deferred during kiosk mode, while live slide listeners remain active.
- Image cache is in memory, not guaranteed to survive refresh or browser termination; its limits are targets, not a hard process-memory cap.
- Browser fullscreen restoration and wake locks remain subject to browser/OS permissions. A physical tap may be required.
- Browser storage must be available for remembered room codes; explicit room URLs can select a room independently of the remember preference.
- HTML changes do not repair invalid TLS certificates. Network resilience can reduce reload exposure but cannot bypass browser certificate verification or corporate network controls.
- Walmart network interference was discussed as a possible explanation for intermittent certificate/page-load errors, not established as a verified root cause.
- No backend, DNS, CNAME, service-worker or GitHub configuration changes are included in the supplied HTML revisions. Backend behavior and compatibility have not been independently verified.
- Live Firebase authentication, cross-device persistence, offline playback, fullscreen recovery and extended 24/7 operation require production/device testing.

## Source snapshots
- `index.html` (1.3.0), `no-default/index.html` (1.3.1), `remember-fix/index.html` (1.3.2), `send-login/index.html` (1.3.3).
- `display.html` (1.2.9), `updated/display.html` (1.2.10), `kiosk/display.html` (1.2.11), `no-default/display.html` (1.2.12), `network-resilient/display.html` (1.2.13), `remember-fix/display.html` (1.2.14), `fullscreen-fix/display.html` (1.2.15).
