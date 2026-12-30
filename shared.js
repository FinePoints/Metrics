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

  let slidePreview;
  function closeSlidePreview() {
    if (slidePreview?.open) slidePreview.close();
  }

  function openSlidePreview(src, label) {
    if (!slidePreview) {
      const dialog = document.createElement("dialog");
      dialog.className = "slide-preview";
      dialog.setAttribute("aria-labelledby", "slidePreviewTitle");
      dialog.innerHTML = '<header><h2 id="slidePreviewTitle"></h2><button type="button" autofocus>Close</button></header><img alt=""><p role="status" hidden>Could not load this slide.</p>';
      const image = dialog.querySelector("img"), error = dialog.querySelector("p");
      dialog.querySelector("button").onclick = closeSlidePreview;
      dialog.addEventListener("click", event => {
        if (event.target === dialog) closeSlidePreview();
      });
      dialog.addEventListener("keydown", event => {
        if (event.key === "Escape") event.stopPropagation();
      });
      dialog.addEventListener("close", () => {
        if (!dialog.open) image.removeAttribute("src");
      });
      image.addEventListener("error", () => {
        image.hidden = true;
        error.hidden = false;
      });
      document.body.append(dialog);
      slidePreview = dialog;
    }
    const image = slidePreview.querySelector("img");
    slidePreview.querySelector("h2").textContent = label;
    slidePreview.querySelector("p").hidden = true;
    image.hidden = false;
    image.alt = label;
    image.src = src;
    if (!slidePreview.open) slidePreview.showModal();
  }

  function slidePreviewButton(thumbnail, label) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "slide-preview-trigger";
    button.title = "Enlarge slide";
    button.setAttribute("aria-label", "Preview " + label);
    button.setAttribute("aria-haspopup", "dialog");
    thumbnail.alt = "";
    thumbnail.draggable = false;
    button.append(thumbnail);
    button.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      openSlidePreview(thumbnail.currentSrc || thumbnail.src, label);
    });
    return button;
  }

  function createRecoveryTools({
    getRoom, getUid, getDb, getStorage, roomPath,
    fs, st, showToast, canRestore = () => true, canPurge = () => true, getPending = null,
    expiredControls, changeArchive, canArchive = () => true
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
      const remaining = await Promise.all(["photos", "archivedSlides"].map(kind =>
        fs.getDocsFromServer(fs.collection(getDb(), ...roomPath(room), kind))));
      for (const collection of remaining) collection.forEach(snap => {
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

    async function recoveryAction(room, slide, version, purge, button) {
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
          const now = Date.now();
          const data = Cast.effective(snap.data(), now);
          if (!snap.exists() || room !== getRoom() || (data.trashed || 0) !== (slide.trashed || 0) ||
              data.url !== slide.url || data.timestamp !== slide.timestamp || (purge && !data.trashed)) {
            throw Error("Slide changed. Review the latest list and try again.");
          }
          if (purge) {
            tx.delete(ref);
            return snap.data();
          }
          const patch = { trashed: 0, uid: getUid(), timestamp: now, updatedAt: fs.serverTimestamp() };
          if (getPending) patch.pending = getPending(data);
          if (version) {
            if (data.replacement) throw Error("Cancel the queued replacement before restoring a version.");
            patch.replacement = null; patch.replacedAt = 0;
            const selected = Cast.retainedHistory(data.history, now).find(item =>
              Cast.versionSaved(item) === Cast.versionSaved(version) && item.url === version.url);
            if (!selected) throw Error("This version is no longer available. Review the latest history.");
            const { history: nested, id, saved, order, ...fields } = selected;
            patch.history = Cast.archive({ ...data, trashed: 0 }, now);
            tx.update(ref, { days: [], from: "", to: "", seconds: 0, countdown: 0, starts: 0, ends: 0, description: "", caption: "", ...fields, ...patch });
          } else tx.update(ref, patch);
        });
        if (!purge) return showToast("Slide restored with its saved schedule.", "ok");
        const incomplete = await cleanSlideFiles(room, removed).catch(() => true);
        showToast(incomplete ? "Slide deleted. Some image files could not be removed." : "Slide permanently deleted.", incomplete ? "warn" : "ok");
      } catch (e) { showToast(e.message || "Could not update slide.", "err"); }
      finally { button.disabled = false; }
    }

    function archiveButton(slide, restoring = false) {
      const room = getRoom(), button = document.createElement("button");
      button.type = "button";
      button.textContent = restoring ? "Restore to gallery" : "Archive";
      button.onclick = async () => {
        if (room !== getRoom() || button.disabled || !canArchive()) return;
        const name = slideLabel(slide);
        const message = restoring
          ? "Restore “" + name + "” to the gallery? It will have no start or end date."
          : "Archive “" + name + "”? It will stop appearing in the slideshow and its image will be kept.";
        if (!confirm(message)) return;
        button.disabled = true;
        try {
          await changeArchive(room, slide, restoring);
          showToast(restoring ? "Restored to the gallery." : "Slide archived.", "ok");
        } catch (error) {
          showToast(error.message || "Could not update the archive.", "err");
        } finally { button.disabled = false; }
      };
      return button;
    }

    function drawHistory(items, archived = []) {
      const room = getRoom();
      const history = $("versionList"), expired = $("expiredSlides"), archive = $("archivedSlides"), bin = $("recovery");
      const expanded = new Set([...history.querySelectorAll("details[open]")].map(el => el.dataset.slide));
      const expandedExpired = new Map([...expired.querySelectorAll(".recover-row[data-slide]")].map(row =>
        [row.dataset.slide,[...row.querySelectorAll("details")].map(detail=>detail.open)]));
      history.replaceChildren();
      expired.replaceChildren();
      archive.replaceChildren();
      bin.replaceChildren();
      const now = Date.now();
      let saved = 0, expiredCount = 0, deleted = 0;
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
      function row(parent, slide, item, kind, newer) {
        const inBin = kind === "bin", isExpired = kind === "expired", isArchived = kind === "archive";
        const line = document.createElement("div");
        line.className = "recover-row";
        line.dataset.slide = slide.id;
        const image = document.createElement("img");
        image.alt = "";
        image.loading = "lazy";
        image.src = item.url;
        const info = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = slideLabel(item);
        const time = document.createElement("small");
        const label = inBin ? "Deleted " : isExpired ? "Expired " : isArchived ? "Archived " : "Saved ";
        const stamp = inBin ? item.trashed : isExpired ? item.ends : isArchived ? item.archivedAt : Cast.versionSaved(item);
        time.textContent = label + new Date(stamp).toLocaleString();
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
          button.onclick = () => recoveryAction(room, slide, inBin ? null : item, purge, button);
          actions.append(button);
        }
        if (isExpired) {
          expiredControls(slide, info, actions);
          if (canArchive()) actions.append(archiveButton(slide));
          info.querySelectorAll("details").forEach((detail,index)=>{
            detail.open = expandedExpired.get(slide.id)?.[index] || false;
          });
        } else if (isArchived) {
          if (canArchive()) actions.append(archiveButton(slide, true));
        } else if (canRestore(inBin)) action(false);
        if (inBin && canPurge()) action(true);
        if (inBin && canArchive()) actions.append(archiveButton(slide));
        line.append(slidePreviewButton(image, slideLabel(item)), info, actions);
        parent.append(line);
      }
      for (const slide of items) {
        if (slide.trashed) { deleted++; row(bin, slide, slide, "bin"); }
        else if (Cast.status(slide, now) === "Expired") { expiredCount++; row(expired, slide, slide, "expired"); }
        const versions = Cast.retainedHistory(slide.history, now);
        if (!versions.length) continue;
        saved += versions.length;
        const group = document.createElement("details"), label = document.createElement("summary");
        group.dataset.slide = slide.id;
        group.open = expanded.has(slide.id);
        label.textContent = slideLabel(slide) + " (" + versions.length + ")" + (slide.trashed ? " \u00b7 In Recycle Bin" : "");
        group.append(label);
        versions.forEach((version, index) => row(group, slide, version, "version", index === 0 ? slide : versions[index - 1]));
        history.append(group);
      }
      $("versionCount").textContent = saved;
      $("expiredCount").textContent = expiredCount;
      for (const slide of [...archived].sort((a,b)=>b.archivedAt-a.archivedAt)) row(archive,slide,slide,"archive");
      $("archiveCount").textContent = archived.length;
      $("recoveryCount").textContent = deleted;
      if (!saved) history.textContent = "No previous versions yet.";
      if (!expiredCount) expired.textContent = "No expired slides.";
      if (!archived.length) archive.textContent = "No archived slides.";
      if (!deleted) bin.textContent = "Recycle Bin is empty.";
    }

    return { revisionsOf, slideLabel, cleanSlideFiles, recoveryAction, archiveButton, drawHistory };
  }

  /* ---------------- Zero-Dependency Pure-JS SVG QR Code (Byte Mode, ECC M) ---------------- */
  const qrSvg = (() => {
    const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
    let x = 1;
    for (let i = 0; i < 255; i++) { EXP[i] = x; LOG[x] = i; x <<= 1; if (x & 0x100) x ^= 0x11d; }
    for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
    const mul = (a, b) => (a && b) ? EXP[LOG[a] + LOG[b]] : 0;
    const VER = [
      null,
      [26, 10, 1, []], [44, 16, 1, [6, 18]], [70, 26, 1, [6, 22]], [100, 18, 2, [6, 26]],
      [134, 24, 2, [6, 30]], [172, 16, 4, [6, 34]], [196, 18, 4, [6, 22, 38]],
      [242, 22, 4, [6, 24, 42]], [292, 22, 5, [6, 26, 46]], [346, 26, 5, [6, 28, 50]]
    ];
    function rsGenPoly(deg) {
      let poly = [1];
      for (let i = 0; i < deg; i++) {
        const next = new Array(poly.length + 1).fill(0);
        for (let j = 0; j < poly.length; j++) { next[j] ^= poly[j]; next[j + 1] ^= mul(poly[j], EXP[i]); }
        poly = next;
      }
      return poly;
    }
    function rsEncode(data, ecLen) {
      const gen = rsGenPoly(ecLen), rem = new Uint8Array(ecLen);
      for (let i = 0; i < data.length; i++) {
        const factor = data[i] ^ rem[0];
        rem.copyWithin(0, 1); rem[ecLen - 1] = 0;
        for (let j = 0; j < ecLen; j++) rem[j] ^= mul(gen[j + 1], factor);
      }
      return rem;
    }
    return function encode(text) {
      const bytes = new TextEncoder().encode(text);
      let ver = 0;
      for (let v = 1; v < VER.length; v++) {
        const [total, ec, blocks] = VER[v];
        const dataCap = total - ec * blocks;
        const headerBits = 4 + (v >= 10 ? 16 : 8);
        if (Math.ceil((headerBits + bytes.length * 8) / 8) <= dataCap) { ver = v; break; }
      }
      if (!ver) throw new Error("QR text too long");
      const [totalCW, ecPerBlock, numBlocks, aligns] = VER[ver];
      const totalDataCW = totalCW - ecPerBlock * numBlocks;
      const bits = [];
      const pushBits = (val, len) => { for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
      pushBits(0b0100, 4); pushBits(bytes.length, ver >= 10 ? 16 : 8);
      for (const b of bytes) pushBits(b, 8);
      const capBits = totalDataCW * 8;
      pushBits(0, Math.min(4, capBits - bits.length));
      while (bits.length % 8 !== 0) bits.push(0);
      const padBytes = [0xec, 0x11];
      for (let p = 0; bits.length < capBits; p++) pushBits(padBytes[p & 1], 8);
      const dataCW = new Uint8Array(totalDataCW);
      for (let i = 0; i < totalDataCW; i++) {
        let b = 0; for (let k = 0; k < 8; k++) b = (b << 1) | bits[i * 8 + k]; dataCW[i] = b;
      }
      const shortBlocks = numBlocks - (totalDataCW % numBlocks), shortLen = Math.floor(totalDataCW / numBlocks);
      const dBlocks = [], eBlocks = []; let offset = 0;
      for (let b = 0; b < numBlocks; b++) {
        const len = shortLen + (b >= shortBlocks ? 1 : 0);
        const slice = dataCW.subarray(offset, offset + len); offset += len;
        dBlocks.push(slice); eBlocks.push(rsEncode(slice, ecPerBlock));
      }
      const finalCW = [], maxDLen = shortLen + (shortBlocks < numBlocks ? 1 : 0);
      for (let i = 0; i < maxDLen; i++) for (let b = 0; b < numBlocks; b++) if (i < dBlocks[b].length) finalCW.push(dBlocks[b][i]);
      for (let i = 0; i < ecPerBlock; i++) for (let b = 0; b < numBlocks; b++) finalCW.push(eBlocks[b][i]);
      const size = ver * 4 + 17;
      const mod = Array.from({ length: size }, () => new Int8Array(size));
      const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
      const setFunc = (r, c, dark) => { if (r >= 0 && r < size && c >= 0 && c < size) { mod[r][c] = dark ? 2 : 1; isFunc[r][c] = 1; } };
      const drawFinder = (r0, c0) => {
        for (let dr = -1; dr <= 7; dr++) for (let dc = -1; dc <= 7; dc++) {
          const inBox = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
          setFunc(r0 + dr, c0 + dc, inBox && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4)));
        }
      };
      drawFinder(0, 0); drawFinder(0, size - 7); drawFinder(size - 7, 0);
      for (let i = 8; i < size - 8; i++) { setFunc(6, i, (i & 1) === 0); setFunc(i, 6, (i & 1) === 0); }
      for (const r of aligns) for (const c of aligns) {
        if (isFunc[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) setFunc(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
      }
      for (let i = 0; i < 9; i++) { if (!isFunc[8][i]) setFunc(8, i, false); if (!isFunc[i][8]) setFunc(i, 8, false); }
      for (let i = 0; i < 8; i++) { setFunc(8, size - 1 - i, false); setFunc(size - 1 - i, 8, false); }
      setFunc(size - 8, 8, true);
      if (ver >= 7) {
        let rem = ver; for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
        const vBits = (ver << 12) | rem;
        for (let i = 0; i < 18; i++) { const dark = ((vBits >>> i) & 1) === 1; const a = size - 11 + (i % 3), b = Math.floor(i / 3); setFunc(a, b, dark); setFunc(b, a, dark); }
      }
      let bitIdx = 0; const totalBits = finalCW.length * 8;
      for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6) right = 5;
        const upward = (((right + 1) & 2) === 0);
        for (let v = 0; v < size; v++) {
          const r = upward ? size - 1 - v : v;
          for (let j = 0; j < 2; j++) {
            const c = right - j; if (isFunc[r][c]) continue;
            let dark = false;
            if (bitIdx < totalBits) { dark = ((finalCW[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) === 1; bitIdx++; }
            if (((r + c) & 1) === 0) dark = !dark;
            mod[r][c] = dark ? 2 : 1;
          }
        }
      }
      const data5 = 0b00000; let rem = data5;
      for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const fmt = ((data5 << 10) | rem) ^ 0x5412;
      for (let i = 0; i <= 5; i++) setFunc(8, i, ((fmt >>> (14 - i)) & 1) === 1);
      setFunc(8, 7, ((fmt >>> 8) & 1) === 1); setFunc(8, 8, ((fmt >>> 7) & 1) === 1); setFunc(7, 8, ((fmt >>> 6) & 1) === 1);
      for (let i = 9; i < 15; i++) setFunc(14 - i, 8, ((fmt >>> (14 - i)) & 1) === 1);
      for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, ((fmt >>> i) & 1) === 1);
      for (let i = 8; i < 15; i++) setFunc(size - 15 + i, 8, ((fmt >>> i) & 1) === 1);
      const quiet = 3, dim = size + quiet * 2; let path = "";
      for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (mod[r][c] === 2) path += `M${c + quiet},${r + quiet}h1v1h-1z`;
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="100%" height="100%" shape-rendering="crispEdges"><rect width="${dim}" height="${dim}" fill="#ffffff"/><path d="${path}" fill="#000000"/></svg>`;
    };
  })();

  function formatPairCode(code) {
    const clean = String(code || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    return clean.length === 6 ? clean.slice(0, 3) + "-" + clean.slice(3) : clean;
  }

  function roleLabel(role) {
    return {viewer:"Viewer",editor:"Editor",admin:"Store Lead",custom:"Custom"}[role] || role;
  }

  let roomRequest = 0;
  async function roomSelector(options) {
    const {room, username, call, busy, commit, studio, notify, switching} = options;
    const select = document.getElementById("accountRooms");
    const request = ++roomRequest;
    select.onchange = null;
    select.hidden = !username;
    if (!username) {
      select.replaceChildren();
      return;
    }

    // Keep the signed-in room visible while Firebase checks the assignments.
    const currentLabel = Array.from(select.options).find(option=>option.value===room)?.text;
    select.replaceChildren(new Option(currentLabel || "Current room", room));
    select.disabled = true;
    let refreshLabel = "Refresh rooms";
    try {
      const {data} = await call({roomCode:room});
      if (request !== roomRequest) return;
      if (!Array.isArray(data.rooms) || !data.rooms.includes(room)) throw Error("Room unavailable");
      select.replaceChildren(...data.rooms.map(code=>{
        const name = data.roomNames?.[code]?.trim();
        // Older rooms without a saved name receive their code as the name.
        return new Option(name && name!==code ? name : "Unnamed room", code);
      }));
    } catch {
      if (request !== roomRequest) return;
      refreshLabel = "Retry loading rooms";
      notify("Could not load rooms. Choose Retry loading rooms in the room selector.");
    }

    select.add(new Option(refreshLabel, ""));
    select.value = room;
    select.disabled = false;
    select.onchange = async () => {
      const target = select.value;
      select.value = room;
      if (!target) return roomSelector(options);
      if (target === room || busy()) return;
      select.disabled = true;
      switching(true);
      try {
        const {data} = await call({roomCode:room,target});
        commit(data.roomCode);
        const page=studio && data.canGenerate ? "index.html" : "display.html";
        location.replace(page+"?room="+encodeURIComponent(data.roomCode));
      } catch (error) {
        switching(false);
        select.disabled = false;
        notify(error.message || "Could not switch rooms.");
      }
    };
  }

  return { roleLabel, roomSelector, APP_ID, FIREBASE_CONFIG, normalizeRoomCode, initSessionStart, createRecoveryTools, slidePreviewButton, closeSlidePreview, qrSvg, formatPairCode };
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
