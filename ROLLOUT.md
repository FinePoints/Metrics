# WaltonCast v1.2.69

This combined release covers the six planned updates after v1.2.62. Studio uses the original static slide templates, generator IDs and positions. Existing room passwords, sessions, TV pairings and schedules carry forward.

## Publish in this order

1. In a Cloud Shell signed in to the Firebase project owner account, use Node.js 22. From the repository root or extracted backend folder run `bash deploy-waltoncast.sh --check` to install dependencies and run offline checks. For Firebase CLI authorization if needed use `npx --yes firebase-tools@14.27.0 login --no-localhost`.
2. Run `bash deploy-waltoncast.sh` for the Firebase project `opdslide`. This updates Firestore and Storage rules, callable functions and a Firestore activity trigger. It leaves Hosting, CORS and the existing 12-hour display cleanup job alone. Use this script for this release in place of the older auth-only script. The first Eventarc deployment can require service activation and time for IAM permissions to propagate.
3. Merge the web update on GitHub or publish the supplied website files alongside your existing images and assets. Keep the existing domain and path. Reload Studio, Control Center and each kiosk. **Check for v1.2.69 in Live Displays before enabling approval or recurring schedules. Older clients do not interpret those fields.** Offline kiosks may continue their last synchronized playlist until reconnected.
4. Keep Firebase anonymous sign-in enabled. Leave email providers disabled. This release retires manager email links, temporary email assignments and email recovery. The app does not send mail. The deployment does not change Firebase provider settings.
5. Test in a pilot room. A web rollback should first disable review and resolve pending slides on the current version. Do not roll back to functions without authenticator support while 2FA is enabled.

## Access and activity

Open **Control Center → Access & Activity** to view sign-ins and sign out devices. Existing room and Master Admin passwords continue working. A room password reset ends room sessions and invalidates TV pairing.

The panel lists active master sessions and selected-room sessions. Refresh manually for new events. A signed-in Master Admin can revoke one session. The most recent 100 events include sign-ins, failed credential checks, grants, security changes and slide writes. Shared logins show device identifiers. Attribution can fall back to a device or server identity. Firestore triggers are asynchronous.

Authenticator setup uses a private time-based setup key and six-digit codes. Save a secure backup of your authenticator before enabling it. Enter the current master password, generate a setup key, add it to an authenticator app and verify the code. Security changes sign out master sessions. Wait for a new code after setup. Losing both the key and authenticator requires project-owner assistance.

## Publishing and playback

- Control Center can require review for room uploads and edits, hold individual slides, and approve them. Submitting a replacement pauses that slide until approved. Reordering alone keeps the approval state. Disabling review leaves already held slides pending. Holding a slide controls playback. Authorized room clients can still read it.
- In a slide's publishing options, select destination rooms. Each receives a new independent copy and its schedule. Repeating a publish creates another copy. Publication is sequential. On partial failure, check the completed rooms before retrying.
- Expand **Repeat, duration & countdown** in either editor or the upload form. Absolute start and end dates bound weekly windows. Blank days mean daily. TV local time controls weekly windows and quiet hours. Overnight windows belong to the starting day. Durations accept 3–3600 seconds or inherit the kiosk setting. Countdown overlays disappear at zero. Set an end separately to stop playing. No default expiration applies.
- Display → Kiosk Settings applies transitions and quiet hours to the whole room. Quiet hours pause playback and black out the browser while keeping it connected. Hardware power and operating system sleep remain device settings. Important announcements override quiet hours.
- Live Displays shows check-in status, version and today's per-TV play starts for up to 200 slides, reported with existing heartbeats. Counters rely on device storage and reset each local day. These are operational estimates. Request snapshot reconstructs a small kiosk preview from the slide and overlays. It requires image CORS and excludes the rest of the device. The following heartbeat replaces it. An offline TV may leave its last preview until cleanup.
- Alerts cover the room currently open in Control Center or Display. Offline means no heartbeat for 100 seconds. Expiration reminders cover the next 24 hours. Optional browser notifications depend on browser permission and the dashboard running. No background push service is configured.

## Usage and checks

No new scheduled jobs. Firestore reads and writes, event storage, the slide trigger, image copies and preview traffic can add usage or charges on Blaze. Each changed slide document can produce one event, including bulk reorders. Event records persist until separately removed. Review retention and budget alerts before wider use. Never publish exported credentials.

Offline tests run with `npm ci --prefix functions` followed by `node --test tests/auth.test.cjs tests/playback.test.cjs`. For optional emulator tests install Java 21 and run in a disposable working copy.

```bash
npm install --no-save --ignore-scripts firebase@11 @firebase/rules-unit-testing@4 firebase-tools@14.27.0
export GCLOUD_PROJECT=demo-waltoncast
npx firebase emulators:exec --config firebase.test.json --project demo-waltoncast --only firestore,storage 'node tests/rules.cjs'
npx firebase emulators:exec --config firebase.test.json --project demo-waltoncast --only firestore,auth 'node tests/integration.cjs'
```
