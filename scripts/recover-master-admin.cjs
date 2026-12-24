const { createInterface } = require("node:readline/promises");
const { Writable } = require("node:stream");
const { credentials } = require("../functions/password-credentials.cjs");

const PROJECT = "opdslide";
const ROOT = "artifacts/" + PROJECT + "/public/data";
const MASTER = ROOT + "/system/masterAdmin";

async function googleJson(url, accessToken, options = {}, fetcher = fetch) {
  const response = await fetcher(url, {
    ...options,
    headers: { Authorization: "Bearer " + accessToken, ...options.headers },
    redirect: "error",
    signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) throw new Error("Google Cloud verification failed (HTTP " + response.status + "). Check the Cloud Shell account and ADC scopes.");
  return response.json();
}

async function verifyOwner(credential, fetcher = fetch) {
  const { access_token: token } = await credential.getAccessToken();
  const identity = await googleJson("https://www.googleapis.com/oauth2/v2/userinfo", token, {}, fetcher);
  if (!identity.id || !identity.email || identity.verified_email !== true) {
    throw new Error("Sign in with a verified Google user account.");
  }
  const policy = await googleJson("https://cloudresourcemanager.googleapis.com/v1/projects/" + PROJECT + ":getIamPolicy", token, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ options: { requestedPolicyVersion: 3 } })
  }, fetcher);
  const member = "user:" + identity.email.toLowerCase();
  if (!policy.bindings?.some(binding => binding.role === "roles/owner" && !binding.condition &&
      binding.members?.some(entry => entry.toLowerCase() === member))) {
    throw new Error("Sign in with a Google user directly assigned the Owner role on " + PROJECT + ".");
  }
  return identity;
}

async function rotateMasterPassword(db, newPassword, owner, timestamp) {
  if (newPassword.length > 256 || Array.from(newPassword).length < 6 || newPassword !== newPassword.trim()) {
    throw new Error("Use 6 to 256 characters without leading or trailing whitespace.");
  }
  const next = await credentials(newPassword);
  const master = db.doc(MASTER);
  await db.runTransaction(async tx => {
    const account = await tx.get(master);
    if (!account.data()?.passwordHash) throw new Error("Master Admin has not been initialized.");
    const sessions = await tx.get(db.collection(MASTER + "/sessions"));
    tx.update(master, { ...next, updatedAt: timestamp() });
    for (const session of sessions.docs) tx.delete(session.ref);
    tx.set(db.collection(ROOT + "/events").doc(), {
      action: "Master password recovered by project owner",
      uid: owner.id,
      room: "",
      detail: "Google Cloud IAM",
      at: timestamp()
    });
  });
}

async function promptForReset(owner) {
  let muted = false;
  const terminal = new Writable({
    write(chunk, encoding, callback) {
      if (muted) callback();
      else process.stderr.write(chunk, encoding, callback);
    }
  });
  terminal.isTTY = true;
  const input = createInterface({ input: process.stdin, output: terminal, terminal: true, historySize: 0 });
  const cancel = new AbortController();
  input.on("SIGINT", () => cancel.abort());
  const ask = async (prompt, hide = false) => {
    if (hide) process.stderr.write(prompt);
    muted = hide;
    try {
      return await input.question(hide ? "" : prompt, { signal: cancel.signal });
    } finally {
      muted = false;
      if (hide) process.stderr.write("\n");
    }
  };
  try {
    const confirmation = await ask("Signed in as " + owner.email + ". Type " + PROJECT + " to reset Master Admin and sign out its sessions: ");
    if (confirmation !== PROJECT) return null;
    const password = await ask("New Master Admin password: ", true);
    const repeat = await ask("Repeat new password: ", true);
    if (password !== repeat) throw new Error("Passwords do not match.");
    return password;
  } finally {
    input.close();
  }
}

async function main() {
  if (!process.stdin.isTTY || !process.stderr.isTTY || process.argv.length !== 2) {
    throw new Error("Run this command in an interactive Google Cloud Shell without arguments.");
  }
  if (process.env.FIRESTORE_EMULATOR_HOST) throw new Error("Unset FIRESTORE_EMULATOR_HOST before running production recovery.");
  const requireFunctions = require("node:module").createRequire(require.resolve("../functions/package.json"));
  const { applicationDefault, deleteApp, initializeApp } = requireFunctions("firebase-admin/app");
  const { FieldValue, getFirestore } = requireFunctions("firebase-admin/firestore");
  const credential = applicationDefault();
  const owner = await verifyOwner(credential);
  const password = await promptForReset(owner);
  if (password === null) {
    console.log("Recovery cancelled.");
    return;
  }
  const app = initializeApp({ projectId: PROJECT, credential });
  try {
    await rotateMasterPassword(getFirestore(app), password, owner, FieldValue.serverTimestamp);
    console.log("Master Admin password changed. Sign in to Control Center with the new password.");
  } finally {
    await deleteApp(app);
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.name === "AbortError" ? "Recovery cancelled." : error.message);
    process.exitCode = 1;
  });
}

module.exports = { verifyOwner, rotateMasterPassword };
