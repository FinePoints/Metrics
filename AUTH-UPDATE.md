# WaltonCast 1.2.62

## Deployment

1. Use a terminal with Node.js 22, npm and Firebase CLI access to opdslide. Run `npx --yes firebase-tools@latest login --no-localhost` if needed.
2. From the repository root or the extracted backend folder run `bash deploy-auth.sh`. Wait for all listed callables to deploy. Avoid password changes during rollout. The old reset screen will fail closed until the web update is published.
3. Merge the website update on GitHub or publish the website folder to the existing site. Reload Control Center. Keep backend files out of the web upload. Existing rules, bucket CORS and scheduled jobs stay unchanged.
4. Test with a temporary room. Pair a TV and sign in to Studio, reset that room, and verify both sessions end. Sign in again and issue a fresh pairing code. Other rooms should keep playing.

## Access changes

- Use six or more characters for new passwords, up to 256 UTF-16 code units after trimming. Prefer a unique passphrase. Existing passwords continue to work. The original PBKDF2 work factor remains readable. Newly saved passwords use 220,000 PBKDF2-SHA512 rounds and random salts.
- A room reset requires an active Master Admin session and its current password. It removes all room admin sessions, TV grants and outstanding pairing codes in the selected room. A room rename also requires sign-in and pairing again. Neither action grants a separate room session to Master Admin. Password changes do not remove slides.
- Changing the Master Password ends all Control Center sessions. Independent room sessions and paired TVs are unaffected. Master sessions last 12 hours. Room sessions last 30 days. Online clients lock on revocation. Offline screens can retain already loaded content until reconnect or local expiry.
- Eight failures within ten minutes per Firebase UID trigger a ten-minute cooldown. Room attempts share one UID counter across rooms. Master attempts have a separate UID counter. A second limit of 32 failures per room or Master Admin in ten minutes applies across identities. This can temporarily block legitimate logins too. The checks use Firestore reads and writes. No new scheduled job is needed.
- Existing master credentials need no setup. On a fresh project only, an authorized operator must grant the Firebase Auth custom claim bootstrapMaster=true to the designated identity using the Admin SDK, refresh its ID token, complete setup in Control Center and remove the claim. Setup never replaces an existing master document.
- The legacy changeRoomPassword callable is intentionally disabled. Room passwords are managed in Control Center.
- Offline checks run with `node --test tests/auth.test.cjs` from the repository root. The test double does not emulate deployed Firestore limits or security rules.
