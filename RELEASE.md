# Slide Metrics incremental update

Generator 1.3.7 · Display 1.2.20 · Admin 1.1.7 · Service worker 1.2.13

## Shared backgrounds

Open Master Admin and expand Background library · All rooms. Create a theme, select a slide type and choose an upload, legacy copy or gradient. The generator lists only completed backgrounds matching the current slide type. Images are shared across rooms. The library stores artwork only, without changing text positions or slide dimensions.

Use 16:9 JPEG, PNG or WebP images smaller than 15 MB. Create gradient produces a 3840 × 2160 PNG. Copy legacy background reads the original from the hosted site and uploads a separate copy without resizing it. Keep the original files, including all seasonal directories. No automatic migration runs. Compare each copy in the generator before use.

The generator still opens with legacy backgrounds. All five slide types now have Theme and Background selectors. Shared themes load automatically through Firebase anonymous sign-in. Only themes with published artwork for the selected slide appear. Choose a theme, then pick a matching background. The original Harvest and Christmas sets remain available on Title and Customer Shoutouts. Legacy backgrounds remain usable when the library is unavailable. Library choices apply per slide type for the current page session. Published slides are flattened JPGs and remain independent of library changes.

Deletion requires confirmation for each background and each empty theme. Remove individual images before removing their theme. If a transfer fails, an incomplete entry may remain. After verifying no upload is still running, use Delete background to remove that entry and retry. Moving a slide to the bin also asks for confirmation.

Firestore stores theme metadata in artifacts/opdslide/public/data/backgroundThemes. Storage uses artifacts/opdslide/public/backgrounds. A valid master session is required to edit the shared library. Authenticated users, including anonymous generator sessions, can read it. Do not upload confidential artwork.

## Room controls

Master Admin continues to manage all rooms through admin.html. In display.html, exit kiosk mode and unlock the room with Admin Unlock. Select Room controls in the top bar. The panel shows the current room only. Settings & lock opens password and session options. Updated Firestore rules are required for room administrators to monitor screens and send commands.

Use Slide schedules to manage every slide, including those outside the current playback window. Blank start and end fields mean indefinite playback. A scheduled end stops playback and keeps the file. Expand an expired schedule and select Show again to clear its dates, or choose new dates. Restoring a historical version restores its saved dates. Expiration controls playback only. Use History & recycle bin for previous versions and recycled slides.

Images always fit inside the viewing area with their original proportions. Unused space may appear around the edges. The old Fill screen setting has no effect.

## Rollout

When updating from 1.3.6, replace only index.html and refresh the generator. The remaining steps apply to installations that have not yet deployed the shared library.

1. Back up the existing pages, worker and both Firebase rules files. Compare the included rules with the deployed rules and merge any local customizations. The rules use the supplied opdslide paths and existing millisecond session expiration fields.
2. In the Firebase project directory containing firebase.json, place firestore.rules and storage.rules at the configured paths. Test on a staging project first. The production rules command for the supplied project is `firebase deploy --only firestore:rules,storage --project opdslide`. This replaces the deployed Firestore and Storage rules. The included Storage file is based on the room rules supplied in chat. No Functions changes are required. Verify bucket CORS allows GET from your generator origin for Firebase getBlob downloads. Preserve existing CORS entries.
3. Publish admin.html, display.html, index.html and sw.js together to the existing HTTPS web directory. Leave manifests, images, facts and other supporting files in place. Keep the rules and these notes outside the web directory.
4. Reload every generator, admin page and TV online. Older tabs can display expired or recycled slides and permanently delete replaced images. Avoid running mixed versions. For rollback, restore the previous files and rules together and review hidden slides before reopening older clients.
5. Verify the library in staging by uploading a test image, selecting it in the generator and exporting a JPG. Cancel a deletion and confirm the image remains. Verify room admins cannot edit library records. Open a test room in two browser profiles. Verify that each TV appears in Live displays. Test a targeted pause and resume, a short announcement and End now. Save a schedule, check expiry, move a slide to the bin and restore it. Confirm the dashboard reports Offline copy ready before testing a disconnected reload.

## Operation

- Master Admin and the current room administrator can both control that room. Each Firebase UID reports every 40 seconds, about 2,160 writes daily for an always-open display, plus event updates. Tabs sharing an account appear as one TV. The ID is visible outside kiosk mode. Status reflects browser check-ins, not physical panel power. Old device records remain listed offline after 100 seconds.
- Remote commands expire after 30 seconds. Keep clocks synchronized. Broadcasts override the room for 5–60 minutes. Disconnected screens cannot receive updates or early cancellation. Use a dedicated safety channel for emergencies.
- Schedule entries use the administrator's local time and are stored as absolute times. Start is inclusive and end is exclusive. Both can be blank. The generator preserves existing schedules on a new push. A push to a recycled generator slot brings it back.
- History holds ten previous versions per slide from this release forward, including image, caption and time edits. Reordering alone does not create a version. Restore also restores the saved schedule. Recycling is reversible, deleting a whole room is not. No automatic permanent purge is included. Older Storage objects can outlive revision entries and room deletion. Monitor usage and verify references before any cleanup.
- Existing photo read permissions still apply to recycled, historical and scheduled data. Hiding slides from playback does not restrict data access. Offline copies persist on the device. Use trusted devices and clear site data when retiring a TV. Cache eviction, browser storage limits and incomplete downloads can interrupt offline playback.
- Room rename and deletion use the existing backend. End broadcasts before either operation. Old screen and broadcast records are keyed to the old room code. Review them before reusing a code.
