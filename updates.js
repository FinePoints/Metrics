// Shared by Studio, Display and Control Center. Independent of Firebase sign-in.
(() => {
  const current = document.currentScript.dataset.version;
  const hour = 3600000;
  const style = document.createElement('style');
  style.textContent = `
    .metrics-bar,.toolbar{position:relative}
    body button.nc-info.btn-primary{position:absolute;right:6px;top:50%;transform:translateY(-50%);width:44px;height:44px;padding:0;border:0;background:transparent;color:white;box-shadow:none;display:grid;place-items:center}
    button.nc-info span{border:2px solid;border-radius:50%;font:bold 17px/19px Georgia;width:23px;height:23px;box-sizing:border-box}
    button.nc-info:hover span,button.nc-info:focus-visible span{color:#ffc220}
    @media(max-width:410px){
      .metrics-bar,.toolbar{padding-inline:6px 50px;box-sizing:border-box}
      .metrics-bar .toolbar-logo,.toolbar .toolbar-logo{max-width:min(48vw,185px)}
      .metrics-bar .nc-section,.toolbar .nc-section{font-size:12px;padding-left:7px;margin-left:3px}
    }
    #ncAbout{box-sizing:border-box;width:min(92vw,406px);border:0;border-radius:14px;padding:0;color:#002244;background:white;box-shadow:0 12px 50px #001a3366;font:15px/1.45 Arial,sans-serif;text-align:left;margin:auto}
    #ncAbout::backdrop{background:#00224499}
    #ncAbout h2{margin:0;background:#0071ce;color:white;padding:16px 20px;font-size:20px}
    #ncAbout section{padding:20px}
    #ncAbout p{margin:0 0 15px}
    #ncAbout small{display:block;color:#50647a;margin:14px 0}
    #ncAbout output{display:block;padding:12px;background:#eff6fc;border-radius:8px;margin:12px 0}
    #ncAbout button,#ncNotice{width:100%;margin:4px 0;padding:12px;border:0;border-radius:8px;background:#0071ce;color:white;font:bold 15px Arial;cursor:pointer;justify-content:center}
    #ncAbout #ncClose{background:white;color:#005aa6;border:1px solid #aecce8}
    #ncAbout #ncApply,#ncNotice{background:#ffc220;color:#002244}
    #ncNotice{position:fixed;bottom:max(16px,env(safe-area-inset-bottom));left:50%;transform:translateX(-50%);width:max-content;max-width:92vw;box-shadow:0 3px 16px #00224444;z-index:9999}
    #ncAbout [hidden],#ncNotice[hidden],body.kiosk-mode #ncNotice{display:none!important}
  `;
  document.head.append(style);
  const dialog = document.createElement('dialog');
  dialog.id = 'ncAbout';
  dialog.setAttribute('aria-labelledby','ncTitle');
  dialog.innerHTML = `<h2 id="ncTitle">About WaltonCast</h2><section>
    <p><strong></strong><br>Running version <b></b></p>
    <output role="status">Waiting to check for updates.</output>
    <button type="button" id="ncCheck">Check for Updates</button>
    <button type="button" id="ncApply" hidden>Reload to Update</button>
    <small>Checks automatically on opening and hourly while active. Android manages installed app icons separately.</small>
    <button type="button" id="ncClose">Close</button>
  </section>`;
  dialog.querySelector('strong').textContent = 'WaltonCast ' + document.querySelector('.nc-section').textContent;
  dialog.querySelector('b').textContent = 'v' + current;
  const status = dialog.querySelector('output');
  const manual = dialog.querySelector('#ncCheck');
  const apply = dialog.querySelector('#ncApply');
  const notice = document.createElement('button');
  notice.id = 'ncNotice';
  notice.hidden = true;
  notice.type = 'button';
  notice.setAttribute('aria-live','polite');
  document.body.append(dialog,notice);
  const kiosk = () => document.body.classList.contains('kiosk-mode');
  function show() {
    if (kiosk()) return;
    notice.hidden = true;
    dialog.showModal();
  }
  notice.onclick = show;
  dialog.querySelector('#ncClose').onclick = () => dialog.close();
  dialog.addEventListener('keydown',e=>e.stopPropagation());
  for (const bar of document.querySelectorAll('.metrics-bar,.toolbar')) {
    const info = document.createElement('button');
    info.type = 'button';
    info.className = 'nc-info btn-primary';
    info.title = 'About WaltonCast';
    info.setAttribute('aria-label',info.title);
    info.setAttribute('aria-haspopup','dialog');
    info.innerHTML = '<span aria-hidden="true">i</span>';
    info.onclick = show;
    bar.append(info);
  }
  let last = 0, pending = '';
  function newer(version) {
    const parts = current.split('.').map(Number);
    for (const [i,n] of version.split('.').map(Number).entries()) {
      if (n !== parts[i]) return n > parts[i];
    }
    return false;
  }
  async function check(force = false) {
    if (manual.disabled || kiosk() || (!force && (document.hidden || Date.now()-last < hour))) return;
    last = Date.now();
    manual.disabled = true;
    apply.disabled = true;
    status.textContent = 'Checking for updates…';
    const controller = new AbortController();
    const timer = setTimeout(()=>controller.abort(),12000);
    try {
      if (!navigator.onLine) throw Error();
      // Skip the offline cache and omit room codes and login parameters.
      const url = new URL(location.pathname,location.origin);
      url.searchParams.set('nocache',Date.now());
      const res = await fetch(url,{cache:'no-store',signal:controller.signal});
      if (!res.ok || res.redirected) throw Error();
      const version = /const APP_VERSION\s*=\s*["'](\d+\.\d+\.\d+)["']/.exec(await res.text())?.[1];
      if (!version) throw Error();
      if (newer(version)) {
        status.textContent = 'Version ' + version + ' is available. Save your work and finish uploads before reloading.';
        if (pending !== version && !dialog.open) notice.hidden = false;
        notice.textContent = 'Update available · v' + version;
        pending = version;
      } else {
        pending = '';
        notice.hidden = true;
        status.textContent = (version === current ? 'You’re up to date.' : 'This device is ahead of the published version.') +
          ' Checked at ' + new Date().toLocaleTimeString();
      }
      apply.hidden = !pending;
      navigator.serviceWorker?.getRegistration().then(reg=>reg?.update()).catch(()=>{});
    } catch {
      status.textContent = (navigator.onLine ? 'Couldn’t reach the update server.' : 'You’re offline.') + ' Try again when connected.';
      last = 0;
    } finally {
      clearTimeout(timer);
      manual.disabled = false;
      apply.disabled = !navigator.onLine;
    }
  }
  manual.onclick = () => check(true);
  apply.onclick = () => {
    if (!pending || kiosk()) return;
    if (!navigator.onLine) return check(true);
    if (!confirm('Reload WaltonCast now? Unsaved changes and uploads in progress may be lost.')) return;
    const url = new URL(location.href);
    url.searchParams.set('v',pending);
    location.replace(url.href);
  };
  let wasKiosk = kiosk();
  new MutationObserver(()=>{
    if (wasKiosk === kiosk()) return;
    wasKiosk = kiosk();
    if (kiosk()) { if (dialog.open) dialog.close(); }
    else check();
  }).observe(document.body,{attributes:true,attributeFilter:['class']});
  document.addEventListener('visibilitychange',()=>check());
  window.addEventListener('online',()=>check(true));
  setInterval(()=>check(),hour);
  check();
})();
