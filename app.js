/* Corizon app (demo). Plain JavaScript, no build step. Data lives behind the Apps Script API in config.js. */
(function () {
'use strict';
var CFG = window.FH_CONFIG || {};
var $ = function (id) { return document.getElementById(id); };
function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
function ls(k, v) { try { if (v === undefined) return localStorage.getItem(k); if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} return null; }

/* All words the cleaners see are in this one list, so a translation can be added later. */
var L = {
  welcome: 'Welcome', haveCode: 'I have a code', installHelp: 'Put this app on my phone', enterCode: 'Type your code', codeHint: 'Your manager gives you a code. It looks like AB12-CD34.',
  next: 'Next', makePin: 'Make your PIN', pinHint: 'Choose 4 to 6 numbers. Only you know it.', again: 'Type your PIN again', noMatch: 'The two PINs are different. Try again.',
  enterPin: 'Type your PIN', hello: 'Hello', scan: 'Scan QR code', scanSub: 'Use the camera', today: 'My cleans today', none: 'You have no cleans on your list today.',
  scanIn: 'Scan in', scanOut: 'Scan out', arrive: 'Arrive', leave: 'Leave', gettingLoc: 'Finding where you are...', saving: 'Saving...',
  locNote: 'The app checks where you are one time, now. It does not follow you.', done: 'Done', doneSub: 'You can close the app now.',
  inside: 'You are at the site', problem: 'Please tell your manager', offline: 'No signal. Try again when you have signal.',
  savedPhone: 'Saved on your phone. It will be sent when you have signal.', lock: 'Lock', ok: 'OK', problemBtn: 'Problem', submit: 'Send',
  typeId: 'Or type the code on the sign', go: 'Go', cancel: 'Cancel', back: 'Back'
};

var S = { token: ls('fh_token'), session: null, me: null, t: 0 };
var installEvt = null;
window.addEventListener('beforeinstallprompt', function (e) { e.preventDefault(); installEvt = e; });
var standalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone === true;
var ua = navigator.userAgent || '';
var isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
var inAppBrowser = /FBAN|FBAV|Instagram|WhatsApp|Line\/|Messenger|MicroMessenger/i.test(ua);

function setTitle(t) { $('ttl').textContent = t; }
function show(html) { $('app').innerHTML = html; window.scrollTo(0, 0); }
function saveSess() { if (S.session) ls('fh_sess', JSON.stringify({ id: S.session, me: S.me, t: Date.now() })); else ls('fh_sess', null); }
function touch() { S.t = Date.now(); if (S.session) saveSess(); }

/* ---------- talking to the server ---------- */
function api(action, data, cb) {
  var body = Object.assign({ action: action, session: S.session }, data || {});
  var done = false;
  var timer = setTimeout(function () { if (!done) { done = true; cb({ ok: false, offline: true, error: L.offline }); } }, 25000);
  fetch(CFG.api, { method: 'POST', body: JSON.stringify(body) }).then(function (r) { return r.json(); }).then(function (j) {
    if (done) return; done = true; clearTimeout(timer);
    if (j && j.relogin) {
      if (action === 'scanSubmit' && data && data.payload) { data.payload.sentLate = true; queueScan(data.payload, ''); }   // never lose a scan: it is sent as soon as the PIN is entered
      S.session = null; saveSess(); return unlockScreen(L.enterPin);
    }
    if (j && j.ok !== false) touch();
    cb(j || { ok: false, error: 'No answer.' });
  }).catch(function () { if (done) return; done = true; clearTimeout(timer); cb({ ok: false, offline: true, error: L.offline }); });
}

/* ---------- PIN keypad ---------- */
function pinPad(box, title, sub, onDone) {
  var pin = '';
  box.innerHTML = '<div class="card"><h2>' + esc(title) + '</h2>' + (sub ? '<p class="muted">' + esc(sub) + '</p>' : '') + '<div class="dots" id="dots"></div><div id="pmsg"></div><div class="pad" id="pad"></div></div>';
  var keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'ok'];
  function draw() {
    var n = Math.max(4, pin.length), d = '';
    for (var i = 0; i < n; i++) d += '<i class="' + (i < pin.length ? 'on' : '') + '"></i>';
    $('dots').innerHTML = d;
  }
  $('pad').innerHTML = keys.map(function (k) { return '<button type="button" data-k="' + k + '" class="' + (k === 'del' || k === 'ok' ? 'fn' : '') + '">' + (k === 'del' ? '&#9003;' : k === 'ok' ? L.ok : k) + '</button>'; }).join('');
  function press(k) {
    if (k === 'del') pin = pin.slice(0, -1);
    else if (k === 'ok') { if (pin.length >= 4) { var p = pin; pin = ''; draw(); onDone(p); } return; }
    else if (pin.length < 6) pin += k;
    draw();
  }
  $('pad').onclick = function (e) { var b = e.target.closest('button'); if (b) press(b.getAttribute('data-k')); };
  document.onkeydown = function (e) { if (/^\d$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('del'); else if (e.key === 'Enter') press('ok'); };
  draw();
  return { msg: function (h) { $('pmsg').innerHTML = h; } };
}

/* ---------- first screens ---------- */
function boot() {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(function () {});
  window.addEventListener('online', flushQueue);
  $('menuBtn').onclick = function () { lock(); };
  var url = new URL(location.href), cParam = url.searchParams.get('c');
  if (!S.token) return welcome(cParam);
  var saved = null; try { saved = JSON.parse(ls('fh_sess') || 'null'); } catch (e) {}
  if (saved && saved.id && Date.now() - saved.t < 15 * 60 * 1000) { S.session = saved.id; S.me = saved.me; S.t = saved.t; return home(); }
  unlockScreen(L.enterPin);
}
function lock() { S.session = null; S.me = null; saveSess(); $('menuBtn').style.display = 'none'; unlockScreen(L.enterPin); }
function welcome(code) {
  setTitle('Corizon'); $('menuBtn').style.display = 'none';
  show('<div class="card"><h2>' + L.welcome + '</h2><p>Scan in and out at work. Check your van.</p></div>' +
    '<button class="btn green" id="b1"><span class="ic">&#128273;</span>' + L.haveCode + '</button>' +
    (standalone ? '' : '<button class="btn alt" id="b2"><span class="ic">&#128241;</span>' + L.installHelp + '</button>'));
  $('b1').onclick = function () { activateScreen(code); };
  if ($('b2')) $('b2').onclick = installScreen;
  if (code) activateScreen(code);
}
function installScreen() {
  setTitle(L.installHelp);
  var tab = isIOS ? 'ios' : 'and';
  function draw() {
    var steps = tab === 'ios'
      ? '<li>Open this page in <b>Safari</b> (the blue compass).</li><li>Tap the <b>Share</b> button &#11014;&#65039; at the bottom of the screen (a square with an arrow).</li><li>Scroll down. Tap <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>. The app is now on your phone.</li>'
      : '<li>Open this page in <b>Chrome</b>.</li><li>Tap the <b>three dots</b> &#8942; at the top.</li><li>Tap <b>Install app</b> (or <b>Add to Home screen</b>).</li><li>Tap <b>Install</b>. The app is now on your phone.</li>';
    show('<div class="tabs"><button id="t1" class="' + (tab === 'and' ? 'on' : '') + '">Android</button><button id="t2" class="' + (tab === 'ios' ? 'on' : '') + '">iPhone</button></div>' +
      (inAppBrowser ? '<div class="warn">You opened this inside another app (like WhatsApp). Tap the menu and choose <b>Open in browser</b> first.</div>' : '') +
      '<div class="card"><ol class="steps">' + steps + '</ol></div>' +
      (installEvt && tab === 'and' ? '<button class="btn green" id="inst"><span class="ic">&#11015;&#65039;</span>Install now</button>' : '') +
      '<button class="btn alt" id="bk">' + L.back + '</button>');
    $('t1').onclick = function () { tab = 'and'; draw(); }; $('t2').onclick = function () { tab = 'ios'; draw(); };
    $('bk').onclick = function () { S.token ? unlockScreen(L.enterPin) : welcome(); };
    if ($('inst')) $('inst').onclick = function () { installEvt.prompt(); };
  }
  draw();
}
function activateScreen(prefill) {
  setTitle(L.haveCode);
  show('<div class="card"><h2>' + L.enterCode + '</h2><p class="muted">' + L.codeHint + '</p><input type="text" id="code" class="code" maxlength="9" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="____-____" value="' + esc(prefill || '') + '"><div id="msg"></div></div>' +
    '<button class="btn" id="nx"><span class="ic">&#10145;&#65039;</span>' + L.next + '</button><button class="btn alt" id="bk">' + L.back + '</button>');
  $('code').oninput = function () { var v = this.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8); this.value = v.length > 4 ? v.slice(0, 4) + '-' + v.slice(4) : v; };
  $('bk').onclick = function () { welcome(); };
  $('nx').onclick = function () {
    var code = $('code').value.replace(/[^A-Z0-9]/g, '');
    if (code.length !== 8) { $('msg').innerHTML = '<div class="err">Check the code. It has 8 letters and numbers.</div>'; return; }
    choosePin(code);
  };
}
function choosePin(code) {
  setTitle(L.makePin);
  var first = null;
  var box = $('app'), pad;
  function step1() {
    pad = pinPad(box, L.makePin, L.pinHint, function (p) { first = p; step2(); });
  }
  function step2() {
    pad = pinPad(box, L.again, '', function (p) {
      if (p !== first) { step1(); pad.msg('<div class="err">' + L.noMatch + '</div>'); return; }
      pad.msg('<div class="bar"><i></i></div>');
      api('activate', { code: code, pin: p, label: (isIOS ? 'iPhone' : 'Android/other') + (standalone ? ' app' : ' browser') }, function (r) {
        if (r.ok) { S.token = r.token; ls('fh_token', r.token); S.session = r.session; S.me = r.me; touch(); return home(); }
        if (/PIN/.test(r.error || '') || r.offline) { step1(); pad.msg('<div class="err">' + esc(r.error) + '</div>'); return; }
        activateScreen(); $('msg').innerHTML = '<div class="err">' + esc(r.error) + '</div>';
      });
    });
  }
  step1();
}
function unlockScreen(title) {
  setTitle('Corizon'); $('menuBtn').style.display = 'none';
  var name = ls('fh_name');
  var pad = pinPad($('app'), (name ? L.hello + ', ' + name : title || L.enterPin), L.enterPin, function (p) {
    pad.msg('<div class="bar"><i></i></div>');
    api('unlock', { token: S.token, pin: p }, function (r) {
      if (r.ok) { S.session = r.session; S.me = r.me; touch(); return home(); }
      if (r.unlinked) {
        show('<div class="card"><h2>&#9888;&#65039;</h2><p>' + esc(r.error) + '</p></div><button class="btn" id="nc"><span class="ic">&#128273;</span>' + L.haveCode + '</button>');
        $('nc').onclick = function () { S.token = null; ls('fh_token', null); ls('fh_name', null); activateScreen(); };
        return;
      }
      unlockScreen(title); if ($('pmsg')) $('pmsg').innerHTML = '<div class="err">' + esc(r.error) + '</div>';
    });
  });
}

/* ---------- home ---------- */
function todayKey() { var d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
function home() {
  var me = S.me; ls('fh_name', me.firstName);
  if (me.caps.splash && !S.splashDone && ls('fh_splash') !== me.id + '|' + todayKey()) return splash();
  $('menuBtn').style.display = 'block'; setTitle('Corizon');
  var c = me.caps, h = '<div class="card"><h2>' + L.hello + ', ' + esc(me.firstName) + '</h2><div class="muted">' + esc(me.roleName) + '</div></div><div id="q"></div><div id="earn"></div>';
  h += '<button class="btn green" id="hScan"><span class="ic">&#128247;</span><span>' + L.scan + '<small>' + L.scanSub + '</small></span></button>';
  h += '<div id="today"></div>';
  if (c.vehicle) h += '<button class="btn" id="hVan"><span class="ic">&#128656;</span><span>Vehicle check<small>' + (me.myVan ? esc(me.myVan.reg) : 'Scan the van QR code') + '</small></span></button>';
  if (c.earn) h += '<button class="btn" id="hRep"><span class="ic">&#128247;</span><span>Weekly report photo<small>Venue manager\'s report, to the WhatsApp group</small></span></button>';
  if (c.adhoc) h += '<button class="btn alt" id="hAdh"><span class="ic">&#128222;</span>Ad Hoc: shifts to check</button><button class="btn alt" id="hRpt"><span class="ic">&#128196;</span>Weekly reports: who has sent</button>';
  if (c.rates) h += '<button class="btn alt" id="hRate"><span class="ic">&#163;</span>Pay rates</button>';
  if (c.tracker) h += '<button class="btn alt" id="hTrk"><span class="ic">&#128205;</span>Today: who scanned</button>';
  if (c.fleet) h += '<button class="btn alt" id="hFleet"><span class="ic">&#128295;</span>Fleet overview</button>';
  if (c.staff) h += '<button class="btn alt" id="hStaff"><span class="ic">&#128100;</span>Staff phones and codes</button>';
  if (c.setSite) h += '<button class="btn alt" id="hSite"><span class="ic">&#128204;</span>Set a site location</button>';
  if (!standalone) h += '<button class="btn alt" id="hInst"><span class="ic">&#128241;</span>' + L.installHelp + '</button>';
  show(h);
  $('hScan').onclick = function () { scanner('site', function (id) { siteScreen(id); }); };
  if ($('hVan')) $('hVan').onclick = function () { me.myVan ? vehicleScreen(me.myVan.id) : scanner('van', vehicleScreen); };
  if ($('hRep')) $('hRep').onclick = function () { scanner('site', reportScreen); };
  if ($('hAdh')) $('hAdh').onclick = adhocScreen; if ($('hRpt')) $('hRpt').onclick = reportsScreen; if ($('hRate')) $('hRate').onclick = ratesScreen;
  if (c.earn) loadEarnings();
  if ($('hTrk')) $('hTrk').onclick = trackerScreen; if ($('hFleet')) $('hFleet').onclick = fleetScreen;
  if ($('hStaff')) $('hStaff').onclick = staffScreen;
  if ($('hSite')) $('hSite').onclick = function () { scanner('site', setSiteScreen); };
  if ($('hInst')) $('hInst').onclick = installScreen;
  renderQueue();
  api('sitesToday', {}, function (r) {
    if (!r.ok || !r.sites) return;
    var t = '<div class="card"><b>' + L.today + '</b>' + (r.sites.length ? '' : '<p class="muted">' + L.none + '</p>') + r.sites.map(function (s) {
      return '<div class="item"><div class="nm">' + esc(s.name) + '</div><div class="muted">' + esc(s.start) + ' - ' + esc(s.end) + '</div><button class="btn" style="margin:8px 0 0;min-height:52px" data-s="' + esc(s.siteId) + '"><span class="ic">&#9989;</span>' + L.go + '</button></div>';
    }).join('') + '</div>';
    if ($('today')) { $('today').innerHTML = t; $('today').onclick = function (e) { var b = e.target.closest('button'); if (b) { var want = b.getAttribute('data-s'); scanner('site', function (id) { if (id !== want) { alert('That is not the code for this venue. Scan the QR code at the venue.'); return home(); } siteScreen(id); }); } }; }
  });
  flushQueue();
}


/* ---------- opening screen: once per day for managers and above ---------- */
function splash() {
  var me = S.me, canH = !!me.caps.horizon, el = document.createElement('div'); el.id = 'splash';
  el.innerHTML = '<div class="pan" id="spL" role="button" tabindex="0" aria-label="Open Core"><div class="sw">Cor<span class="sx" id="sxe">e</span></div><div class="ss">The core of your business.</div></div>' +
    '<div class="pan" id="spR" role="button" tabindex="0" aria-label="' + (canH ? 'Open Horizon' : 'Horizon needs permission') + '"><div class="sw"><span class="sx" id="sxh">Hor</span>izon</div><div class="ss">Opening new horizons.</div></div>' +
    '<button class="skip" id="spSkip">Skip</button>';
  document.body.appendChild(el);
  var tm = [], done = false;
  function at(f, ms) { tm.push(setTimeout(f, ms)); }
  function finish(dest) {
    if (done) return; done = true; tm.forEach(clearTimeout); ls('fh_splash', me.id + '|' + todayKey()); S.splashDone = true;
    el.parentNode && el.parentNode.removeChild(el);
    if (dest === 'horizon') horizonScreen(); else home();
  }
  function key(n, fn) { n.onclick = fn; n.onkeydown = function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(); } }; }
  key($('spL'), function () { finish('core'); });
  key($('spR'), function () { canH ? finish('horizon') : finish('core'); });
  $('spSkip').onclick = function () { finish('core'); };
  if (!canH) $('spR').style.opacity = '.92';
  var red = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (red) { el.className = 'go merge show'; if (!canH) at(function () { finish('core'); }, 800); return; }
  el.offsetWidth;
  at(function () { el.classList.add('go'); }, 50);
  at(function () { el.classList.add('merge'); }, 1500);
  at(function () { el.classList.add('show'); }, 2500);
  if (!canH) at(function () { finish('core'); }, 4000);
}
function horizonScreen() {
  setTitle('Horizon'); $('menuBtn').style.display = 'block';
  show('<div class="card" style="text-align:center"><div class="czb" role="img" aria-label="Corizon"><span class="l">Cor</span><span class="r">izon</span></div><h2 style="margin-top:14px">Horizon</h2><p class="muted">Opening new horizons</p></div>' +
    '<div class="card"><b>Horizon</b><p class="muted">Research the towns and cities we want to clean, and keep track of the venues and chains we already look after.</p></div>' +
    '<a class="btn green" href="https://ibc.infinitybusinesscoaching.co.uk/target" target="_blank" rel="noopener" style="text-decoration:none"><span class="ic">&#128506;</span>Open the Horizon map</a>' +
    '<button class="btn alt" id="bk">' + L.back + '</button>');
  $('bk').onclick = home;
}

/* ---------- QR scanner (camera). Reads the site or van code. ---------- */
function parseCode(text) {
  var s = String(text || '').trim(), m;
  try { var u = new URL(s); if (u.searchParams.get('s')) s = u.searchParams.get('s'); else if (u.searchParams.get('v')) s = u.searchParams.get('v'); } catch (e) {}
  s = s.toUpperCase().replace(/\s/g, '');
  if ((m = /^(?:DOC:)?(D-(?:HS|COSHH)-V\d{1,4})$/.exec(s))) return { kind: 'doc', id: m[1] };
  if ((m = /^(VH\d{1,4})$/.exec(s))) return { kind: 'van', id: m[1] };
  if ((m = /^(V\d{1,4})$/.exec(s))) return { kind: 'site', id: m[1] };
  return null;
}
function scanner(kind, cb) {
  var typed = kind === 'van';                       // venue and safety codes can only be scanned, never typed
  setTitle(kind === 'van' ? 'Scan the van code' : kind === 'doc' ? 'Scan the safety QR code' : L.scan);
  show('<div class="card"><video id="vid" playsinline muted></video><p class="muted" id="smsg">Point the camera at the QR code.</p><div id="fmsg"></div></div>' +
    (typed ? '<div class="card"><label for="man">' + L.typeId + '</label><input type="text" id="man" autocapitalize="characters" placeholder="VH001"><button class="btn" id="mgo" style="margin-top:10px">' + L.go + '</button></div>' : '') +
    '<button class="btn alt" id="cx">' + L.cancel + '</button>');
  var stream = null, stopped = false, paused = false, timer = null, failTimer = null, attempt = 1, failId = null, failKind = kind === 'doc' ? 'safety' : 'venue';
  function stop() { stopped = true; clearInterval(timer); clearTimeout(failTimer); if (stream) stream.getTracks().forEach(function (t) { t.stop(); }); }
  function report(reason) {
    if (kind === 'van') return;
    getLoc(function (loc) {
      var pl = { kind: failKind, attempts: attempt, reason: reason, lat: loc.lat === undefined ? null : loc.lat, lng: loc.lng === undefined ? null : loc.lng, accuracy: loc.acc === undefined ? null : loc.acc };
      if (failId) pl.failId = failId;
      api('scanFail', { payload: pl }, function (r) { if (r && r.ok && r.failId) failId = r.failId; });
    });
  }
  function failed(reason) {
    if (stopped || paused) return; paused = true; clearTimeout(failTimer); report(reason);
    var msg = attempt === 1 ? '<b>The code would not scan.</b> Make sure the QR code is clean: wipe the laminate with your sleeve. Hold your phone steady, about 20 to 30 cm away, in good light.' :
      attempt === 2 ? '<b>Still not scanning.</b> Scan the venue\'s other QR code. It is on the blue folder.' :
      '<b>Still not scanning.</b> Your area manager has been told. Ring them if you cannot get in.';
    $('fmsg').innerHTML = '<div class="warn">' + msg + '</div><button class="btn" id="retry" style="margin-top:10px">Scan again</button>';
    $('retry').onclick = function () { attempt++; paused = false; $('fmsg').innerHTML = ''; $('smsg').textContent = 'Point the camera at the QR code.'; armTimer(); };
  }
  function armTimer() { clearTimeout(failTimer); if (kind !== 'van') failTimer = setTimeout(function () { failed('Camera could not read a code'); }, 15000); }
  function got(text) {
    var p = parseCode(text);
    if (!p || (kind !== 'any' && p.kind !== kind)) {
      if (kind === 'van') { $('smsg').textContent = 'That is not a van code. Try again.'; return false; }
      failed(!p ? 'Unrecognised code' : 'Wrong kind of code'); return false;
    }
    stop();
    if (failId) api('scanFail', { payload: { failId: failId, kind: failKind, attempts: attempt, outcome: 'Read', venueId: p.id } }, function () {});
    cb(p.id); return true;
  }
  $('cx').onclick = function () { stop(); home(); };
  if (typed) $('mgo').onclick = function () { got($('man').value); };
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { $('smsg').textContent = typed ? 'The camera is not available. Type the code below.' : 'The camera is not available on this phone.'; if (!typed) failed('No camera'); return; }
  navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } }, audio: false }).then(function (st) {
    if (stopped) { st.getTracks().forEach(function (t) { t.stop(); }); return; }
    stream = st; var v = $('vid'); v.srcObject = st; v.play(); armTimer();
    var det = null;
    try { if ('BarcodeDetector' in window) det = new BarcodeDetector({ formats: ['qr_code'] }); } catch (e) {}
    var cv = document.createElement('canvas'), cx = cv.getContext('2d', { willReadFrequently: true });
    function ensureLib(next) { if (window.jsQR) return next(); var s = document.createElement('script'); s.src = 'jsQR.js'; s.onload = next; document.head.appendChild(s); }
    var busy = false;
    function tick() {
      if (stopped || paused || busy || !v.videoWidth) return; busy = true;
      if (det) { det.detect(v).then(function (r) { busy = false; if (r && r.length) got(r[0].rawValue); }).catch(function () { busy = false; }); return; }
      cv.width = v.videoWidth; cv.height = v.videoHeight; cx.drawImage(v, 0, 0);
      var img = cx.getImageData(0, 0, cv.width, cv.height), r = window.jsQR && window.jsQR(img.data, cv.width, cv.height);
      busy = false; if (r && r.data) got(r.data);
    }
    if (det) timer = setInterval(tick, 250); else ensureLib(function () { timer = setInterval(tick, 300); });
  }).catch(function () { $('smsg').textContent = typed ? 'The camera is not allowed. Type the code below instead.' : 'The camera is not allowed. Allow the camera for this app in your phone settings, then try again.'; if (!typed) failed('Camera not allowed'); });
}

/* ---------- location ---------- */
function getLoc(cb) {
  if (!navigator.geolocation) return cb({ err: 'No location on this phone' });
  var done = false; function fin(r) { if (!done) { done = true; cb(r); } }
  setTimeout(function () { fin({ err: 'Location timed out' }); }, 20000);
  try { navigator.geolocation.getCurrentPosition(function (p) { fin({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }); },
    function (e) { fin({ err: (e && e.message) || 'Location not allowed' }); }, { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }); }
  catch (e) { fin({ err: String(e && e.message || e) }); }
}

/* ---------- scan in / out ---------- */
function money(n) { return '\u00a3' + Number(n || 0).toFixed(2); }
function siteScreen(siteId) {
  setTitle(L.scan); show('<div class="card"><div class="bar"><i></i></div></div>');
  api('scanInit', { siteId: siteId }, function (d) {
    if (!d.ok) { show('<div class="card err">' + esc(d.error) + '</div><button class="btn alt" id="bk">' + L.back + '</button>'); $('bk').onclick = home; return; }
    var type = 'Arrive', needs = d.needs || [];
    var docs = needs.length ? '<div class="card" id="acks"><b>Before you start work here</b><p class="muted">Scan each safety QR code at the venue, then read the document that opens.</p>' +
      needs.map(function (n) { return '<div class="docrow"><div><b>' + (n.type === 'COSHH' ? 'COSHH' : 'Health and safety') + '</b><div class="muted small">' + esc(n.title) + '</div></div><button class="btn alt dbtn" data-d="' + esc(n.docId) + '" style="min-height:52px;margin:0;font-size:17px"><span class="ic">&#128247;</span>Scan</button></div>'; }).join('') + '</div>' : '';
    show('<div class="card"><h2>' + esc(d.site.name) + '</h2><div class="muted">' + esc(d.site.town) + '</div><div id="st" class="muted" style="margin-top:8px"></div></div>' + docs +
      '<div class="tog" id="tt"><button data-v="Arrive" class="on ok">' + L.arrive + '</button><button data-v="Leave">' + L.leave + '</button></div>' +
      '<p class="muted">' + L.locNote + '</p><div id="msg"></div><button class="btn green" id="go"><span class="ic">&#128205;</span><span id="gl">' + L.scanIn + '</span></button>' +
      '<button class="btn alt" id="any" style="display:none"><span class="ic">&#9888;&#65039;</span><span>Scan in anyway<small>My manager will be told I have not read the safety documents.</small></span></button><button class="btn alt" id="bk">' + L.cancel + '</button>');
    document.querySelectorAll('.dbtn').forEach(function (b) {
      b.onclick = function () {
        var want = b.getAttribute('data-d'), doc = needs.filter(function (n) { return n.docId === want; })[0];
        scanner('doc', function (id) {
          if (id !== want) {
            var other = needs.filter(function (n) { return n.docId === id; })[0];
            if (!other) { alert('That code is for a different venue. Scan the code at ' + d.site.name + '.'); return siteScreen(siteId); }
            doc = other;
          }
          docViewer(siteId, doc, function () { siteScreen(siteId); });
        });
      };
    });
    function refresh() { var gate = type === 'Arrive' && needs.length > 0; $('go').disabled = !!gate; $('any').style.display = gate ? 'flex' : 'none'; if ($('acks')) $('acks').style.display = type === 'Arrive' ? 'block' : 'none'; }
    function setType(t) { type = t; document.querySelectorAll('#tt button').forEach(function (b) { b.className = b.getAttribute('data-v') === t ? 'on ' + (t === 'Arrive' ? 'ok' : 'bad') : ''; }); $('gl').textContent = t === 'Arrive' ? L.scanIn : L.scanOut; refresh(); }
    $('tt').onclick = function (e) { var b = e.target.closest('button'); if (b) setType(b.getAttribute('data-v')); };
    $('bk').onclick = home;
    api('scanState', { siteId: siteId }, function (r) {
      if (r && r.next) { setType(r.next); $('tt').style.display = 'none'; $('st').textContent = r.last ? 'Last: ' + r.last.type + ' at ' + r.last.time : ''; }   // only the action that makes sense is offered
    });
    function send() {
      var btn = $('go'); btn.disabled = true; $('any').style.display = 'none'; $('gl').textContent = L.gettingLoc; $('msg').innerHTML = '';
      getLoc(function (loc) {
        $('gl').textContent = L.saving;
        var payload = { siteId: siteId, scanType: type, lat: loc.lat === undefined ? null : loc.lat, lng: loc.lng === undefined ? null : loc.lng, accuracy: loc.acc === undefined ? null : loc.acc,
          deviceTime: new Date().toISOString(), sentLate: false, note: loc.err || '', browser: (isIOS ? 'iOS ' : 'other ') + (standalone ? 'app' : 'browser') };
        function submit() {
          api('scanSubmit', { payload: payload }, function (r) {
            if (r.offline) { queueScan(payload, d.site.name); return resultScreen({ queued: true, site: d.site.name, type: type }); }
            if (!r.ok) { $('msg').innerHTML = '<div class="err">' + esc(r.error) + '</div>'; btn.disabled = false; setType(type); return; }
            resultScreen(r, loc);
          });
        }
        submit();
      });
    }
    $('go').onclick = send;
    $('any').onclick = send;
    refresh();
  });
}
function resultScreen(r, loc) {
  setTitle(L.done);
  if (r.queued) { show('<div class="card"><div class="big">&#128230;</div><p style="text-align:center">' + L.savedPhone + '</p></div><button class="btn" id="ok"><span class="ic">&#127968;</span>' + L.ok + '</button>'); $('ok').onclick = home; return; }
  var good = r.result === 'Inside';
  var why = { 'Outside': 'You seem to be away from the site. Your manager can see this.', 'Low accuracy': 'Your phone could not find where you are exactly. Your manager can see this.',
    'No location': 'The app could not see where you are' + (loc && loc.err ? ' (' + loc.err + ')' : '') + '. Your manager can see this.', 'Site has no location': 'This site has no location yet. The scan is saved.' }[r.result] || '';
  var ck = r.clock && !r.clock.error ? r.clock : null, info = '';
  if (ck && r.type === 'Arrive') {
    if (ck.duplicate) info = '<div class="warn">You were already scanned in here.</div>';
    else if (ck.window === 'OnTime') info = '<div class="okbox">On time. Your shift has started.</div>';
    else if (ck.window === 'Early' || ck.window === 'Late') info = '<div class="warn">You are ' + Math.abs(ck.diffMin) + ' minutes ' + (ck.window === 'Early' ? 'early' : 'late') + ' (planned ' + esc(ck.plannedStart) + '). You are signed in. Your manager will ring you to check.</div>';
    var more = (ck.flags || []).filter(function (f) { return f !== 'Late arrival' && f !== 'Early arrival' && f !== 'Outside site boundary'; });
    if (more.length) info += '<div class="warn">Your manager will be told: ' + esc(more.join(', ')) + '.</div>';
  } else if (ck && r.type === 'Leave') {
    if (ck.status === 'Complete') info = '<div class="okbox"><b>Shift complete.</b> ' + esc(ck.hours) + ' hours' + (ck.amount != null ? ', about ' + money(ck.amount) + ' before tax' : '') + '. It is on your timesheet.</div>';
    else info = '<div class="warn">Shift saved. Your manager is checking it (' + esc((ck.flags || []).join(', ')) + '). It is added to your week when they have.</div>';
  }
  show('<div class="card"><div class="big ' + (good ? 'pass' : 'fail') + '">' + (good ? '&#10003;' : '&#9888;&#65039;') + '</div><h2 style="text-align:center">' + (r.type === 'Arrive' ? L.scanIn : L.scanOut) + ' &middot; ' + esc(r.time) + '</h2>' +
    '<p style="text-align:center"><b>' + esc(r.site) + '</b></p>' + (good ? '<p style="text-align:center">' + L.inside + '</p>' : '') +
    (r.distance !== '' && r.distance != null ? '<p class="muted" style="text-align:center">' + esc(r.distance) + ' m from the site</p>' : '') +
    (why ? '<div class="warn">' + esc(why) + '</div>' : '') + info + (ck ? '' : '<p class="muted" style="text-align:center">' + (r.booked ? 'On your list for today.' : 'Not on your list for today. Saved anyway.') + '</p>') + '</div>' +
    '<button class="btn" id="ok"><span class="ic">&#127968;</span>' + L.ok + '</button>');
  $('ok').onclick = home;
}
/* scans taken with no signal wait on the phone and are sent later, marked as sent late */
function queue() { try { return JSON.parse(ls('fh_queue') || '[]'); } catch (e) { return []; } }
function queueScan(p, name) { var q = queue(); q.push({ p: p, name: name }); ls('fh_queue', JSON.stringify(q)); }
function renderQueue() { var n = queue().length; if ($('q')) $('q').innerHTML = n ? '<div class="warn">' + n + ' scan(s) waiting to send. They send when you have signal.</div>' : ''; }
var flushing = false;
function flushQueue() {
  if (flushing || !S.session) return; var q = queue(); if (!q.length) return; flushing = true;
  (function next() {
    var q2 = queue(); if (!q2.length) { flushing = false; renderQueue(); return; }
    var item = q2[0]; item.p.sentLate = true;
    api('scanSubmit', { payload: item.p }, function (r) {
      if (r.offline) { flushing = false; renderQueue(); return; }
      q2.shift(); ls('fh_queue', JSON.stringify(q2)); renderQueue(); next();
    });
  })();
}

/* ---------- vehicle check ---------- */
var KEYS = [['tyres', 'Tyres and wheels'], ['lights', 'Lights and indicators'], ['fluids', 'Oil, water and screen wash'], ['damage', 'Bodywork and damage']];
function vehicleScreen(vehicleId) {
  setTitle('Vehicle check'); show('<div class="card"><div class="bar"><i></i></div></div>');
  api('vehicleInit', { vehicleId: vehicleId }, function (r) {
    if (!r.ok) { show('<div class="card err">' + esc(r.error) + '</div><button class="btn alt" id="bk">' + L.back + '</button>'); $('bk').onclick = home; return; }
    var d = r.init, v = d.vehicle, A = { tyres: null, lights: null, fluids: null, damage: null };
    var rsn = '<option value="">Choose a reason</option>' + d.reasons.map(function (x) { return '<option>' + esc(x) + '</option>'; }).join('');
    var drv = '<option value="">Not sure / not recorded</option>' + d.people.filter(function (p) { return p.mode !== 'manager'; }).map(function (p) { return '<option value="' + esc(p.id) + '"' + (p.id === d.assignedId ? ' selected' : '') + '>' + esc(p.name) + '</option>'; }).join('');
    var rows = KEYS.map(function (k) {
      return '<div class="item"><div class="nm">' + k[1] + '</div><div class="tog" data-k="' + k[0] + '"><button data-v="1">' + L.ok + '</button><button data-v="0">' + L.problemBtn + '</button></div>' +
        '<div id="pn_' + k[0] + '" style="display:none"><label for="n_' + k[0] + '">What is wrong?</label><textarea id="n_' + k[0] + '" maxlength="300"></textarea></div></div>'; }).join('');
    show('<div class="card"><h2>' + esc(v.reg) + '</h2><div class="muted">' + esc(v.make) + (d.assignedName ? ' &middot; ' + esc(d.assignedName) : '') + '</div></div>' +
      '<div id="prev"></div>' +
      (d.mode === 'switch' ? '<div class="card"><div class="warn" style="margin-top:0">This van is not yours. You can use it. Your manager will be told. You do not need to ask.</div><label for="rsn">Why are you using this van?</label><select id="rsn">' + rsn + '</select><input type="text" id="rsnNote" maxlength="200" placeholder="Anything to add" style="margin-top:8px"></div>' : '') +
      (d.mode === 'manager' ? '<div class="card"><label for="drv">Who was driving?</label><select id="drv">' + drv + '</select></div>' : '') +
      '<div class="card"><label for="mi">Mileage now</label><input type="number" id="mi" inputmode="numeric" placeholder="' + esc(v.mileage) + '"><label>Checks (answer all four)</label>' + rows + '</div><div id="msg"></div>' +
      '<button class="btn green" id="send" disabled><span class="ic">&#9989;</span>Submit and finish</button><button class="btn alt" id="bk">' + L.cancel + '</button>');
    function ready() { var ok = KEYS.every(function (k) { return A[k[0]] !== null; }) && $('mi').value; $('send').disabled = !ok; }
    function setItem(k, good, note) { A[k] = good; var tg = document.querySelector('.tog[data-k="' + k + '"]'); tg.querySelectorAll('button').forEach(function (b) { b.className = ''; }); tg.querySelector('[data-v="' + (good ? 1 : 0) + '"]').className = 'on ' + (good ? 'ok' : 'bad'); $('pn_' + k).style.display = good ? 'none' : 'block'; if (note !== undefined) $('n_' + k).value = note || ''; ready(); }
    document.querySelectorAll('.tog').forEach(function (tg) { tg.onclick = function (e) { var b = e.target.closest('button'); if (b) setItem(tg.getAttribute('data-k'), b.getAttribute('data-v') === '1'); }; });
    $('mi').oninput = ready; $('bk').onclick = home;
    api('vehiclePrev', { vehicleId: v.id }, function (p) {
      if (!p || !p.found) return;
      $('prev').innerHTML = '<div class="warn">You already sent a check for this van today at ' + esc(p.time || 'earlier') + '. Your answers are filled in. Change what is different, then send again. Both are kept.</div>';
      if (!$('mi').value) $('mi').value = p.mileage; KEYS.forEach(function (k) { var it = p.items[k[0]]; setItem(k[0], it.ok, it.note); });
    });
    $('send').onclick = function () {
      var btn = $('send'); btn.disabled = true; $('msg').innerHTML = '';
      var notes = {}; KEYS.forEach(function (k) { notes[k[0]] = $('n_' + k[0]).value; });
      api('vehicleSubmit', { payload: { vehicleId: v.id, mileage: $('mi').value, tyres: A.tyres, lights: A.lights, fluids: A.fluids, damage: A.damage, notes: notes,
        reason: $('rsn') ? $('rsn').value : '', reasonNote: $('rsnNote') ? $('rsnNote').value : '', driverId: $('drv') ? $('drv').value : '', browser: (isIOS ? 'iOS ' : 'other ') + (standalone ? 'app' : 'browser') } }, function (x) {
        if (!x.ok) { $('msg').innerHTML = '<div class="err">' + esc(x.error) + '</div>'; btn.disabled = false; return; }
        setTitle(L.done);
        show('<div class="card"><div class="big ' + (x.result === 'Pass' ? 'pass' : 'fail') + '">' + (x.result === 'Pass' ? '&#10003;' : '&#9888;&#65039;') + '</div><h2 style="text-align:center">' + (x.result === 'Pass' ? 'Van check done' : 'Problem sent') + '</h2><p style="text-align:center">' + esc(x.reg) + '</p>' +
          (x.updated ? '<p class="muted" style="text-align:center">This updates your check from ' + esc(x.previousTime || 'earlier') + '.</p>' : '') + (x.switched ? '<p class="muted" style="text-align:center">Van change saved. Nothing more to do.</p>' : '') +
          (x.warning ? '<div class="warn">' + esc(x.warning) + '</div>' : '') + '</div><button class="btn" id="ok"><span class="ic">&#127968;</span>' + L.ok + '</button>');
        $('ok').onclick = home;
      });
    };
  });
}

/* ---------- manager screens ---------- */
function listScreen(title, action, draw) {
  setTitle(title); show('<div class="card"><div class="bar"><i></i></div></div>');
  api(action, {}, function (r) {
    if (!r.ok) { show('<div class="card err">' + esc(r.error) + '</div><button class="btn alt" id="bk">' + L.back + '</button>'); $('bk').onclick = home; return; }
    show(draw(r.data) + '<button class="btn alt" id="bk">' + L.back + '</button>'); $('bk').onclick = home;
  });
}
function trackerScreen() {
  listScreen('Today: who scanned', 'tracker', function (d) {
    var rows = d.scans.map(function (s) { return '<tr><td>' + esc(s.time) + '</td><td><b>' + esc(s.person) + '</b><br><span class="muted">' + esc(s.site) + '</span></td><td>' + esc(s.type) + '</td><td><span class="pill ' + (s.result === 'Inside' ? 'g' : '') + '">' + esc(s.result) + '</span>' + (s.booked ? '' : '<span class="pill n">Not on rota</span>') + (s.late ? '<span class="pill n">Sent late</span>' : '') + '<br><span class="muted">' + (s.distance !== '' ? esc(s.distance) + ' m' : '') + '</span></td></tr>'; }).join('');
    var miss = d.missing.map(function (m) { return '<tr><td><b>' + esc(m.person) + '</b></td><td>' + esc(m.site) + '</td><td>' + esc(m.start) + '-' + esc(m.end) + '</td></tr>'; }).join('');
    return '<div class="card"><b>' + d.scans.length + ' scans, ' + d.flagged + ' flagged</b><div style="overflow-x:auto"><table><tr><th>Time</th><th>Who</th><th>Type</th><th>Result</th></tr>' + (rows || '<tr><td colspan="4" class="muted">No scans yet.</td></tr>') + '</table></div></div>' +
      '<div class="card"><b>On the rota, no Arrive scan yet (' + d.missing.length + ')</b><div style="overflow-x:auto"><table><tr><th>Cleaner</th><th>Site</th><th>Booked</th></tr>' + (miss || '<tr><td colspan="3" class="muted">Everyone has scanned in.</td></tr>') + '</table></div></div>';
  });
}
function fleetScreen() {
  listScreen('Fleet overview', 'fleet', function (list) {
    return list.map(function (v) { return '<div class="card"><b>' + esc(v.reg) + '</b> <span class="muted">' + esc(v.make) + ' &middot; ' + esc(v.driver || 'no driver') + '</span><div class="muted">Last check: ' + esc(v.lastDate || 'none') + ' ' + (v.lastResult ? '<span class="pill ' + (v.lastResult === 'Pass' ? 'g' : '') + '">' + esc(v.lastResult) + '</span>' : '') + (v.updated ? '<span class="pill n">Updated ' + esc(v.updatedTime) + '</span>' : '') + '</div>' +
      '<div>' + (v.flags.length ? v.flags.map(function (f) { return '<span class="pill">' + esc(f) + '</span>'; }).join('') : '<span class="pill g">All clear</span>') + '</div>' +
      (v.earlier && v.earlier.length ? '<details><summary class="muted">Earlier version</summary>' + v.earlier.map(function (h) { return '<div class="muted">' + esc(h.time) + ' ' + esc(h.result) + (h.defects.length ? ': ' + esc(h.defects.join('; ')) : '') + '</div>'; }).join('') + '</details>' : '') + '</div>'; }).join('');
  });
}
function staffScreen() {
  setTitle('Staff phones and codes'); show('<div class="card"><div class="bar"><i></i></div></div>');
  api('staffList', {}, function (r) {
    if (!r.ok) { show('<div class="card err">' + esc(r.error) + '</div><button class="btn alt" id="bk">' + L.back + '</button>'); $('bk').onclick = home; return; }
    var h = '<div class="card"><p class="muted">Give each person a code. They type it on their phone, then choose their own PIN. A code works once. A new phone needs a new code.</p><input type="text" id="flt" placeholder="Find a name"></div><div id="lst"></div><button class="btn alt" id="bk">' + L.back + '</button>';
    show(h); $('bk').onclick = home;
    function draw() {
      var f = $('flt').value.toLowerCase();
      $('lst').innerHTML = r.people.filter(function (p) { return !f || p.name.toLowerCase().indexOf(f) >= 0; }).slice(0, 60).map(function (p) {
        return '<div class="card"><b>' + esc(p.name) + '</b> <span class="muted">' + esc(p.role) + '</span><div><span class="pill ' + (p.phone === 'Linked' ? 'g' : p.phone === 'Locked' ? '' : 'n') + '">' + esc(p.phone) + '</span></div>' +
          '<div class="row2"><button class="btn" style="min-height:52px;margin:8px 0 0;font-size:17px" data-a="code" data-p="' + esc(p.id) + '">Give code</button>' + (p.phone === 'Linked' || p.phone === 'Locked' ? '<button class="btn red" style="min-height:52px;margin:8px 0 0;font-size:17px" data-a="rev" data-p="' + esc(p.id) + '">Remove phone</button>' : '') + '</div></div>'; }).join('');
    }
    draw(); $('flt').oninput = draw;
    $('lst').onclick = function (e) {
      var b = e.target.closest('button'); if (!b) return; var pid = b.getAttribute('data-p'), act = b.getAttribute('data-a');
      if (act === 'code') api('issueCode', { personId: pid }, function (x) {
        if (!x.ok) return alert(x.error);
        setTitle('Code'); show('<div class="card"><h2>' + esc(x.name) + '</h2><p>Give this code to ' + esc(x.name) + '. It works one time, until ' + esc(x.expires) + '.</p><div class="codebox">' + esc(x.code) + '</div><p class="muted">This code is shown once. It is not saved anywhere you can read it again.</p></div><button class="btn" id="dn"><span class="ic">&#10003;</span>' + L.ok + '</button>');
        $('dn').onclick = staffScreen; });
      else if (window.confirm('Remove the phone for this person? They will need a new code.')) api('revokeDevice', { personId: pid }, function (x) { if (!x.ok) return alert(x.error); staffScreen(); });
    };
  });
}
function setSiteScreen(siteId) {
  setTitle('Set site location'); show('<div class="card"><div class="bar"><i></i></div></div>');
  api('scanInit', { siteId: siteId }, function (d) {
    if (!d.ok) { show('<div class="card err">' + esc(d.error) + '</div><button class="btn alt" id="bk">' + L.back + '</button>'); $('bk').onclick = home; return; }
    show('<div class="card"><h2>' + esc(d.site.name) + '</h2><p class="muted">' + (d.hasGeo ? 'A location is saved. This replaces it.' : 'No location saved yet.') + ' Stand at the site, then press the button.</p><label for="rad">Radius in metres</label><input type="number" id="rad" inputmode="numeric" value="' + esc(d.radius || 50) + '"><div id="msg"></div></div>' +
      '<button class="btn green" id="go"><span class="ic">&#128204;</span>Use where I am now</button><button class="btn alt" id="bk">' + L.cancel + '</button>');
    $('bk').onclick = home;
    $('go').onclick = function () { var b = $('go'); b.disabled = true; $('msg').innerHTML = '<div class="warn">' + L.gettingLoc + '</div>';
      getLoc(function (loc) {
        if (loc.err) { $('msg').innerHTML = '<div class="err">No location: ' + esc(loc.err) + '</div>'; b.disabled = false; return; }
        api('setSite', { payload: { siteId: siteId, lat: loc.lat, lng: loc.lng, radius: $('rad').value } }, function (r) {
          if (!r.ok) { $('msg').innerHTML = '<div class="err">' + esc(r.error) + '</div>'; b.disabled = false; return; }
          show('<div class="card"><div class="big pass">&#10003;</div><p style="text-align:center">' + esc(r.site) + ' saved. Radius ' + esc(r.radius) + ' m. Phone accuracy about ' + Math.round(loc.acc) + ' m.</p></div><button class="btn" id="ok">' + L.ok + '</button>'); $('ok').onclick = home;
        }); }); };
  });
}


/* ---------- safety document viewer: shows every page, unlocks "I have read this" at the end ---------- */
var pdfLib = null;
function loadPdf(cb, fail) {
  if (pdfLib) return cb(pdfLib);
  import('./pdf.min.mjs').then(function (m) { m.GlobalWorkerOptions.workerSrc = './pdf.worker.min.mjs'; pdfLib = m; cb(m); }).catch(fail);
}
function docViewer(siteId, doc, done) {
  setTitle(doc.type === 'COSHH' ? 'COSHH' : 'Health and safety');
  show('<div class="card"><b>' + esc(doc.title) + '</b><p class="muted" id="dmsg">Opening the document. Scroll to the end.</p><div id="pages"></div><div id="endmark" style="height:2px"></div></div>' +
    '<button class="btn green" id="rd" disabled><span class="ic">&#10003;</span>I have read this</button><button class="btn alt" id="dc">' + L.cancel + '</button>');
  $('dc').onclick = done;
  var reachedEnd = false, allDrawn = false;
  function unlock() { if (reachedEnd && allDrawn) { $('rd').disabled = false; $('dmsg').textContent = 'You can now confirm.'; } }
  $('rd').onclick = function () {
    var b = $('rd'); b.disabled = true;
    api('ack', { siteId: siteId, docIds: [doc.docId] }, function (r) {
      if (!r || !r.ok) { $('dmsg').textContent = (r && r.error) || 'Could not save. Check your signal and try again.'; b.disabled = false; return; }
      done();
    });
  };
  if (!doc.url) { $('dmsg').textContent = 'No document has been added for this venue yet. Tell your manager.'; return; }
  loadPdf(function (pdfjs) {
    pdfjs.getDocument({ url: doc.url }).promise.then(function (pdf) {
      var box = $('pages'), width = Math.min(box.clientWidth || 340, 800), ratio = Math.min(window.devicePixelRatio || 1, 2), n = pdf.numPages, i = 0;
      function next() {
        if (i >= n) { allDrawn = true; unlock(); return; }
        i++;
        pdf.getPage(i).then(function (pg) {
          var v0 = pg.getViewport({ scale: 1 }), sc = width / v0.width, vp = pg.getViewport({ scale: sc * ratio });
          var cv = document.createElement('canvas'); cv.width = vp.width; cv.height = vp.height; cv.style.width = width + 'px'; cv.style.height = (vp.height / ratio) + 'px'; cv.className = 'pdfpg';
          box.appendChild(cv);
          return pg.render({ canvasContext: cv.getContext('2d'), viewport: vp }).promise.then(next);
        }).catch(function () { $('dmsg').textContent = 'A page would not draw. Go back and scan again.'; });
      }
      $('dmsg').textContent = 'Read to the end. There are ' + n + ' pages.';
      next();
      var io = 'IntersectionObserver' in window ? new IntersectionObserver(function (es) { es.forEach(function (e) { if (e.isIntersecting && allDrawn) { reachedEnd = true; unlock(); } }); }, { threshold: 0 }) : null;
      var chk = setInterval(function () {
        if (!$('endmark')) return clearInterval(chk);
        var r = $('endmark').getBoundingClientRect();
        if (allDrawn && r.top < window.innerHeight) { reachedEnd = true; unlock(); clearInterval(chk); }
      }, 400);
    }).catch(function () { $('dmsg').textContent = 'The document would not open. Check your signal and try again.'; });
  }, function () { $('dmsg').textContent = 'The document viewer would not load. Check your signal and try again.'; });
}

/* ---------- my week: estimated gross pay ---------- */
function loadEarnings() {
  api('earnings', {}, function (r) {
    if (!r.ok || !$('earn')) return;
    var rows = r.shifts.map(function (x) {
      return '<div class="item"><div class="nm">' + esc(x.venue) + '</div><div class="muted">' + esc(x.date) + (x.in ? ' &middot; ' + esc(x.in) + (x.out ? '-' + esc(x.out) : '') : '') + '</div>' +
        '<div>' + (x.amount != null ? '<b>' + money(x.amount) + '</b> <span class="muted">' + esc(x.hours) + ' h</span> ' : '') + '<span class="pill ' + (x.status === 'Done' || x.status === 'Checked' ? 'g' : 'n') + '">' + esc(x.status) + '</span></div></div>';
    }).join('');
    $('earn').innerHTML = '<div class="card"><div class="muted">This week so far (estimated, before tax)</div><div class="money">' + money(r.total) + '</div>' +
      '<div class="muted">' + esc(r.hours) + ' hours paid so far, week starting ' + esc(r.weekStart) + '</div>' +
      (r.inProgress ? '<div class="okbox">Working now at ' + esc(r.inProgress.venue) + ' since ' + esc(r.inProgress.since) + '. It is added when you scan out.</div>' : '') +
      (r.pending ? '<div class="warn">' + r.pending + ' shift' + (r.pending > 1 ? 's' : '') + ' waiting for your manager to check. ' + (r.pending > 1 ? 'They are' : 'It is') + ' not in the total yet.</div>' : '') +
      (r.noRate ? '<div class="warn">Some shifts have no pay rate set yet. Ask your manager.</div>' : '') +
      (rows ? '<details><summary>My shifts this week</summary>' + rows + '</details>' : '') + '<p class="muted small">' + esc(r.note) + '</p></div>';
  });
}

/* ---------- weekly report photo: goes to WhatsApp, only a log line is kept ---------- */
function reportScreen(siteId) {
  setTitle('Weekly report'); show('<div class="card"><div class="bar"><i></i></div></div>');
  api('scanInit', { siteId: siteId }, function (d) {
    if (!d.ok) { show('<div class="card err">' + esc(d.error) + '</div><button class="btn alt" id="bk">' + L.back + '</button>'); $('bk').onclick = home; return; }
    show('<div class="card"><h2>' + esc(d.site.name) + '</h2><p>Take a clear photo of the venue manager\'s signed report for this week. Then send it to your WhatsApp group.</p>' +
      '<p class="muted">The photo is not kept in Corizon. It only goes to WhatsApp. Corizon keeps a note that you sent one.</p>' +
      '<label class="btn alt" style="justify-content:center" for="pic"><span class="ic">&#128247;</span>Take the photo</label><input type="file" id="pic" accept="image/*" capture="environment" style="display:none"><img id="pv" alt="" style="display:none;width:100%;border-radius:12px;margin-top:10px"><div id="msg"></div></div>' +
      '<button class="btn green" id="snd" disabled><span class="ic">&#128172;</span>Send to WhatsApp</button><button class="btn alt" id="bk">' + L.cancel + '</button>');
    $('bk').onclick = home;
    var file = null;
    function logIt() { api('reportShared', { siteId: siteId }, function (r) { if (!r.ok) { $('msg').innerHTML = '<div class="err">' + esc(r.error) + '</div>'; return; } show('<div class="card"><div class="big pass">&#10003;</div><p style="text-align:center">Noted. Thank you.</p></div><button class="btn" id="ok">' + L.ok + '</button>'); $('ok').onclick = home; }); }
    $('pic').onchange = function () { file = this.files && this.files[0]; if (!file) return; $('pv').src = URL.createObjectURL(file); $('pv').style.display = 'block'; $('snd').disabled = false; };
    $('snd').onclick = function () {
      if (!file) return;
      var data = { files: [file], title: 'Weekly report', text: d.site.name + ' weekly report' };
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        navigator.share(data).then(logIt).catch(function (e) { if (e && e.name === 'AbortError') $('msg').innerHTML = '<div class="warn">Not sent. Press the button again when you are ready.</div>'; else $('msg').innerHTML = '<div class="err">Could not open WhatsApp. Save the photo and send it in the group yourself.</div>'; });
      } else {
        var a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = 'report.jpg'; document.body.appendChild(a); a.click(); a.remove();
        $('msg').innerHTML = '<div class="warn">Your phone cannot open WhatsApp from here. The photo was saved. Send it in the WhatsApp group, then press the button below.</div><button class="btn" id="did" style="margin-top:10px">I have sent it</button>';
        $('did').onclick = logIt;
      }
    };
  });
}

/* ---------- manager screens: Ad Hoc, weekly reports, pay rates ---------- */
function plain(title, action, payload, draw) {
  setTitle(title); show('<div class="card"><div class="bar"><i></i></div></div>');
  api(action, payload || {}, function (r) {
    if (!r.ok) { show('<div class="card err">' + esc(r.error) + '</div><button class="btn alt" id="bk">' + L.back + '</button>'); $('bk').onclick = home; return; }
    show(draw(r) + '<button class="btn alt" id="bk">' + L.back + '</button>'); $('bk').onclick = home;
  });
}
function adhocScreen() {
  plain('Ad Hoc: shifts to check', 'adhoc', {}, function (r) {
    var fails = (r.fails || []).map(function (f) {
      var tel = f.phone ? ' <a href="tel:' + esc(String(f.phone).replace(/\s+/g, '')) + '">Ring</a>' : '';
      return '<div class="card" data-f="' + esc(f.id) + '"><b>' + esc(f.person) + '</b>' + tel + '<div class="muted">' + esc(f.when) + '</div>' +
        '<div><span class="pill">QR code would not scan</span><span class="pill n">' + esc(f.outcome) + '</span></div>' +
        '<div class="muted small">It was ' + esc(f.kind) + ', tried ' + f.attempts + (f.attempts > 1 ? ' times' : ' time') + '.' + (f.near ? ' Phone was ' + esc(f.nearM) + ' m from ' + esc(f.near) + '.' : ' Phone was not near a known venue.') + (f.readVenue ? ' Read in the end: ' + esc(f.readVenue) + '.' : '') + '</div>' +
        '<input type="text" class="fn" placeholder="Note: what you found (dirty code, damaged, other)"><button class="btn green fv" style="min-height:52px;margin:8px 0 0;font-size:17px"><span class="ic">&#10003;</span>Done, looked into it</button><div class="mg"></div></div>';
    }).join('');
    if (!r.shifts.length && !fails) return '<div class="card"><div class="big pass">&#10003;</div><p style="text-align:center">Nothing to check.</p></div>';
    return (fails ? '<h3 style="margin:8px 4px">QR codes that would not scan</h3>' + fails : '') + (r.shifts.length ? '<h3 style="margin:8px 4px">Shifts to check</h3>' : '') + '<p class="muted">Ring the cleaner, then say what the shift is paid on. Nothing is paid for a flagged shift until you do.</p>' + r.shifts.map(function (x) {
      var tel = x.phone ? ' <a href="tel:' + esc(String(x.phone).replace(/\s+/g, '')) + '">Ring</a>' : '';
      var form = x.finished ? '<select class="o"><option value="Planned">Pay the planned hours' + (x.plannedHours !== '' ? ' (' + esc(x.plannedHours) + ')' : '') + '</option><option value="Actual">Pay the hours they scanned' + (x.actualHours !== '' && x.actualHours != null ? ' (' + esc(x.actualHours) + ')' : '') + '</option><option value="Adjusted">I will type the hours</option><option value="NoPay">Do not pay</option></select>' +
        '<input type="number" class="h" step="0.25" placeholder="Hours to pay" style="display:none"><input type="text" class="n" placeholder="Note: who you spoke to, what was agreed"><button class="btn green sv" style="min-height:52px;margin:8px 0 0;font-size:17px"><span class="ic">&#10003;</span>Save</button><div class="mg"></div>'
        : '<p class="muted">Still working. Decide after they scan out.</p>';
      return '<div class="card" data-s="' + esc(x.shiftId) + '"><b>' + esc(x.person) + '</b>' + tel + '<div class="muted">' + esc(x.site) + ' &middot; ' + esc(x.date) + '</div>' +
        '<div class="muted">Planned ' + esc(x.plannedStart || '?') + '-' + esc(x.plannedEnd || '?') + ' &middot; Scanned ' + esc(x.in || '-') + '-' + esc(x.out || 'still in') + '</div>' +
        '<div>' + x.flags.map(function (f) { return '<span class="pill" title="' + esc(f.details) + '">' + esc(f.reason) + '</span>'; }).join('') + '</div>' +
        x.flags.map(function (f) { return '<div class="muted small">' + esc(f.details) + '</div>'; }).join('') + form + '</div>';
    }).join('');
  });
  setTimeout(function () {
    var box = $('app'); if (!box) return;
    box.onchange = function (e) { if (e.target.classList.contains('o')) e.target.parentNode.querySelector('.h').style.display = e.target.value === 'Adjusted' ? 'block' : 'none'; };
    box.onclick = function (e) {
      var fb = e.target.closest('.fv');
      if (fb) { var fc = fb.closest('.card'); fb.disabled = true;
        api('scanFailResolve', { failId: fc.getAttribute('data-f'), note: fc.querySelector('.fn').value }, function (r) { if (!r.ok) { fc.querySelector('.mg').innerHTML = '<div class="err">' + esc(r.error) + '</div>'; fb.disabled = false; return; } adhocScreen(); }); return; }
      var b = e.target.closest('.sv'); if (!b) return; var card = b.closest('.card');
      b.disabled = true;
      api('adhocResolve', { shiftId: card.getAttribute('data-s'), outcome: card.querySelector('.o').value, hours: card.querySelector('.h').value, note: card.querySelector('.n').value }, function (r) {
        if (!r.ok) { card.querySelector('.mg').innerHTML = '<div class="err">' + esc(r.error) + '</div>'; b.disabled = false; return; }
        adhocScreen();
      });
    };
  }, 0);
}
function reportsScreen() {
  plain('Weekly reports', 'reports', {}, function (r) {
    return '<div class="card"><b>Week starting ' + esc(r.weekStart) + '</b><p class="muted">' + (r.missing ? r.missing + ' site' + (r.missing > 1 ? 's have' : ' has') + ' not sent a report yet.' : 'Every site has sent one.') + '</p>' +
      '<div style="overflow-x:auto"><table><tr><th>Site</th><th>Sent</th><th>Last</th></tr>' + r.venues.map(function (v) { return '<tr><td><b>' + esc(v.name) + '</b><br><span class="muted">' + esc(v.town) + '</span></td><td><span class="pill ' + (v.count ? 'g' : '') + '">' + (v.count ? v.count : 'None') + '</span></td><td class="muted">' + esc(v.who) + '<br>' + esc(v.time) + '</td></tr>'; }).join('') + '</table></div>' +
      '<p class="muted small">This shows that someone opened the WhatsApp share. The photos themselves are in the WhatsApp group.</p></div>';
  });
}
function ratesScreen() {
  plain('Pay rates', 'rates', {}, function (r) {
    return '<div class="card"><p class="muted">A new rate starts on the date you choose and never changes pay that was already earned. Every change is recorded with your name.</p><input type="text" id="flt" placeholder="Find a name"></div><div id="lst"></div>';
  });
  var tm = setInterval(function () {
    if (!$('flt')) return; clearInterval(tm);
    api('rates', {}, function (r) {
      if (!r.ok) return;
      var open = null;
      function draw() {
        var f = $('flt').value.toLowerCase();
        $('lst').innerHTML = r.people.filter(function (p) { return !f || p.name.toLowerCase().indexOf(f) >= 0; }).slice(0, 40).map(function (p) {
          return '<div class="card" data-p="' + esc(p.id) + '"><b>' + esc(p.name) + '</b> <span class="muted">' + esc(p.role) + '</span><div>' + (p.rate != null ? '<span class="money" style="font-size:26px">' + money(p.rate) + '</span> <span class="muted">/ hour since ' + esc(p.since) + '</span>' : '<span class="pill">No rate set</span>') + '</div>' +
            (p.next ? '<div class="warn">Changes to ' + money(p.next.rate) + ' from ' + esc(p.next.from) + '</div>' : '') +
            (open === p.id ? '<label>New rate per hour</label><input type="number" step="0.01" class="nr"><label>Starts on</label><input type="date" class="nd" value="' + tomorrow() + '"><label>Reason</label><input type="text" class="nn" placeholder="For example: annual review"><div class="mg"></div><div class="row2"><button class="btn green sv" style="min-height:52px;font-size:17px">Save</button><button class="btn alt cn" style="min-height:52px;font-size:17px">Cancel</button></div>' :
              '<button class="btn alt ch" style="min-height:52px;margin:8px 0 0;font-size:17px">Change rate</button>') +
            (p.history.length ? '<details><summary class="muted">History</summary>' + p.history.map(function (h) { return '<div class="muted small">' + esc(h.from) + ': ' + money(h.rate) + ' &middot; ' + esc(h.by) + ' &middot; ' + esc(h.reason) + '</div>'; }).join('') + '</details>' : '') + '</div>';
        }).join('');
      }
      draw(); $('flt').oninput = draw;
      $('lst').onclick = function (e) {
        var b = e.target.closest('button'); if (!b) return; var card = b.closest('.card'), pid = card.getAttribute('data-p');
        if (b.classList.contains('ch')) { open = pid; draw(); } else if (b.classList.contains('cn')) { open = null; draw(); }
        else if (b.classList.contains('sv')) { b.disabled = true;
          api('rateSet', { personId: pid, rate: card.querySelector('.nr').value, from: card.querySelector('.nd').value, reason: card.querySelector('.nn').value }, function (x) {
            if (!x.ok) { card.querySelector('.mg').innerHTML = '<div class="err">' + esc(x.error) + '</div>'; b.disabled = false; return; } ratesScreen(); }); }
      };
    });
  }, 50);
}
function tomorrow() { var d = new Date(); d.setDate(d.getDate() + 1); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }

boot();
})();
