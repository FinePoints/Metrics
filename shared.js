// Shared Firebase configuration, session-wait controller, and recovery/history tools for WaltonCast.
const WaltonCast = (() => {
  const APP_ID = "opdslide";
  const FIREBASE_CONFIG = {
    apiKey: "AIzaSyBe-EAaMUmlruFWCiHQLQ3vND_NPOVwwdc",
    authDomain: "opdslide.firebaseapp.com",
    projectId: "opdslide",
    storageBucket: "opdslide.firebasestorage.app",
    messagingSenderId: "967593619687",
    appId: "1:967593619687:web:6f336b6f1112d5d0cd7242",
    measurementId: "G-QN0GH19BD1"
  };

  function normalizeRoomCode(raw) {
    return String(raw || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  }

  function initSessionStart() {
    const panel = document.getElementById("sessionWait");
    const message = panel.querySelector("span"), retry = panel.querySelector("button");
    let pending = true, slow;
    function problem() {
      if (!pending) return;
      panel.hidden = false;
      message.textContent = navigator.onLine
        ? "Session check delayed. Check your connection."
        : "You\u2019re offline. We\u2019ll retry when you reconnect.";
      retry.hidden = !navigator.onLine;
    }
    const delay = setTimeout(() => { if (pending) panel.hidden = false; }, 300);
    slow = setTimeout(problem, 15000);
    retry.onclick = () => location.reload();
    window.addEventListener("offline", problem);
    window.addEventListener("online", () => { setTimeout(() => { if (pending && navigator.onLine) location.reload(); }, 500); });
    if (!navigator.onLine) problem();
    return {
      problem,
      finish(allowOffline = false) {
        if (!pending || (!navigator.onLine && !allowOffline)) return;
        pending = false;
        clearTimeout(delay);
        clearTimeout(slow);
        panel.hidden = true;
        document.documentElement.classList.remove("session-pending");
      }
    };
  }

  function createRecoveryTools({
    getRoom, getUid, getDb, getStorage, roomPath,
    fs, st, showToast, canRestore = () => true, canPurge = () => true, getPending = null
  }) {
    const $ = id => document.getElementById(id);
    const revisionsOf = item => Array.isArray(item.history) ? item.history : [];
    const slideLabel = item => item.caption || item.fileName || "Untitled slide";

    async function cleanSlideFiles(room, removed) {
      // A renamed room may reference its former path. Never follow it across rooms.
      const prefix = "artifacts/" + APP_ID + "/public/rooms/" + room + "/";
      const paths = new Set();
      let retained = false;
      for (const item of [removed, removed.replacement, ...revisionsOf(removed)].filter(Boolean)) {
        const path = item.storagePath;
        if (typeof path !== "string" || !path.startsWith(prefix) ||
            !/^[^/\\]+$/.test(path.slice(prefix.length)) || /(^|\/)\.{1,2}$/.test(path)) {
          retained = true;
          continue;
        }
        paths.add(path);
      }
      if (!paths.size) return retained;
      const remaining = await fs.getDocsFromServer(fs.collection(getDb(), ...roomPath(room), "photos"));
      remaining.forEach(snap => {
        const slide = snap.data();
        for (const item of [slide, slide.replacement, ...revisionsOf(slide)].filter(Boolean)) {
          paths.delete(item.storagePath);
          let url = item.url || "";
          try { url = decodeURIComponent(url); } catch {}
          for (const path of paths) if (url.includes(path)) paths.delete(path);
        }
      });
      const results = await Promise.allSettled([...paths].map(path => st.deleteObject(st.storageRef(getStorage(), path))));
      return retained || results.some(r => r.status === "rejected" && r.reason?.code !== "storage/object-not-found");
    }

    async function recoveryAction(room, slide, index, purge, button) {
      if (room !== getRoom() || button.disabled) return;
      const name = slideLabel(slide);
      const message = purge
        ? "Permanently delete \u201c" + name + "\u201d from room " + room + "? This removes the slide, all its saved versions and unused room image files. This cannot be undone."
        : "Restore \u201c" + name + "\u201d and its saved schedule in room " + room + "?";
      if (!confirm(message)) return;
      button.disabled = true;
      const ref = fs.doc(getDb(), ...roomPath(room), "photos", slide.id);
      try {
        const removed = await fs.runTransaction(getDb(), async tx => {
          const snap = await tx.get(ref);
          const data = Cast.effective(snap.data());
          if (!snap.exists() || room !== getRoom() || (data.trashed || 0) !== (slide.trashed || 0) ||
              data.url !== slide.url || data.timestamp !== slide.timestamp || (purge && !data.trashed)) {
            throw Error("Slide changed. Review the latest list and try again.");
          }
          if (purge) {
            tx.delete(ref);
            return snap.data();
          }
          const patch = { trashed: 0, uid: getUid(), timestamp: Date.now(), updatedAt: fs.serverTimestamp() };
          if (getPending) patch.pending = getPending(data);
          if (index !== null) {
            if (data.replacement) throw Error("Cancel the queued replacement before restoring a version.");
            patch.replacement = null; patch.replacedAt = 0;
            const history = revisionsOf(data);
            const selected = history[index];
            const expected = revisionsOf(slide)[index];
            if (!selected || selected.saved !== expected.saved || selected.url !== expected.url)
              throw Error("Version history changed. Select the version again.");
            const { history: ignored, updatedAt, ...current } = data;
            const { history: nested, id, saved, order, ...fields } = selected;
            patch.history = [{ ...current, trashed: 0, saved: Date.now() }, ...history].slice(0, 10);
            tx.update(ref, { days: [], from: "", to: "", seconds: 0, countdown: 0, starts: 0, ends: 0, description: "", caption: "", ...fields, ...patch });
          } else tx.update(ref, patch);
        });
        if (!purge) return showToast("Slide restored with its saved schedule.", "ok");
        const incomplete = await cleanSlideFiles(room, removed).catch(() => true);
        showToast(incomplete ? "Slide deleted. Some image files could not be removed." : "Slide permanently deleted.", incomplete ? "warn" : "ok");
      } catch (e) { showToast(e.message || "Could not update slide.", "err"); }
      finally { button.disabled = false; }
    }

    function drawHistory(items) {
      const room = getRoom();
      const history = $("versionList"), bin = $("recovery");
      const expanded = new Set([...history.querySelectorAll("details[open]")].map(el => el.dataset.slide));
      history.replaceChildren();
      bin.replaceChildren();
      let saved = 0, deleted = 0;
      function describeChanges(oldVer, newVer) {
        if (!oldVer || !newVer) return [];
        const tags = [];
        if ((oldVer.url || "") !== (newVer.url || "")) tags.push("Image replaced");
        if ((oldVer.caption || "") !== (newVer.caption || "")) tags.push("Title changed");
        if ((oldVer.description || "") !== (newVer.description || "")) tags.push("Description edited");
        const oldDays = JSON.stringify((oldVer.days || []).slice().sort());
        const newDays = JSON.stringify((newVer.days || []).slice().sort());
        if ((oldVer.starts || 0) !== (newVer.starts || 0) || (oldVer.ends || 0) !== (newVer.ends || 0) ||
            (oldVer.from || "") !== (newVer.from || "") || (oldVer.to || "") !== (newVer.to || "") || oldDays !== newDays) {
          tags.push("Schedule updated");
        }
        if ((oldVer.seconds || 0) !== (newVer.seconds || 0)) {
          const fmt = s => s ? s + "s" : "Default";
          tags.push("Duration: " + fmt(oldVer.seconds) + " \u2192 " + fmt(newVer.seconds));
        }
        if ((oldVer.countdown || 0) !== (newVer.countdown || 0)) tags.push("Countdown updated");
        return tags.length ? tags : ["Saved snapshot"];
      }
      function row(parent, slide, item, index, newer) {
        const inBin = index === null;
        const line = document.createElement("div");
        line.className = "recover-row";
        const image = document.createElement("img");
        image.alt = "";
        image.loading = "lazy";
        image.src = item.url;
        const info = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = slideLabel(item);
        const time = document.createElement("small");
        time.textContent = (inBin ? "Deleted " : "Saved ") + new Date((inBin ? item.trashed : item.saved) || item.timestamp).toLocaleString();
        info.append(title, time);
        if (!inBin && newer) {
          const changes = document.createElement("div");
          changes.className = "rev-changes";
          for (const text of describeChanges(item, newer)) {
            const tag = document.createElement("span");
            tag.className = "rev-tag";
            tag.textContent = text;
            changes.append(tag);
          }
          info.append(changes);
        }
        if (item.description) {
          const desc = document.createElement("small");
          desc.textContent = item.description;
          info.append(desc);
        }
        const actions = document.createElement("div");
        actions.className = "recover-actions";
        function action(purge) {
          const button = document.createElement("button");
          button.type = "button";
          button.textContent = purge ? "Permanently Delete" : "Restore";
          if (purge) button.className = "btn-danger";
          button.onclick = () => recoveryAction(room, slide, index, purge, button);
          actions.append(button);
        }
        if (canRestore(inBin)) action(false);
        if (inBin && canPurge()) action(true);
        line.append(image, info, actions);
        parent.append(line);
      }
      for (const slide of items) {
        if (slide.trashed) { deleted++; row(bin, slide, slide, null); }
        const versions = revisionsOf(slide);
        if (!versions.length) continue;
        saved += versions.length;
        const group = document.createElement("details"), label = document.createElement("summary");
        group.dataset.slide = slide.id;
        group.open = expanded.has(slide.id);
        label.textContent = slideLabel(slide) + " (" + versions.length + ")" + (slide.trashed ? " \u00b7 In Recycle Bin" : "");
        group.append(label);
        versions.forEach((version, index) => row(group, slide, version, index, index === 0 ? slide : versions[index - 1]));
        history.append(group);
      }
      $("versionCount").textContent = saved;
      $("recoveryCount").textContent = deleted;
      if (!saved) history.textContent = "No previous versions yet.";
      if (!deleted) bin.textContent = "Recycle Bin is empty.";
    }

    return { revisionsOf, slideLabel, cleanSlideFiles, recoveryAction, drawHistory };
  }

  return { APP_ID, FIREBASE_CONFIG, normalizeRoomCode, initSessionStart, createRecoveryTools };
})();

// Page bootstrap (runs once DOM is parsed via <script defer src="shared.js">).
(() => {
  if (document.getElementById("sessionWait") && !window.sessionStart) {
    window.sessionStart = WaltonCast.initSessionStart();
  }
  if (document.body.classList.contains("room-locked") &&
      new URLSearchParams(location.search).get("trusted") === "1") {
    document.body.classList.add("trusted");
  }
  document.querySelectorAll('.cast-nav a[aria-current="page"]').forEach(link => {
    link.addEventListener("click", e => e.preventDefault());
  });
  if (document.getElementById("stage") && document.getElementById("connPill")) {
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("sw.js", { updateViaCache: "none" }).catch(console.warn);
    }
    window.__opdDisplayBooted = false;
    window.addEventListener("error", e => {
      if (!window.__opdDisplayBooted) {
        const t = document.getElementById("connText");
        const p = document.getElementById("connPill");
        if (t) t.textContent = "Script Error: " + (e.message || "Reload required");
        if (p) p.className = "pill err";
      }
    });
    setTimeout(() => {
      if (!window.__opdDisplayBooted) {
        const t = document.getElementById("connText");
        const p = document.getElementById("connPill");
        if (t) t.textContent = "Module Blocked / Cached \u2014 Hard Refresh";
        if (p) p.className = "pill err";
      }
    }, 8000);
  }
})();
