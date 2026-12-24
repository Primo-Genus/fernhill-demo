/** Corizon Scan - clocking, timesheets, earnings, Ad Hoc flags, pay rates, H&S / COSHH, weekly report log.
 *  DEMO (fictional data only). Lives in the same Apps Script project as Code.gs and Api.gs and reuses their helpers.
 *  Rules (Paul, 24 Dec 2026):
 *   - Scan in/out checks the phone's position against the site (radius is per site; default 20 m).
 *   - Scan in within +/- WINDOW_MIN minutes of the planned start: shift starts, no flag.
 *     Outside the window the cleaner still gets in, time and position are logged and the shift goes to Ad Hoc for a manager to ring.
 *   - Scan out completes the shift and adds it to the timesheet. Clean shifts are paid on PLANNED hours.
 *     A flagged shift is PENDING (not counted in the weekly figure) until a manager decides what it is paid on.
 *   - Weekly figure = ESTIMATED GROSS (hours x the person's rate on that date). It is not a payslip.
 *   - Rates are effective-dated and only added, never overwritten. Only HR, a Finance Controller or a named allow-list may change them.
 *   - No scan is ever blocked or lost: problems become flags for a person to look at.
 */
var WINDOW_MIN = 10;                       // minutes either side of planned start (and planned end)
var RATE_ROLES = ['R07', 'R11'];           // HR, Finance Controller (R11 not appointed yet). Others only via the rate_editors tab.
var FLAG_ROLES = ['R03', 'R04', 'R05', 'R09', 'R10'];   // see Ad Hoc flags and weekly reports
var ALL_COMPANY_ROLES = ['R09', 'R10'];    // Admin and Owner see every company; everyone else sees their own company only
var MAX_RATE = 100;

var RATE_HEAD = ['rate_id', 'person_id', 'hourly_rate', 'effective_from', 'set_by_person_id', 'set_at', 'reason'];
var EDITOR_HEAD = ['person_id', 'added_by', 'added_at'];
var TS_HEAD = ['shift_id', 'person_id', 'venue_id', 'company_id', 'shift_date', 'rota_line_id', 'planned_start', 'planned_end', 'planned_hours',
  'arrive_scan_id', 'arrive_time', 'arrive_result', 'start_status', 'start_diff_min', 'leave_scan_id', 'leave_time', 'leave_result', 'end_diff_min',
  'actual_hours', 'status', 'pay_hours', 'rate_used', 'pay_gross', 'resolved_by', 'resolved_at', 'resolution', 'note'];
var FLAG_HEAD = ['flag_id', 'shift_id', 'person_id', 'venue_id', 'company_id', 'flag_date', 'reason', 'details', 'status', 'raised_at', 'resolved_by', 'resolved_at', 'outcome'];
var DOC_HEAD = ['doc_id', 'venue_id', 'doc_type', 'version', 'title', 'url'];
var ACK_HEAD = ['ack_id', 'person_id', 'doc_id', 'version', 'acked_at', 'venue_id'];
var REPORT_HEAD = ['report_id', 'person_id', 'venue_id', 'week_start', 'shared_at', 'method'];
var OUTCOMES = ['Planned', 'Actual', 'Adjusted', 'NoPay'];

function ensureClockSchema_() {
  var ss = ss_();
  [['pay_rates', RATE_HEAD], ['rate_editors', EDITOR_HEAD], ['timesheets', TS_HEAD], ['adhoc_flags', FLAG_HEAD],
   ['venue_docs', DOC_HEAD], ['acks', ACK_HEAD], ['report_log', REPORT_HEAD]].forEach(function (x) {
    if (!ss.getSheetByName(x[0])) ss.insertSheet(x[0]).appendRow(x[1]);
  });
}

/* ---------- small helpers ---------- */
function r2_(n) { return Math.round(n * 100) / 100; }
function dateOf_(iso) { var p = String(iso).split('-'); return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])); }
function timeStr_(v) { return v instanceof Date ? hhmm_(v) : String(v == null ? '' : v); }
function mins_(s) { var m = /^(\d{1,2}):(\d{2})/.exec(String(s || '')); return m ? Number(m[1]) * 60 + Number(m[2]) : null; }
function nextId_(t, prefix, pad) {
  var n = t.rows.reduce(function (m, r) { var k = parseInt(String(r[0]).replace(/\D/g, ''), 10); return k > m ? k : m; }, 0) + 1;
  return prefix + ('0000000' + n).slice(-pad);
}
function weekStartIso_(iso) {
  var d = dateOf_(iso), wd = (d.getDay() + 6) % 7;      // Monday = 0
  d.setDate(d.getDate() - wd);
  return iso_(d);
}
function addDaysIso_(iso, n) { var d = dateOf_(iso); d.setDate(d.getDate() + n); return iso_(d); }
function venueById_(id) { var out = null; venues_().forEach(function (v) { if (v.venue_id === id) out = v; }); return out; }
function rowOf_(head, obj) { return head.map(function (h) { return obj[h] === undefined ? '' : obj[h]; }); }
function saveRow_(t, ix, obj) { t.sheet.getRange(ix + 2, 1, 1, t.head.length).setValues([rowOf_(t.head, obj)]); }
function audit_(who, table, id, field, oldV, newV) { ss_().getSheetByName('audit_log').appendRow([new Date(), who, table, id, field, oldV, newV]); }

/** The time a scan really happened. A scan saved on the phone and sent later keeps the phone's own time (if it looks sane). */
function eventTime_(p, now) {
  if (p && p.sentLate === true && p.deviceTime) {
    var d = new Date(p.deviceTime);
    if (!isNaN(d) && d.getTime() <= now.getTime() + 5 * 60000 && d.getTime() >= now.getTime() - 48 * 3600000) return d;
  }
  return now;
}
function sameScope_(me, companyId, venueId) {
  if (ALL_COMPANY_ROLES.indexOf(me.role_id) >= 0) return true;
  if (me.company_id !== companyId) return false;
  if (['R03', 'R04'].indexOf(me.role_id) >= 0 && venueId) {
    var v = venueById_(venueId);
    if (v && v.area_id && me.area_id && v.area_id !== me.area_id) return false;
  }
  return true;
}

/* ---------- pay rates: effective-dated, append-only, tightly controlled ---------- */
function editors_() { var t = table_('rate_editors'), o = {}; t.rows.forEach(function (r) { o[r[0]] = true; }); return o; }
function canSetRate_(me) {
  ensureClockSchema_();
  return RATE_ROLES.indexOf(me.role_id) >= 0 || !!editors_()[me.person_id];
}
/** The rate in force on a date (the latest row whose effective_from is on or before it). null if there is none. */
function rateFor_(personId, dateIso) {
  var t = table_('pay_rates'), best = null;
  t.rows.forEach(function (r) {
    var o = obj_(t.head, r);
    if (o.person_id !== personId) return;
    var from = iso_(o.effective_from);
    if (from > dateIso) return;
    if (!best || from >= best.from) best = { from: from, rate: Number(o.hourly_rate) };
  });
  return best ? best.rate : null;
}
function setRate_(me, personId, rate, effectiveFrom, reason) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureClockSchema_();
    if (!canSetRate_(me)) return { ok: false, error: 'Only HR, Finance or a named person can change pay rates.' };
    var p = people_()[personId];
    if (!p || p.status !== 'Active') return { ok: false, error: 'Unknown person.' };
    if (!editors_()[me.person_id] && p.company_id !== me.company_id) return { ok: false, error: 'You can only change rates in your own company.' };
    if (personId === me.person_id) return { ok: false, error: 'You cannot change your own rate.' };
    var r = Number(rate);
    if (!isFinite(r) || r <= 0 || r > MAX_RATE) return { ok: false, error: 'Enter an hourly rate between 0.01 and ' + MAX_RATE + '.' };
    var from = String(effectiveFrom || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from)) return { ok: false, error: 'Choose the date the new rate starts.' };
    if (from < iso_(today_())) return { ok: false, error: 'A new rate cannot start in the past. Past pay is never changed.' };
    var why = String(reason || '').trim().slice(0, 200);
    if (!why) return { ok: false, error: 'Please give a reason.' };
    var t = table_('pay_rates'), id = nextId_(t, 'PR', 5), now = new Date(), old = rateFor_(personId, from);
    t.sheet.appendRow([id, personId, r2_(r), dateOf_(from), me.person_id, now, why]);
    audit_(me.person_id, 'pay_rates', id, 'hourly_rate', old === null ? '' : old, r2_(r));
    return { ok: true, rateId: id, person: p.full_name, rate: r2_(r), from: from };
  } finally { lock.releaseLock(); }
}
/** Rate editors only: everyone in scope with the rate in force today, the next change and the last few changes. */
function getRates_(me) {
  ensureClockSchema_();
  if (!canSetRate_(me)) return { ok: false, error: 'You do not have access to this.' };
  var ppl = people_(), t = table_('pay_rates'), hist = {}, todayI = iso_(today_()), all = !!editors_()[me.person_id];
  t.rows.forEach(function (r) { var o = obj_(t.head, r); (hist[o.person_id] = hist[o.person_id] || []).push({ from: iso_(o.effective_from), rate: Number(o.hourly_rate), by: ppl[o.set_by_person_id] ? ppl[o.set_by_person_id].full_name : o.set_by_person_id, reason: o.reason }); });
  var list = Object.keys(ppl).map(function (k) { return ppl[k]; })
    .filter(function (p) { return p.status === 'Active' && ['R01', 'R02', 'R03', 'R04'].indexOf(p.role_id) >= 0 && (all || p.company_id === me.company_id); })
    .map(function (p) {
      var h = (hist[p.person_id] || []).sort(function (a, b) { return a.from < b.from ? 1 : -1; });
      var cur = h.filter(function (x) { return x.from <= todayI; })[0], next = h.filter(function (x) { return x.from > todayI; }).pop();
      return { id: p.person_id, name: p.full_name, role: roleName_(p.role_id), rate: cur ? cur.rate : null, since: cur ? cur.from : '', next: next || null, history: h.slice(0, 5) };
    });
  list.sort(function (a, b) { return a.name < b.name ? -1 : 1; });
  return { ok: true, people: list };
}

/* ---------- H&S and COSHH read-and-acknowledge ---------- */
/** Documents this person still has to acknowledge before working at this venue (nothing defined = nothing needed). */
function needsAck_(personId, venueId) {
  ensureClockSchema_();
  var dt = table_('venue_docs'), at = table_('acks'), got = {}, need = [];
  at.rows.forEach(function (r) { var o = obj_(at.head, r); if (o.person_id === personId) got[o.doc_id + '|' + o.version] = true; });
  dt.rows.forEach(function (r) {
    var d = obj_(dt.head, r);
    if (d.venue_id !== venueId) return;
    if (!got[d.doc_id + '|' + d.version]) need.push({ docId: d.doc_id, type: d.doc_type, title: d.title, version: d.version, url: d.url || '' });
  });
  return need;
}
function ackInit_(me, siteId) {
  var id = String(siteId || '').toUpperCase();
  if (!venueById_(id)) return { ok: false, error: 'Site not found.' };
  return { ok: true, needs: needsAck_(me.person_id, id) };
}
function ackSubmit_(me, siteId, docIds) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var id = String(siteId || '').toUpperCase(), need = needsAck_(me.person_id, id), ids = Array.isArray(docIds) ? docIds : [];
    var t = table_('acks'), now = new Date(), n = 0;
    need.forEach(function (d) {
      if (ids.indexOf(d.docId) < 0) return;
      t.sheet.appendRow([nextId_(table_('acks'), 'AK', 6), me.person_id, d.docId, d.version, now, id]); n++;
    });
    return { ok: true, saved: n, stillNeeded: needsAck_(me.person_id, id).length };
  } finally { lock.releaseLock(); }
}

/* ---------- the clocking rules, run inside submitScan's lock for every scan ---------- */
function openShift_(personId, venueId, evt) {
  var t = table_('timesheets'), hit = null;
  t.rows.forEach(function (r, i) {
    var o = obj_(t.head, r);
    if (o.person_id !== personId || o.venue_id !== venueId || o.status !== 'Open' || !(o.arrive_time instanceof Date)) return;
    var age = evt.getTime() - o.arrive_time.getTime();
    if (age >= -60000 && age <= 24 * 3600000) hit = { o: o, ix: i, t: t };     // latest open shift in the last 24 hours (night shifts cross midnight)
  });
  return hit;
}
function pickRota_(personId, venueId, dateIso, evtMins) {
  var rt = table_('rota_lines'), ts = table_('timesheets'), used = {}, best = null;
  ts.rows.forEach(function (r) { var o = obj_(ts.head, r); if (o.rota_line_id) used[o.rota_line_id] = true; });
  rt.rows.forEach(function (r) {
    var o = obj_(rt.head, r);
    if (iso_(o.date) !== dateIso || o.venue_id !== venueId || o.person_id !== personId || o.status === 'Cancelled' || used[o.rota_line_id]) return;
    var s = mins_(timeStr_(o.start_time));
    if (s === null) return;
    var gap = Math.abs(s - evtMins);
    if (!best || gap < best.gap) best = { o: o, gap: gap };
  });
  return best ? best.o : null;
}
function addFlag_(shift, reason, details, evt) {
  var ft = table_('adhoc_flags');
  ft.sheet.appendRow([nextId_(ft, 'AF', 6), shift.shift_id, shift.person_id, shift.venue_id, shift.company_id, shift.shift_date, reason, String(details || '').slice(0, 250), 'Open', evt, '', '', '']);
}

/** Called by submitScan after the scan row is saved. Never throws a reason to lose the scan: the caller catches. */
function clockOnScan_(who, v, type, evt, res, scanId, acc) {
  ensureClockSchema_();
  var dateIso = iso_(evt), evtMins = mins_(hhmm_(evt)), ts = table_('timesheets');
  var locBad = res.result === 'Outside' ? 'Outside site boundary' : res.result === 'No location' ? 'No location' : '';
  var locText = res.result + (res.dist !== '' ? ', ' + res.dist + ' m from the site' : '') + (acc !== '' ? ' (phone accuracy ' + acc + ' m)' : '');

  if (type === 'Arrive') {
    var dup = openShift_(who.person_id, v.venue_id, evt);
    if (dup) return { shiftId: dup.o.shift_id, duplicate: true, window: dup.o.start_status, status: 'Open', flags: [] };
    var line = pickRota_(who.person_id, v.venue_id, dateIso, evtMins);
    var ps = line ? timeStr_(line.start_time) : '', pe = line ? timeStr_(line.end_time) : '';
    var ph = line ? (Number(line.hours) || r2_((mins_(pe) - mins_(ps)) / 60)) : '';
    var diff = line ? evtMins - mins_(ps) : '', status = !line ? 'NoRota' : Math.abs(diff) <= WINDOW_MIN ? 'OnTime' : diff < 0 ? 'Early' : 'Late';
    var shift = { shift_id: nextId_(ts, 'SH', 6), person_id: who.person_id, venue_id: v.venue_id, company_id: v.company_id, shift_date: dateOf_(dateIso),
      rota_line_id: line ? line.rota_line_id : '', planned_start: ps, planned_end: pe, planned_hours: ph, arrive_scan_id: scanId, arrive_time: evt, arrive_result: res.result,
      start_status: status, start_diff_min: diff, status: 'Open', note: '' };
    ts.sheet.appendRow(rowOf_(TS_HEAD, shift));
    var flags = [];
    if (status === 'Late') flags.push(['Late arrival', Math.abs(diff) + ' min after planned start ' + ps]);
    if (status === 'Early') flags.push(['Early arrival', Math.abs(diff) + ' min before planned start ' + ps]);
    if (status === 'NoRota') flags.push(['No rota line', 'Scanned in with no booked shift here today']);
    if (locBad) flags.push([locBad, 'Scan in: ' + locText]);
    var have = {}; table_('venue_docs').rows.forEach(function (r) { if (r[1] === v.venue_id) have[r[2]] = true; });
    ['HS', 'COSHH'].forEach(function (ty) { if (!have[ty]) flags.push([ty === 'COSHH' ? 'No COSHH document' : 'No H&S document', 'No ' + (ty === 'COSHH' ? 'COSHH' : 'H&S') + ' document has been set up for ' + v.venue_name + '. Add one so cleaners can read it.']); });
    needsAck_(who.person_id, v.venue_id).forEach(function (d) { flags.push([d.type === 'COSHH' ? 'COSHH not acknowledged' : 'H&S not acknowledged', d.title]); });
    flags.forEach(function (f) { addFlag_(shift, f[0], f[1], evt); });
    return { shiftId: shift.shift_id, window: status, diffMin: diff, plannedStart: ps, status: 'Open', flags: flags.map(function (f) { return f[0]; }) };
  }

  // Leave
  var open = openShift_(who.person_id, v.venue_id, evt), o, ix;
  if (open) { o = open.o; ix = open.ix; }
  else {   // scanned out with no scan-in: keep it, flag it, a manager decides
    o = { shift_id: nextId_(ts, 'SH', 6), person_id: who.person_id, venue_id: v.venue_id, company_id: v.company_id, shift_date: dateOf_(dateIso), rota_line_id: '',
      planned_start: '', planned_end: '', planned_hours: '', start_status: 'NoArrive', status: 'Open', note: '' };
    var line2 = pickRota_(who.person_id, v.venue_id, dateIso, evtMins);
    if (line2) { o.rota_line_id = line2.rota_line_id; o.planned_start = timeStr_(line2.start_time); o.planned_end = timeStr_(line2.end_time); o.planned_hours = Number(line2.hours) || r2_((mins_(o.planned_end) - mins_(o.planned_start)) / 60); }
    ts.sheet.appendRow(rowOf_(TS_HEAD, o));
    ts = table_('timesheets'); ix = ts.rows.length - 1; open = { t: ts };
    addFlag_(o, 'No scan-in', 'Scanned out with no scan in first', evt);
  }
  var t2 = open.t || ts;
  o.leave_scan_id = scanId; o.leave_time = evt; o.leave_result = res.result;
  var flagsOut = [];
  if (o.arrive_time instanceof Date) o.actual_hours = r2_((evt.getTime() - o.arrive_time.getTime()) / 3600000);
  if (o.planned_end) {
    var ed = evtMins - mins_(o.planned_end);
    o.end_diff_min = ed;
    if (ed < -WINDOW_MIN) flagsOut.push(['Left early', Math.abs(ed) + ' min before planned end ' + o.planned_end]);
    if (ed > WINDOW_MIN) flagsOut.push(['Stayed late', ed + ' min after planned end ' + o.planned_end + '. Extra time needs a manager to approve it.']);
  }
  if (locBad) flagsOut.push([locBad, 'Scan out: ' + locText]);
  flagsOut.forEach(function (f) { addFlag_(o, f[0], f[1], evt); });
  var ft = table_('adhoc_flags'), openFlags = 0;
  ft.rows.forEach(function (r) { if (r[1] === o.shift_id && r[8] === 'Open') openFlags++; });
  var rate = rateFor_(o.person_id, iso_(o.shift_date));
  if (openFlags === 0 && o.planned_hours !== '' && o.planned_hours !== undefined) {
    o.status = 'Complete'; o.pay_hours = o.planned_hours; o.rate_used = rate === null ? '' : rate; o.pay_gross = rate === null ? '' : r2_(o.pay_hours * rate);
  } else { o.status = 'Pending'; }
  saveRow_(t2, ix, o);
  var allFlags = [];
  ft = table_('adhoc_flags'); ft.rows.forEach(function (r) { if (r[1] === o.shift_id && r[8] === 'Open') allFlags.push(r[6]); });
  return { shiftId: o.shift_id, status: o.status, hours: o.status === 'Complete' ? o.pay_hours : null, amount: o.status === 'Complete' && o.pay_gross !== '' ? o.pay_gross : null,
    flags: allFlags, actualHours: o.actual_hours === undefined ? '' : o.actual_hours };
}

/* ---------- the cleaner's weekly figure and timesheet ---------- */
function getEarnings_(me) {
  ensureClockSchema_();
  var todayI = iso_(today_()), ws = weekStartIso_(todayI), we = addDaysIso_(ws, 6), vn = {};
  venues_().forEach(function (x) { vn[x.venue_id] = x.venue_name; });
  var t = table_('timesheets'), list = [], total = 0, hours = 0, pending = 0, noRate = 0, inProgress = null;
  t.rows.forEach(function (r) {
    var o = obj_(t.head, r), d = iso_(o.shift_date);
    if (o.person_id !== me.person_id || d < ws || d > we) return;
    var counted = o.status === 'Complete' || o.status === 'Resolved';
    var amt = counted && o.pay_gross !== '' ? Number(o.pay_gross) : null;
    if (counted && amt === null) noRate++;
    if (counted && amt !== null) { total += amt; hours += Number(o.pay_hours) || 0; }
    if (o.status === 'Pending') pending++;
    if (o.status === 'Open') inProgress = { venue: vn[o.venue_id] || o.venue_id, since: hhmm_(o.arrive_time) };
    list.push({ id: o.shift_id, date: d, venue: vn[o.venue_id] || o.venue_id, in: hhmm_(o.arrive_time), out: hhmm_(o.leave_time), hours: counted ? Number(o.pay_hours) || 0 : null,
      amount: amt, status: o.status === 'Resolved' ? 'Checked' : o.status === 'Pending' ? 'Waiting for your manager' : o.status === 'Open' ? 'In progress' : 'Done' });
  });
  list.sort(function (a, b) { return a.date + a.in < b.date + b.in ? 1 : -1; });
  return { ok: true, weekStart: ws, weekEnd: we, total: r2_(total), hours: r2_(hours), pending: pending, noRate: noRate, inProgress: inProgress, shifts: list,
    note: 'Estimated gross pay for completed shifts. Your payslip may be different (tax, holiday pay, shifts still being checked).' };
}

/* ---------- Ad Hoc flags for managers ---------- */
function getAdHoc_(me) {
  ensureClockSchema_();
  var ppl = people_(), vn = {}, byShift = {};
  venues_().forEach(function (x) { vn[x.venue_id] = x.venue_name; });
  var ft = table_('adhoc_flags'), tt = table_('timesheets'), shifts = {};
  tt.rows.forEach(function (r) { var o = obj_(tt.head, r); shifts[o.shift_id] = o; });
  ft.rows.forEach(function (r) {
    var f = obj_(ft.head, r);
    if (f.status !== 'Open' || !sameScope_(me, f.company_id, f.venue_id)) return;
    var s = shifts[f.shift_id]; if (!s) return;
    var e = byShift[f.shift_id] = byShift[f.shift_id] || { shiftId: f.shift_id, person: ppl[f.person_id] ? ppl[f.person_id].full_name : f.person_id, phone: ppl[f.person_id] ? ppl[f.person_id].phone : '',
      site: vn[f.venue_id] || f.venue_id, date: iso_(s.shift_date), plannedStart: s.planned_start, plannedEnd: s.planned_end, plannedHours: s.planned_hours,
      in: hhmm_(s.arrive_time), out: hhmm_(s.leave_time), actualHours: s.actual_hours, finished: s.status === 'Pending', flags: [] };
    e.flags.push({ reason: f.reason, details: f.details });
  });
  var out = Object.keys(byShift).map(function (k) { return byShift[k]; });
  out.sort(function (a, b) { return a.date < b.date ? 1 : -1; });
  return { ok: true, shifts: out };
}
/** A manager decides what a flagged, finished shift is paid on. outcome: Planned | Actual | Adjusted (hours) | NoPay. */
function resolveShift_(me, shiftId, outcome, hours, note) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureClockSchema_();
    if (FLAG_ROLES.indexOf(me.role_id) < 0) return { ok: false, error: 'You do not have access to this.' };
    if (OUTCOMES.indexOf(outcome) < 0) return { ok: false, error: 'Choose what this shift is paid on.' };
    var t = table_('timesheets'), ix = -1;
    t.rows.forEach(function (r, i) { if (r[0] === shiftId) ix = i; });
    if (ix < 0) return { ok: false, error: 'Shift not found.' };
    var o = obj_(t.head, t.rows[ix]);
    if (!sameScope_(me, o.company_id, o.venue_id)) return { ok: false, error: 'You do not have access to this shift.' };
    if (o.status !== 'Pending') return { ok: false, error: o.status === 'Open' ? 'This shift has not finished yet. Decide after the cleaner scans out.' : 'This shift is already decided.' };
    if (o.person_id === me.person_id) return { ok: false, error: 'You cannot decide your own shift.' };
    var why = String(note || '').trim().slice(0, 200), h;
    if (!why) return { ok: false, error: 'Please add a short note (who you spoke to, what was agreed).' };
    if (outcome === 'Planned') { if (o.planned_hours === '' || o.planned_hours === undefined) return { ok: false, error: 'There are no planned hours. Choose Actual or Adjusted.' }; h = Number(o.planned_hours); }
    else if (outcome === 'Actual') { if (o.actual_hours === '' || o.actual_hours === undefined) return { ok: false, error: 'There is no scan-in time, so choose Adjusted.' }; h = Number(o.actual_hours); }
    else if (outcome === 'Adjusted') { h = Number(hours); if (!isFinite(h) || h <= 0 || h > 24) return { ok: false, error: 'Enter the hours to pay (more than 0, up to 24).' }; }
    else h = 0;
    var rate = rateFor_(o.person_id, iso_(o.shift_date)), now = new Date();
    o.pay_hours = r2_(h); o.rate_used = rate === null ? '' : rate; o.pay_gross = rate === null ? '' : r2_(h * rate);
    o.status = 'Resolved'; o.resolved_by = me.person_id; o.resolved_at = now; o.resolution = outcome + ': ' + why;
    saveRow_(t, ix, o);
    var ft = table_('adhoc_flags');
    ft.rows.forEach(function (r, i) {
      var f = obj_(ft.head, r);
      if (f.shift_id !== shiftId || f.status !== 'Open') return;
      f.status = 'Resolved'; f.resolved_by = me.person_id; f.resolved_at = now; f.outcome = outcome;
      saveRow_(ft, i, f);
    });
    audit_(me.person_id, 'timesheets', shiftId, 'resolved', 'Pending', outcome + ' ' + o.pay_hours + ' h');
    return { ok: true, shiftId: shiftId, hours: o.pay_hours, amount: o.pay_gross === '' ? null : o.pay_gross };
  } finally { lock.releaseLock(); }
}

/* ---------- weekly venue-manager satisfaction report: the photo goes to WhatsApp, only a log line is kept here ---------- */
function reportShared_(me, siteId) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    ensureClockSchema_();
    var id = String(siteId || '').toUpperCase(), v = venueById_(id);
    if (!v) return { ok: false, error: 'Site not found.' };
    if (v.company_id !== me.company_id && ALL_COMPANY_ROLES.indexOf(me.role_id) < 0) return { ok: false, error: 'You are not set up for this site.' };
    var t = table_('report_log'), ws = weekStartIso_(iso_(today_()));
    t.sheet.appendRow([nextId_(t, 'RP', 6), me.person_id, id, dateOf_(ws), new Date(), 'Opened WhatsApp share']);
    return { ok: true, site: v.venue_name, weekStart: ws };
  } finally { lock.releaseLock(); }
}
/** Managers: this week's venues with how many reports were shared, so a missing one stands out. */
function getReports_(me) {
  ensureClockSchema_();
  var ws = weekStartIso_(iso_(today_())), ppl = people_(), t = table_('report_log'), by = {};
  t.rows.forEach(function (r) {
    var o = obj_(t.head, r);
    if (iso_(o.week_start) !== ws) return;
    var e = by[o.venue_id] = by[o.venue_id] || { n: 0, last: null, who: '' };
    e.n++; e.last = o.shared_at; e.who = ppl[o.person_id] ? ppl[o.person_id].full_name : o.person_id;
  });
  var list = venues_().filter(function (v) { return v.lifecycle_stage === 'Active' && sameScope_(me, v.company_id, v.venue_id); })
    .map(function (v) { var e = by[v.venue_id]; return { id: v.venue_id, name: v.venue_name, town: v.town, count: e ? e.n : 0, who: e ? e.who : '', time: e && e.last instanceof Date ? iso_(e.last) + ' ' + hhmm_(e.last) : '' }; });
  list.sort(function (a, b) { return a.count - b.count || (a.name < b.name ? -1 : 1); });
  return { ok: true, weekStart: ws, venues: list, missing: list.filter(function (x) { return x.count === 0; }).length };
}

/* ---------- demo helper: run from the Apps Script editor (Run button). Fictional rates and documents only. ---------- */
function demoClockSeed() {
  ensureClockSchema_();
  var ppl = people_(), rt = table_('pay_rates'), have = {};
  rt.rows.forEach(function (r) { have[r[1]] = true; });
  var base = { R01: 13.00, R02: 13.50, R03: 15.00, R04: 14.00 }, n = 0, rt2 = table_('pay_rates');
  Object.keys(ppl).forEach(function (k) {
    var p = ppl[k];
    if (p.status !== 'Active' || !base[p.role_id] || have[p.person_id]) return;
    var extra = (parseInt(String(p.person_id).replace(/\D/g, ''), 10) % 7 === 0) ? 1.5 : 0;     // a few demo "trainer" rates
    rt2.sheet.appendRow(['PR' + ('00000' + (rt2.rows.length + 1 + n)).slice(-5), p.person_id, base[p.role_id] + extra, dateOf_('2026-01-01'), 'SYSTEM', new Date(), 'Demo starting rate']); n++;
  });
  var dt = table_('venue_docs'), haveDoc = {};
  dt.rows.forEach(function (r) { haveDoc[r[0]] = true; });
  var added = 0;
  venues_().filter(function (v) { return v.lifecycle_stage === 'Active'; }).forEach(function (v) {
    var id = 'D-HS-' + v.venue_id;
    if (!haveDoc[id]) { dt.sheet.appendRow([id, v.venue_id, 'HS', 'v1', 'Health and safety at ' + v.venue_name + ': fire exits, keys and alarms, hazards', 'hs-demo.pdf']); added++; }
    var cid = 'D-COSHH-' + v.venue_id;
    if (!haveDoc[cid]) { dt.sheet.appendRow([cid, v.venue_id, 'COSHH', 'v1', 'COSHH at ' + v.venue_name + ': the products used here and how to use them safely', 'coshh-demo.pdf']); added++; }
  });
  dt.rows.forEach(function (r, i) { if ((!r[5] || String(r[5]).indexOf('docs/') === 0) && /^D-(HS|COSHH)-/.test(r[0])) dt.sheet.getRange(i + 2, 6).setValue(r[2] === 'COSHH' ? 'coshh-demo.pdf' : 'hs-demo.pdf'); });
  Logger.log('Demo rates added: ' + n + '. Documents added: ' + added + '.');
}
