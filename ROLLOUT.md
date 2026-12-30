# WaltonCast v1.2.80

v1.2.80 moves the Studio, Display, and Control Center scripts out of HTML into `studio.js`, `display.js`, and `admin.js`, drops `'unsafe-inline'` from `script-src` in the Content-Security-Policy, and adds GitHub Actions CI (`.github/workflows/test.yml`) for JS/JSON syntax and unit tests. Installations already running v1.2.77–v1.2.79 can publish this website update with their existing rules and functions.

v1.2.79 extracted shared UI theme CSS (`shared.css`) and shared Firebase/session/recovery helpers (`shared.js`). New scheduled replacements in Studio remain paused (since v1.2.78); previously queued replacements remain scheduled and can be canceled in Display or Control Center, while room upload schedules and immediate Studio publishing remain available.

Deploy Firestore and Storage rules together from the repository root. Run `npx --yes firebase-tools@14.27.0 deploy --only firestore:rules,storage --project opdslide` in Cloud Shell. After the rules deploy succeeds, merge the website release and refresh Studio, Display, Control Center, and all kiosks. Verify v1.2.77 before queueing replacements. This upgrade uses the existing functions and scheduler.

Before rollout, check a representative room with older slides. The rules validate slide documents on writes, so legacy entries outside the schema may require normalization before they can be edited. Smoke-test a Studio send, a scheduled replacement, a room upload and a paired TV after publishing.

Studio creates one Firestore publication record per successful send, alongside the slide write. Failed sends attempt to remove their own unpublished image. Normal room and Master Admin delete permissions still apply to published media.

### Scheduled replacements from previous releases

1. In Studio, **Send to Slideshow** still publishes immediately. If the slide has an upcoming replacement, cancel it in Display or Control Center before sending another version.
2. Check the upcoming time and image in Display or Control Center. Only one replacement can be queued for a slide. Confirm cancellation before sending a different version. The canceled image is retained in Version History. In rooms requiring review, approve the replacement separately. Late approval switches the image once the approval syncs.
3. The slot retains its order, duration, description and playback schedule. Extend an earlier expiration first. The old image moves to Version History when the replacement takes effect. Up to five versions are recoverable for two calendar months. The website trims older entries when it saves history.
4. The kiosk clock selects the image. Keep device time synchronized. Offline switching requires the approved schedule and image to have been cached before disconnection. Offline TVs may miss later cancellations until they reconnect. The switch is computed on the device, with the previous version and queued data stored together until the next content edit. Uploads use Storage and Firestore as usual.

## Full deployment for older installations

1. In a Cloud Shell signed in to the Firebase project owner account, use Node.js 22. From the repository root  run `bash deploy-waltoncast.sh --check` to install dependencies and run offline checks. For Firebase CLI authorization if needed use `npx --yes firebase-tools@14.27.0 login --no-localhost`.
2. Run `bash deploy-waltoncast.sh` for the Firebase project `opdslide`. This updates Firestore and Storage rules, callable functions and a Firestore activity trigger. It leaves Hosting, CORS and the existing 12-hour display cleanup job alone. Use this script for this release in place of the older auth-only script. The first Eventarc deployment can require service activation and time for IAM permissions to propagate.
   The script deploys the activity trigger separately after the account functions and rules. If only that step reports an Eventarc service agent error, wait a few minutes and retry from the same folder with `npx --yes firebase-tools@14.27.0 deploy --project opdslide --only functions:slideActivity`. If permission errors persist, check the Eventarc Service Agent role in Google Cloud IAM.
3. Merge the web update on GitHub or publish the supplied website files alongside your existing images and assets. Keep the existing domain and path. Reload Studio, Control Center and each kiosk. Verify v1.2.77 in Live Displays. Offline kiosks may continue their last synchronized playlist until reconnected.
4. Keep Firebase anonymous sign-in enabled. Leave email providers disabled. This release retires manager email links, temporary email assignments and email recovery. The app does not send mail. The deployment does not change Firebase provider settings.
5. Test in a pilot room. A web rollback should first disable review and resolve pending slides on the current version. Do not roll back to functions without authenticator support while 2FA is enabled.

## Display → Room Accounts

Both named Room Admins and anyone signed in with the enabled shared room password can create individual logins, set Viewer, Editor or Custom permissions, limit access, sign users out and remove access in that room. Shared logins cannot grant slide approval or manage reviewers. Share that password only with trusted managers. Turning shared login off or changing its password leaves previously created individual accounts in place. Review those accounts separately.

Temporary passwords must be changed on first sign-in. Only single-room accounts can be reset or permanently deleted here. Removing a multi-room user drops only this assignment. Changes revoke sessions only in the affected room. Room Admin accounts and globally blocked accounts are managed in Control Center. Master Admin can inspect and clear room overrides there. The directory shows global defaults, and any room-specific changes appear in Manage permissions.

## Individual Accounts

1. In Control Center open **Individual Accounts → Create account**. Use a unique username of 3–40 letters, digits, dots, underscores or hyphens, beginning with a letter or digit. Usernames are case insensitive. Master Admin can change a username under **Accounts → Manage permissions**. Saving signs the user out of all rooms. They can sign in with the new username and their existing password. Choose 1–100 rooms. These defaults apply unless a room has its own settings. Only Master Admin can assign Room Admin roles or manage all rooms.
2. Enter an initial password of six or more characters. Use a long, unique password and deliver it privately. First-login change is selected by default. An optional cutoff uses the time zone of the browser saving the account.
3. In Studio or Display choose **Sign in with a username**, enter your username and password, then choose a room if prompted. Use **Change password** to rotate the password. A temporary password cannot open a room until changed. Remember Me lasts up to 30 days or the account cutoff. Use the room selector to switch between assigned rooms.
4. Open **Individual Accounts** to see all rooms together. Search by username or room and filter by status or role. Choose **Manage permissions** to change roles, assign rooms, disable access, reset a password, sign out all devices or delete an account. Checking individual permissions switches the role to Custom. Use Refresh to see changes made by other admins. Saving an existing account ends its current sessions. Password reset requires a new password on next login by default. No email recovery is used. Deleting an account leaves slides and event records intact.
5. **Shared room passwords remain enabled by default.** Anyone with that password can still use the shared room permissions. Test an individual admin first. Then use **Shared room login** to disable shared access in each room where personal permissions must be mandatory. This signs out that room's shared sessions. Named accounts and trusted TVs stay connected. The separate room password reset still invalidates all room sessions and pairings.

| Role | Permissions |
| --- | --- |
| Viewer | Read the room gallery, history and display status |
| Editor | Viewer plus Studio publishing, uploads, edits, restores of prior versions and reordering |
| Room Admin | Editor plus recycle, delete, approve, kiosk controls, announcements, display management and room account management |
| Custom | Viewer plus selected permissions. To restore from the bin enable both edit and delete. |

Individual account logins use Firebase anonymous authentication for the device and server-side password verification for the username. Firebase rules and Cloud Functions enforce access. Room renames preserve assignments. Reusing a deleted room code does not restore old access. Session expiry and revocation stop online access. Previously downloaded content cannot be remotely erased. Event attribution may fall back to a device ID if the session is no longer available when the trigger runs.

## Access and activity

Open **Control Center → Access & Activity** to view sign-ins and sign out devices. Existing room and Master Admin passwords continue working. A room password reset ends room sessions and invalidates TV pairing.

The panel lists active master sessions and selected-room sessions. Refresh manually for new events. A signed-in Master Admin can revoke one session. The most recent 100 events include sign-ins, failed credential checks, grants, security changes and slide writes. Shared logins show device identifiers. Attribution can fall back to a device or server identity. Firestore triggers are asynchronous.

Authenticator setup uses a private time-based setup key and six-digit codes. Save a secure backup of your authenticator before enabling it. Enter the current master password, generate a setup key, add it to an authenticator app and verify the code. Security changes sign out master sessions. Wait for a new code after setup. Losing both the key and authenticator requires project-owner assistance.

### Recover a forgotten Master Admin password

Use Google Cloud Shell with Node.js 22 and a Google user directly assigned **Owner** on Firebase project `opdslide`. Open a checkout of this repository and run:

```sh
gcloud auth application-default login --scopes=https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/userinfo.email
npm ci --prefix functions
node scripts/recover-master-admin.cjs
```

The command verifies your Google Cloud identity and project role before asking you to confirm the project and enter the new password twice. The password prompts are hidden. The command changes the Master Admin password and signs out its Control Center sessions in one transaction. Your existing authenticator remains required if enabled. Any existing sign-in cooldown still applies. No Firebase deployment is needed.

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
