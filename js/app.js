/* Zeitkonten – persönliche Stundenübersicht
 * Alle Daten bleiben lokal auf dem Gerät (localStorage).
 * Saldo = Sanität (eingezahlt) − Ausgleich (abgebaut).
 */
(() => {
  'use strict';

  const STORE_KEY = 'zeitkonten.v1';
  const APP_VERSION = '1.5.0';
  const SALDO_TAGE_AB_MIN = 20 * 60; // Saldo über 20 h: gross in Tagen anzeigen
  const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
  const MONTHS_SHORT = ['Jan', 'Feb', 'Mär', 'Apr', 'Mai', 'Jun', 'Jul', 'Aug', 'Sep', 'Okt', 'Nov', 'Dez'];
  const WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  const SIDE_LABEL = { plus: 'Sanität (Einzahlung)', minus: 'Ausgleich (Abbau)' };

  // ---------- Daten ----------
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

  function defaultState() {
    return {
      version: 1,
      settings: { hoursPerDay: 8.4, startBalanceMin: 0, lastBackup: null },
      categories: [
        { id: 'san', name: 'Sanität Basel', side: 'plus', color: '#0f766e', archived: false },
        { id: 'privat', name: 'Privat', side: 'minus', color: '#64748b', archived: false },
        { id: 'sgnor', name: 'SGNOR', side: 'minus', color: '#7c3aed', archived: false },
        { id: 'src', name: 'SRC', side: 'minus', color: '#dc2626', archived: false },
        { id: 'katamed', name: 'KATAMED', side: 'minus', color: '#d97706', archived: false },
      ],
      entries: [],
      closures: [], // Abschlüsse der Freizeit-Zähler
      timer: null,
    };
  }

  function load() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (!raw) return defaultState();
      const s = JSON.parse(raw);
      const d = defaultState();
      return {
        ...d, ...s,
        settings: { ...d.settings, ...(s.settings || {}) },
        categories: Array.isArray(s.categories) ? s.categories : d.categories,
        entries: Array.isArray(s.entries) ? s.entries : [],
        closures: Array.isArray(s.closures) ? s.closures : [],
      };
    } catch (e) {
      console.error(e);
      return defaultState();
    }
  }

  let state = load();
  function save() { localStorage.setItem(STORE_KEY, JSON.stringify(state)); }

  // Speicher als "dauerhaft" anfragen, damit der Browser nichts löscht
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});

  const cat = (id) => state.categories.find(c => c.id === id) || { id, name: '(gelöscht)', side: 'minus', color: '#999' };
  // Freizeit-Einträge (free) werden nur gezählt und nicht vom Saldo abgezogen
  const signed = (e) => (e.free ? 0 : cat(e.cat).side === 'plus' ? e.min : -e.min);

  // ---------- Formatierung ----------
  const pad = (n) => String(n).padStart(2, '0');
  function fmtH(min, withSign = false) {
    const neg = min < 0;
    const a = Math.round(Math.abs(min));
    const s = `${Math.floor(a / 60)}:${pad(a % 60)}`;
    if (withSign) return (neg ? '−' : a === 0 ? '±' : '+') + s;
    return (neg ? '−' : '') + s;
  }
  function fmtDays(min) {
    const d = min / 60 / state.settings.hoursPerDay;
    return ((Math.round(d * 10) / 10) || 0).toLocaleString('de-CH', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  }
  const todayISO = () => toISO(new Date());
  function toISO(d) { return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; }
  function fmtDate(iso, withWeekday = true) {
    const [y, m, d] = iso.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return (withWeekday ? WEEKDAYS[dt.getDay()] + ', ' : '') + `${pad(d)}.${pad(m)}.${y}`;
  }
  const fmtTime = (ms) => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cls = (min) => (min > 0 ? 'pos' : min < 0 ? 'neg' : '');

  /** "2:30", "2.5", "2,5", "45m", "1h 15" → Minuten */
  function parseHours(str) {
    if (str == null) return NaN;
    let s = String(str).trim().toLowerCase().replace(/\s+/g, '');
    if (!s) return NaN;
    let m;
    if ((m = s.match(/^(\d+):(\d{1,2})$/))) return +m[1] * 60 + +m[2];
    if ((m = s.match(/^(\d+)h(\d{1,2})?m?$/))) return +m[1] * 60 + (+m[2] || 0);
    if ((m = s.match(/^(\d+)m(in)?$/))) return +m[1];
    s = s.replace(',', '.').replace(/h$/, '');
    const n = parseFloat(s);
    return /^\d*\.?\d+$/.test(s) ? Math.round(n * 60) : NaN;
  }
  function parseNum(str) {
    const s = String(str ?? '').trim().replace(',', '.');
    return /^-?\d*\.?\d+$/.test(s) ? parseFloat(s) : NaN;
  }
  const minToInput = (min) => fmtH(min);

  // ---------- Berechnungen ----------
  const inMonth = (e, y, m) => e.date.startsWith(`${y}-${pad(m + 1)}-`);
  const inYear = (e, y) => e.date.startsWith(`${y}-`);

  function sums(entries) {
    let plus = 0, minus = 0, free = 0;
    const byCat = {}, freeByCat = {};
    for (const e of entries) {
      if (e.free) { free += e.min; freeByCat[e.cat] = (freeByCat[e.cat] || 0) + e.min; continue; }
      const c = cat(e.cat);
      if (c.side === 'plus') plus += e.min; else minus += e.min;
      byCat[e.cat] = (byCat[e.cat] || 0) + e.min;
    }
    return { plus, minus, saldo: plus - minus, byCat, free, freeByCat };
  }
  const balanceBefore = (iso) => state.settings.startBalanceMin +
    state.entries.filter(e => e.date < iso).reduce((a, e) => a + signed(e), 0);
  const totalBalance = () => state.settings.startBalanceMin + state.entries.reduce((a, e) => a + signed(e), 0);
  const sortedEntries = (list) => [...list].sort((a, b) => (b.date.localeCompare(a.date)) || ((b.start || 0) - (a.start || 0)) || (b.created || 0) - (a.created || 0));
  // Offener Freizeit-Zähler pro Kategorie (seit dem letzten Abschluss)
  const openFree = () => {
    const r = {};
    for (const e of state.entries) if (e.free && !e.closed) r[e.cat] = (r[e.cat] || 0) + e.min;
    return r;
  };
  // Reihenfolge der Kategorien: manuell (Reihenfolge im Array) oder alphabetisch
  const sortedCats = () => state.settings.catSort === 'alpha'
    ? [...state.categories].sort((a, b) => a.name.localeCompare(b.name, 'de-CH', { sensitivity: 'base' }))
    : state.categories;
  const activeCats = (side) => sortedCats().filter(c => !c.archived && (!side || c.side === side));

  // ---------- UI-Grundgerüst ----------
  const $view = document.getElementById('view');
  const $title = document.getElementById('view-title');
  const ui = {
    view: 'home',
    month: { y: new Date().getFullYear(), m: new Date().getMonth() },
    year: new Date().getFullYear(),
    form: null, // aktuelles Formular (neu/bearbeiten)
  };

  function toast(msg) {
    const t = document.getElementById('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => t.classList.remove('show'), 2200);
  }

  const TITLES = { home: 'Übersicht', add: 'Erfassen', month: 'Monat', year: 'Jahr', settings: 'Mehr' };
  function go(view) {
    ui.view = view;
    if (view === 'add' && !ui.form) ui.form = newForm();
    document.querySelectorAll('.tabbar button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
    render();
    window.scrollTo(0, 0);
  }
  document.querySelectorAll('.tabbar button').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.view === 'add') ui.form = newForm();
    go(b.dataset.view);
  }));

  function render() {
    $title.textContent = ui.form && ui.form.id && ui.view === 'add' ? 'Eintrag bearbeiten' : TITLES[ui.view];
    const r = { home: renderHome, add: renderForm, month: renderMonth, year: renderYear, settings: renderSettings }[ui.view];
    $view.innerHTML = r();
    bind[ui.view] && bind[ui.view]();
  }

  function entryLi(e, showDate = true) {
    const c = cat(e.cat);
    const v = signed(e);
    const time = e.start && e.end ? ` · ${fmtTime(e.start)}–${fmtTime(e.end)}` : '';
    const unit = e.days ? ` · ${String(e.days).replace('.', ',')} ${e.days == 1 ? 'Tag' : 'Tage'}` : '';
    return `<li class="tap" data-edit="${e.id}">
      <span class="dot" style="background:${esc(c.color)}"></span>
      <div class="grow">
        <div class="t">${esc(c.name)}${e.free ? ' <span class="sidetag free">Freizeit</span>' : ''}</div>
        <div class="s">${showDate ? fmtDate(e.date) : ''}${time}${unit}${e.note ? ' · ' + esc(e.note) : ''}</div>
      </div>
      ${e.free ? `<span class="num free">${fmtH(e.min)}</span>` : `<span class="num ${cls(v)}">${fmtH(v, true)}</span>`}
    </li>`;
  }
  function bindEditLinks() {
    $view.querySelectorAll('[data-edit]').forEach(li => li.addEventListener('click', () => {
      const e = state.entries.find(x => x.id === li.dataset.edit);
      if (e) { ui.form = formFromEntry(e); go('add'); }
    }));
  }

  // ---------- Übersicht ----------
  function renderHome() {
    const now = new Date();
    const y = now.getFullYear(), m = now.getMonth();
    const total = totalBalance();
    const big = Math.abs(total) > SALDO_TAGE_AB_MIN; // grosse Zeile in Tagen statt Stunden
    const ys = sums(state.entries.filter(e => inYear(e, y)));
    const ms = sums(state.entries.filter(e => inMonth(e, y, m)));
    const maxPM = Math.max(ys.plus + ys.minus, 1);
    const recent = sortedEntries(state.entries).slice(0, 6);
    const backupWarn = backupWarning();

    return `
      ${periodCard()}
      ${backupWarn}
      <section class="card">
        <h2>Saldo gesamt</h2>
        ${big ? `<div class="saldo-big ${cls(total)}"><span>${total > 0 ? '+' : '−'}${fmtDays(Math.abs(total))} <small>Tage</small></span> <span class="saldo-h">${fmtH(total, true)} h</span></div>`
          : `<div class="saldo-big ${cls(total)}">${fmtH(total, true)} h</div>`}
        <div class="muted small">${total >= 0 ? 'Guthaben' : 'Rückstand'} ${big ? 'bei' : `≈ ${fmtDays(Math.abs(total))} Tage à`} ${String(state.settings.hoursPerDay).replace('.', ',')} h${big ? ' pro Tag' : ''}
          · ${total > 0 ? 'Du kannst noch abbauen.' : total < 0 ? 'Sanität ist im Minus – einzahlen.' : 'Ausgeglichen.'}</div>
        <div class="balance">
          <div class="muted small" style="margin-bottom:4px">${y}: eingezahlt vs. abgebaut</div>
          <div class="balance-bar"><div class="p" style="width:${ys.plus / maxPM * 100}%"></div><div class="m" style="width:${ys.minus / maxPM * 100}%"></div></div>
          <div class="legend"><span class="pos num">Sanität ${fmtH(ys.plus)}</span><span class="neg num">Ausgleich ${fmtH(ys.minus)}</span></div>
        </div>
      </section>

      ${state.timer ? `<section class="card" id="timer-card">${renderTimerCard()}</section>` : ''}
      <section class="card" id="pick-card">${renderPickCard()}</section>

      <section class="card">
        <h2>${MONTHS[m]} ${y}</h2>
        <div class="stats3">
          <div class="stat"><div class="l">Sanität</div><div class="v pos">${fmtH(ms.plus)}</div></div>
          <div class="stat"><div class="l">Ausgleich</div><div class="v neg">${fmtH(ms.minus)}</div></div>
          <div class="stat"><div class="l">Saldo</div><div class="v ${cls(ms.saldo)}">${fmtH(ms.saldo, true)}</div></div>
        </div>
      </section>

      ${renderFreeCard()}

      <section class="card">
        <h2>Letzte Einträge</h2>
        ${recent.length ? `<ul class="list">${recent.map(e => entryLi(e)).join('')}</ul>`
          : `<div class="empty">Noch keine Einträge.<br>Starte den Timer oder erfasse Stunden/Tage.</div>`}
      </section>`;
  }

  function renderFreeCard() {
    const open = openFree();
    const cats = sortedCats().filter(c => open[c.id]);
    if (!cats.length) return '';
    return `<section class="card"><h2>Freizeit-Zähler (nicht abgezogen)</h2>
      <ul class="list">${cats.map(c => `<li>
        <span class="dot" style="background:${esc(c.color)}"></span>
        <div class="grow"><div class="t">${esc(c.name)}</div>
          <div class="s">${fmtDays(open[c.id])} Tage · seit ${lastClosureText(c.id)}</div></div>
        <span class="num free">${fmtH(open[c.id])}</span>
      </li>`).join('')}</ul>
      <div class="small muted" style="margin-top:6px">Abschliessen (auf Null stellen) unter «Mehr».</div></section>`;
  }
  function lastClosureText(catId) {
    const cl = state.closures.filter(x => x.cat === catId).sort((a, b) => b.at - a.at)[0];
    return cl ? 'Abschluss ' + fmtDate(toISO(new Date(cl.at)), false) : 'Beginn';
  }
  function closeFree(catId) {
    const c = cat(catId);
    const list = state.entries.filter(e => e.free && !e.closed && e.cat === catId);
    const min = list.reduce((a, e) => a + e.min, 0);
    if (!list.length) return;
    if (!confirm(`Freizeit-Zähler «${c.name}» mit ${fmtH(min)} h abschliessen und auf Null stellen?\n\nDie Einträge bleiben in Monats-/Jahresansicht erhalten.`)) return;
    const id = uid();
    list.forEach(e => { e.closed = id; });
    state.closures.push({ id, cat: catId, at: Date.now(), min, count: list.length });
    save(); render(); toast(`${c.name}: ${fmtH(min)} h abgeschlossen`);
  }

  function renderTimerCard() {
    const t = state.timer;
    if (t) {
      const c = cat(t.cat);
      return `<h2>Timer läuft</h2>
        <div class="timer-run">
          <span class="pulse"></span>
          <div class="grow">
            <div class="timer-clock" id="timer-clock">${elapsedStr(t.start)}</div>
            <div class="small muted"><span class="dot" style="background:${esc(c.color)}"></span> ${esc(c.name)} · seit ${fmtTime(t.start)}${new Date(t.start).toDateString() !== new Date().toDateString() ? ' (' + fmtDate(toISO(new Date(t.start)), false) + ')' : ''}</div>
          </div>
        </div>
        <div class="grid2" style="margin-top:12px">
          <button class="btn secondary" id="timer-cancel">Verwerfen</button>
          <button class="btn stop" id="timer-stop">■ Stopp</button>
        </div>`;
    }
    return '';
  }
  // Kategorie antippen öffnet «Erfassen» mit dieser Kategorie (Timer dort startbar)
  function renderPickCard() {
    const chip = (c) => `<button class="chip" data-pick="${c.id}"><span class="dot" style="background:${esc(c.color)}"></span>${esc(c.name)}</button>`;
    return `<h2>Erfassen</h2>
      <div class="small muted" style="margin-bottom:6px">Sanität (einzahlen)</div>
      <div class="chips">${activeCats('plus').map(chip).join('')}</div>
      <div class="small muted" style="margin:10px 0 6px">Ausgleich (abbauen)</div>
      <div class="chips">${activeCats('minus').map(chip).join('')}</div>`;
  }
  function elapsedStr(start) {
    const s = Math.max(0, Math.floor((Date.now() - start) / 1000));
    return `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`;
  }
  setInterval(() => {
    const el = document.getElementById('timer-clock');
    if (el && state.timer) el.textContent = elapsedStr(state.timer.start);
  }, 1000);

  const bind = {};
  bind.home = () => {
    bindEditLinks();
    $view.querySelectorAll('[data-pick]').forEach(b => b.addEventListener('click', () => {
      ui.form = { ...newForm(), cat: b.dataset.pick }; go('add');
    }));
    bindBackupWarning();
    bindPeriodCard();
    bindTimer();
  };
  function bindTimer() {
    const stop = document.getElementById('timer-stop');
    stop && stop.addEventListener('click', () => {
      const t = state.timer;
      const end = Date.now();
      const min = Math.max(1, Math.round((end - t.start) / 60000));
      ui.form = { ...newForm(), cat: t.cat, free: t.free, note: t.note || '', date: toISO(new Date(t.start)), mode: 'range',
        from: fmtTime(t.start), to: fmtTime(end), hours: minToInput(min), fromTimer: true, start: t.start, end, timerMin: min };
      state.timer = null; save();
      toast('Timer gestoppt – bitte prüfen und speichern');
      go('add');
    });
    const cancel = document.getElementById('timer-cancel');
    cancel && cancel.addEventListener('click', () => {
      if (confirm('Laufenden Timer verwerfen?')) { state.timer = null; save(); render(); }
    });
  }

  // ---------- Erfassen / Bearbeiten ----------
  function newForm() {
    const last = sortedEntries(state.entries)[0];
    return { id: null, date: todayISO(), cat: (last && !cat(last.cat).archived ? last.cat : (activeCats()[0] || {}).id),
      mode: 'hours', hours: '', days: '1', from: '', to: '', note: '' };
  }
  function formFromEntry(e) {
    const f = { id: e.id, date: e.date, cat: e.cat, free: !!e.free, note: e.note || '', hours: minToInput(e.min), days: e.days ? String(e.days) : '1', from: '', to: '' };
    if (e.days) f.mode = 'days';
    else if (e.start && e.end) { f.mode = 'range'; f.from = fmtTime(e.start); f.to = fmtTime(e.end); }
    else f.mode = 'hours';
    return f;
  }
  function rangeMinutes(from, to) {
    const p = (s) => { const m = /^(\d{1,2}):(\d{2})$/.exec(s || ''); return m ? +m[1] * 60 + +m[2] : NaN; };
    const a = p(from), b = p(to);
    if (isNaN(a) || isNaN(b)) return NaN;
    let d = b - a; if (d < 0) d += 24 * 60; // über Mitternacht
    return d === 0 ? NaN : d;
  }

  function renderForm() {
    const f = ui.form;
    const opts = (side) => sortedCats().filter(c => c.side === side && (!c.archived || c.id === f.cat))
      .map(c => `<option value="${c.id}" ${c.id === f.cat ? 'selected' : ''}>${esc(c.name)}</option>`).join('');
    const seg = (k, l) => `<button type="button" data-mode="${k}" class="${f.mode === k ? 'on' : ''}">${l}</button>`;
    const side = cat(f.cat).side;
    if (f.free === undefined) f.free = side === 'minus' && !!cat(f.cat).lastFree;
    if (side === 'plus') f.free = false;
    return `
      <form class="card" id="entry-form" autocomplete="off">
        ${f.fromTimer ? '<div class="warn">Zeit vom Timer übernommen. Bei Bedarf anpassen und speichern.</div>' : ''}
        <label class="f"><span>Konto / Kategorie</span>
          <select name="cat">
            <optgroup label="Sanität – einzahlen">${opts('plus')}</optgroup>
            <optgroup label="Ausgleich – abbauen">${opts('minus')}</optgroup>
          </select>
        </label>
        ${side === 'minus' ? `
          <label class="switch-row">
            <span class="grow"><b>Vom Sanität-Saldo abziehen</b><br>
              <span class="small muted">${f.free ? 'Aus: wird nur im Freizeit-Zähler gezählt.' : 'Ein: baut das Guthaben bei der Sanität ab.'}</span></span>
            <input type="checkbox" name="deduct" class="switch" ${f.free ? '' : 'checked'}>
          </label>` : ''}
        <div class="hint">Wird ${side === 'plus' ? '<b class="pos">dem Saldo gutgeschrieben</b>' : f.free ? '<b class="free">nur gezählt (Freizeit), nicht abgezogen</b>' : '<b class="neg">vom Saldo abgezogen</b>'}.</div>
        ${!f.id && !f.fromTimer ? (state.timer
          ? `<div class="hint">Timer läuft bereits (${esc(cat(state.timer.cat).name)}).</div>`
          : `<button type="button" class="btn secondary block" id="timer-start">▶ Timer starten</button>`) : ''}
        <label class="f"><span>Datum</span><input type="date" name="date" value="${esc(f.date)}" required></label>
        <div class="seg">${seg('hours', 'Stunden')}${seg('range', 'Von – Bis')}${seg('days', 'Tage')}</div>
        ${f.mode === 'hours' ? `
          <label class="f"><span>Dauer (z.B. 2:30 oder 2,5)</span>
            <input name="hours" inputmode="decimal" placeholder="h:mm" value="${esc(f.hours)}"></label>` : ''}
        ${f.mode === 'range' ? `
          <div class="grid2">
            <label class="f"><span>Von</span><input type="time" name="from" value="${esc(f.from)}"></label>
            <label class="f"><span>Bis</span><input type="time" name="to" value="${esc(f.to)}"></label>
          </div>` : ''}
        ${f.mode === 'days' ? `
          <label class="f"><span>Anzahl Tage (z.B. 1 oder 0,5)</span>
            <input name="days" inputmode="decimal" value="${esc(f.days)}"></label>` : ''}
        <div class="hint" id="calc"></div>
        <label class="f"><span>Notiz (optional)</span><textarea name="note" placeholder="z.B. Sitzung, Einsatz, Projekt …">${esc(f.note)}</textarea></label>
        <button class="btn block" type="submit">${f.id ? 'Änderungen speichern' : 'Speichern'}</button>
        ${f.id ? `<div class="grid2" style="margin-top:10px">
            <button type="button" class="btn secondary" id="dup">Duplizieren</button>
            <button type="button" class="btn danger" id="del">Löschen</button></div>` : ''}
      </form>`;
  }
  function readForm() {
    const fm = document.getElementById('entry-form');
    const fd = new FormData(fm);
    const f = ui.form;
    for (const k of ['cat', 'date', 'hours', 'from', 'to', 'days', 'note']) if (fd.has(k)) f[k] = fd.get(k);
    const d = fm.querySelector('[name=deduct]');
    if (d) f.free = !d.checked;
    return f;
  }
  function formMinutes(f) {
    if (f.mode === 'hours') return parseHours(f.hours);
    if (f.mode === 'range') {
      // Timer: exakte Minuten verwenden, solange Von/Bis nicht verändert wurden
      if (f.fromTimer && f.from === fmtTime(f.start) && f.to === fmtTime(f.end)) return f.timerMin;
      return rangeMinutes(f.from, f.to);
    }
    const d = parseNum(f.days);
    return isNaN(d) ? NaN : Math.round(d * state.settings.hoursPerDay * 60);
  }
  bind.add = () => {
    const fm = document.getElementById('entry-form');
    const calc = document.getElementById('calc');
    const update = () => {
      const f = readForm();
      const min = formMinutes(f);
      calc.textContent = isNaN(min) || min <= 0 ? '' : `= ${fmtH(min)} h${f.mode !== 'days' ? ` (≈ ${fmtDays(min)} Tage)` : ''}`;
    };
    fm.addEventListener('input', update);
    fm.querySelector('[name=cat]').addEventListener('change', () => { readForm(); ui.form.free = undefined; render(); });
    const sw = fm.querySelector('[name=deduct]');
    sw && sw.addEventListener('change', () => { readForm(); render(); });
    update();
    fm.querySelectorAll('[data-mode]').forEach(b => b.addEventListener('click', () => {
      const f = readForm();
      const min = formMinutes(f);
      if (!isNaN(min) && min > 0 && b.dataset.mode === 'hours') f.hours = minToInput(min);
      f.mode = b.dataset.mode; render();
    }));
    fm.addEventListener('submit', (ev) => {
      ev.preventDefault();
      const f = readForm();
      const min = formMinutes(f);
      if (!f.date) return toast('Bitte Datum wählen');
      if (isNaN(min) || min <= 0) return toast('Bitte eine gültige Dauer eingeben');
      const existing = f.id && state.entries.find(e => e.id === f.id);
      const e = existing || { id: uid(), created: Date.now() };
      e.date = f.date; e.cat = f.cat; e.min = min; e.note = (f.note || '').trim();
      e.days = f.mode === 'days' ? parseNum(f.days) : undefined;
      if (f.mode === 'range') {
        const [y, mo, d] = f.date.split('-').map(Number);
        const [fh, fmn] = f.from.split(':').map(Number);
        e.start = f.fromTimer && f.from === fmtTime(f.start) ? f.start : new Date(y, mo - 1, d, fh, fmn).getTime();
        e.end = e.start + min * 60000;
      } else { delete e.start; delete e.end; }
      if (e.days === undefined) delete e.days;
      const c = cat(e.cat);
      if (c.side === 'minus' && f.free) { e.free = true; c.lastFree = true; }
      else { delete e.free; delete e.closed; if (c.side === 'minus') c.lastFree = false; }
      if (!existing) state.entries.push(e);
      save();
      toast(existing ? 'Gespeichert' : e.free ? `Freizeit erfasst: ${cat(e.cat).name} ${fmtH(e.min)} h` : `Erfasst: ${cat(e.cat).name} ${fmtH(signed(e), true)} h`);
      const [ey, em] = e.date.split('-').map(Number);
      ui.month = { y: ey, m: em - 1 };
      ui.form = null;
      go(existing ? 'month' : 'home');
    });
    const ts = document.getElementById('timer-start');
    ts && ts.addEventListener('click', () => {
      const f = readForm();
      state.timer = { cat: f.cat, start: Date.now() };
      if (cat(f.cat).side === 'minus') state.timer.free = !!f.free;
      if ((f.note || '').trim()) state.timer.note = f.note.trim();
      save(); ui.form = null; toast(`Timer gestartet: ${cat(f.cat).name}`); go('home');
    });
    const del = document.getElementById('del');
    del && del.addEventListener('click', () => {
      if (!confirm('Eintrag wirklich löschen?')) return;
      state.entries = state.entries.filter(e => e.id !== ui.form.id);
      save(); ui.form = null; toast('Gelöscht'); go('month');
    });
    const dup = document.getElementById('dup');
    dup && dup.addEventListener('click', () => {
      const f = readForm();
      ui.form = { ...f, id: null, date: todayISO() };
      render(); toast('Kopie – Datum prüfen und speichern');
    });
  };

  // ---------- Monat ----------
  function monthData(y, m) {
    const list = state.entries.filter(e => inMonth(e, y, m));
    const first = `${y}-${pad(m + 1)}-01`;
    const before = balanceBefore(first);
    const s = sums(list);
    return { list, s, before, after: before + s.saldo };
  }
  function catTable(s, totals = true) {
    const row = (c, min, tag, label) => `<tr><td><span class="dot" style="background:${esc(c.color)}"></span> ${esc(c.name)}</td>
        <td><span class="sidetag ${tag}">${label}</span></td>
        <td>${fmtH(min)}</td><td class="muted">${fmtDays(min)}</td></tr>`;
    const rows = sortedCats().filter(c => s.byCat[c.id]).map(c => row(c, s.byCat[c.id], c.side, c.side === 'plus' ? '+' : '−')).join('');
    const freeRows = sortedCats().filter(c => s.freeByCat[c.id]).map(c => row(c, s.freeByCat[c.id], 'free', 'Freizeit')).join('');
    if (!rows && !freeRows) return '<div class="empty">Keine Einträge</div>';
    return `<table class="t"><thead><tr><th>Kategorie</th><th></th><th>Std.</th><th>Tage</th></tr></thead><tbody>${rows}</tbody>
      ${totals ? `<tfoot><tr><td>Saldo</td><td></td><td class="${cls(s.saldo)}">${fmtH(s.saldo, true)}</td><td class="muted">${fmtDays(s.saldo)}</td></tr></tfoot>` : ''}</table>
      ${freeRows ? `<div class="small muted" style="margin:14px 0 2px">Freizeit – nur gezählt, nicht abgezogen</div>
        <table class="t"><tbody>${freeRows}</tbody>
        <tfoot><tr><td>Total Freizeit</td><td></td><td class="free">${fmtH(s.free)}</td><td class="muted">${fmtDays(s.free)}</td></tr></tfoot></table>` : ''}`;
  }
  function renderMonth() {
    const { y, m } = ui.month;
    const d = monthData(y, m);
    const byDay = {};
    for (const e of sortedEntries(d.list)) (byDay[e.date] = byDay[e.date] || []).push(e);
    return `
      <div class="nav-period">
        <button class="iconbtn" id="prev">‹</button>
        <div class="p">${MONTHS[m]} ${y}</div>
        <button class="iconbtn" id="next">›</button>
      </div>
      <section class="card">
        <div class="stats3">
          <div class="stat"><div class="l">Sanität</div><div class="v pos">${fmtH(d.s.plus)}</div></div>
          <div class="stat"><div class="l">Ausgleich</div><div class="v neg">${fmtH(d.s.minus)}</div></div>
          <div class="stat"><div class="l">Saldo Monat</div><div class="v ${cls(d.s.saldo)}">${fmtH(d.s.saldo, true)}</div></div>
        </div>
        <div class="row between small" style="margin-top:10px">
          <span class="muted">Übertrag Vormonat <b class="num ${cls(d.before)}">${fmtH(d.before, true)}</b></span>
          <span class="muted">Stand Monatsende <b class="num ${cls(d.after)}">${fmtH(d.after, true)}</b></span>
        </div>
        ${d.s.free ? `<div class="small muted" style="margin-top:6px">Freizeit (nicht abgezogen): <b class="num free">${fmtH(d.s.free)}</b></div>` : ''}
      </section>
      <section class="card"><h2>Nach Kategorie</h2>${catTable(d.s)}</section>
      <section class="card"><h2>Einträge</h2>
        ${Object.keys(byDay).length ? Object.entries(byDay).map(([day, es]) =>
          `<div class="dayhead">${fmtDate(day)}</div><ul class="list">${es.map(e => entryLi(e, false)).join('')}</ul>`).join('')
          : '<div class="empty">Keine Einträge in diesem Monat</div>'}
      </section>
      <button class="btn block" id="pdf">PDF Monatsübersicht</button>`;
  }
  bind.month = () => {
    bindEditLinks();
    document.getElementById('prev').onclick = () => { let { y, m } = ui.month; m--; if (m < 0) { m = 11; y--; } ui.month = { y, m }; render(); };
    document.getElementById('next').onclick = () => { let { y, m } = ui.month; m++; if (m > 11) { m = 0; y++; } ui.month = { y, m }; render(); };
    document.getElementById('pdf').onclick = () => pdfMonth(ui.month.y, ui.month.m);
  };

  // ---------- Jahr ----------
  function yearData(y) {
    const before = balanceBefore(`${y}-01-01`);
    let run = before;
    const months = MONTHS.map((_, m) => {
      const s = sums(state.entries.filter(e => inMonth(e, y, m)));
      run += s.saldo;
      return { m, ...s, cum: run };
    });
    const s = sums(state.entries.filter(e => inYear(e, y)));
    return { before, months, s, after: before + s.saldo };
  }
  function renderYear() {
    const y = ui.year;
    const d = yearData(y);
    const maxAbs = Math.max(1, ...d.months.map(x => Math.max(x.plus, x.minus)));
    return `
      <div class="nav-period">
        <button class="iconbtn" id="prev">‹</button>
        <div class="p">${y}</div>
        <button class="iconbtn" id="next">›</button>
      </div>
      <section class="card">
        <div class="stats3">
          <div class="stat"><div class="l">Sanität</div><div class="v pos">${fmtH(d.s.plus)}</div></div>
          <div class="stat"><div class="l">Ausgleich</div><div class="v neg">${fmtH(d.s.minus)}</div></div>
          <div class="stat"><div class="l">Saldo Jahr</div><div class="v ${cls(d.s.saldo)}">${fmtH(d.s.saldo, true)}</div></div>
        </div>
        <div class="bars" aria-hidden="true">
          ${d.months.map(x => `<div class="col"><div class="axis"></div>
            <div class="up" style="height:${x.plus / maxAbs * 50}%"></div>
            <div class="down" style="height:${x.minus / maxAbs * 50}%"></div></div>`).join('')}
        </div>
        <div class="bars-l">${MONTHS_SHORT.map(s => `<span>${s[0]}</span>`).join('')}</div>
        <div class="row between small" style="margin-top:10px">
          <span class="muted">Übertrag Vorjahr <b class="num ${cls(d.before)}">${fmtH(d.before, true)}</b></span>
          <span class="muted">Stand Jahresende <b class="num ${cls(d.after)}">${fmtH(d.after, true)}</b></span>
        </div>
        ${d.s.free ? `<div class="small muted" style="margin-top:6px">Freizeit (nicht abgezogen): <b class="num free">${fmtH(d.s.free)}</b></div>` : ''}
      </section>
      <section class="card"><h2>Monate</h2>
        <table class="t"><thead><tr><th>Monat</th><th>Sanität</th><th>Ausgl.</th><th>Saldo</th><th>Stand</th></tr></thead>
        <tbody>${d.months.map(x => `<tr class="tap" data-month="${x.m}"><td>${MONTHS_SHORT[x.m]}</td>
          <td class="pos">${x.plus ? fmtH(x.plus) : '–'}</td><td class="neg">${x.minus ? fmtH(x.minus) : '–'}</td>
          <td class="${cls(x.saldo)}">${x.plus || x.minus ? fmtH(x.saldo, true) : '–'}</td>
          <td class="muted">${fmtH(x.cum, true)}</td></tr>`).join('')}</tbody>
        <tfoot><tr><td>Total</td><td class="pos">${fmtH(d.s.plus)}</td><td class="neg">${fmtH(d.s.minus)}</td>
          <td class="${cls(d.s.saldo)}">${fmtH(d.s.saldo, true)}</td><td class="${cls(d.after)}">${fmtH(d.after, true)}</td></tr></tfoot></table>
      </section>
      <section class="card"><h2>Nach Kategorie</h2>${catTable(d.s)}</section>
      <button class="btn block" id="pdf">PDF Jahresübersicht</button>`;
  }
  bind.year = () => {
    document.getElementById('prev').onclick = () => { ui.year--; render(); };
    document.getElementById('next').onclick = () => { ui.year++; render(); };
    document.getElementById('pdf').onclick = () => pdfYear(ui.year);
    $view.querySelectorAll('[data-month]').forEach(tr => tr.addEventListener('click', () => {
      ui.month = { y: ui.year, m: +tr.dataset.month }; go('month');
    }));
  };

  // ---------- Einstellungen ----------
  // ---------- Abschluss-Sicherung Monat/Jahr ----------
  // Eine Web-App kann auf dem iPhone nicht im Hintergrund speichern. Darum wird beim ersten Öffnen
  // nach einem Monats-/Jahreswechsel die fertige Sicherung angeboten (ein Tipp öffnet das Teilen-Menü).
  const ym = (y, m) => `${y}-${pad(m + 1)}`;
  function prevMonth() { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return { y: d.getFullYear(), m: d.getMonth() }; }
  // Beim ersten Start mit dieser Version: bisherige Monate gelten als erledigt
  if (!state.settings.periodDone) { const p = prevMonth(); state.settings.periodDone = ym(p.y, p.m); save(); }
  function periodDue() {
    const p = prevMonth();
    const key = ym(p.y, p.m);
    if (state.settings.periodDone >= key || !state.entries.length) return null;
    const yearEnd = p.m === 11 || state.settings.periodDone < `${p.y}-01`; // Jahreswechsel seit dem letzten Abschluss
    return { ...p, key, yearEnd, year: p.m === 11 ? p.y : p.y - 1 };
  }
  function periodCard() {
    const d = periodDue();
    if (!d) return '';
    return `<section class="card period">
      <h2>${d.yearEnd ? 'Jahresabschluss ' + d.year : 'Monatsabschluss ' + MONTHS[d.m] + ' ' + d.y}</h2>
      <p class="small" style="margin-top:0">${d.yearEnd ? 'Ein neues Jahr hat begonnen.' : 'Ein neuer Monat hat begonnen.'}
        Sichere jetzt die Daten und lege die Übersicht ab (z.B. in «Dateien» → iCloud Drive oder Synology).</p>
      ${state.settings.periodSaved === d.key ? '<div class="small pos" style="text-align:center;margin-bottom:4px">✓ Sicherung gespeichert</div>'
        : '<button class="btn block" id="pb-json">Sicherung speichern</button>'}
      <div class="grid2" style="margin-top:8px">
        <button class="btn secondary small" id="pb-month">PDF ${MONTHS_SHORT[d.m]} ${d.y}</button>
        ${d.yearEnd ? `<button class="btn secondary small" id="pb-year">PDF Jahr ${d.year}</button>` : '<span></span>'}
      </div>
      <button class="btn small secondary block" id="pb-done" style="margin-top:8px;background:none;border:0">Erledigt – ausblenden</button>
    </section>`;
  }
  function markPeriodDone() { const d = periodDue(); if (d) { state.settings.periodDone = d.key; save(); } }
  function bindPeriodCard() {
    const d = periodDue();
    if (!d) return;
    const on = (id, fn) => { const el = document.getElementById(id); el && el.addEventListener('click', fn); };
    on('pb-json', async () => { if (await exportBackup(d.yearEnd ? `jahr-${d.year}` : d.key)) { state.settings.periodSaved = d.key; save(); render(); } });
    on('pb-month', () => pdfMonth(d.y, d.m));
    on('pb-year', () => pdfYear(d.year));
    on('pb-done', () => { markPeriodDone(); render(); });
  }

  function backupWarning() {
    if (!state.entries.length || periodDue()) return '';
    const lb = state.settings.lastBackup;
    const days = lb ? Math.floor((Date.now() - lb) / 86400000) : null;
    if (days !== null && days < 30) return '';
    return `<div class="warn">${lb ? `Letzte Datensicherung vor ${days} Tagen.` : 'Noch keine Datensicherung gemacht.'}
      Die Daten liegen nur auf diesem iPhone. <a href="#" id="go-backup">Jetzt sichern</a></div>`;
  }
  function bindBackupWarning() {
    const a = document.getElementById('go-backup');
    a && a.addEventListener('click', (e) => { e.preventDefault(); exportBackup(); });
  }
  function renderFreeSettings() {
    const open = openFree();
    const cats = sortedCats().filter(c => open[c.id]);
    if (!cats.length && !state.closures.length) return '';
    return `<section class="card"><h2>Freizeit-Zähler abschliessen</h2>
      ${cats.length ? `<ul class="list">${cats.map(c => `<li>
        <span class="dot" style="background:${esc(c.color)}"></span>
        <div class="grow"><div class="t">${esc(c.name)}</div><div class="s">seit ${lastClosureText(c.id)}</div></div>
        <span class="num free">${fmtH(open[c.id])}</span>
        <button class="btn small secondary" data-close="${c.id}">Abschliessen</button></li>`).join('')}</ul>`
        : '<div class="small muted">Keine offenen Freizeit-Zähler.</div>'}
      ${state.closures.length ? `<div class="small muted" style="margin:14px 0 2px">Bisherige Abschlüsse</div>
        <ul class="list">${[...state.closures].sort((a, b) => b.at - a.at).map(cl => `<li>
          <span class="dot" style="background:${esc(cat(cl.cat).color)}"></span>
          <div class="grow"><div class="t">${esc(cat(cl.cat).name)}</div>
            <div class="s">${fmtDate(toISO(new Date(cl.at)))} · ${cl.count} Einträge</div></div>
          <span class="num free">${fmtH(cl.min)}</span>
          <button class="iconbtn" data-undo="${cl.id}" title="Rückgängig">↺</button></li>`).join('')}</ul>
        <div class="small muted" style="margin-top:6px">↺ öffnet einen Abschluss wieder; die Stunden zählen dann wieder im Zähler.</div>` : ''}
    </section>`;
  }

  function renderSettings() {
    const st = state.settings;
    const catRow = (c, i, arr) => `<li>
      <input type="color" value="${esc(c.color)}" data-color="${c.id}" style="width:44px;flex:none">
      <input value="${esc(c.name)}" data-name="${c.id}" class="grow" ${c.archived ? 'style="opacity:.5"' : ''}>
      ${manual ? `<button class="iconbtn narrow" data-move="${c.id}" data-dir="-1" title="Nach oben" ${i === 0 ? 'disabled' : ''}>↑</button>
      <button class="iconbtn narrow" data-move="${c.id}" data-dir="1" title="Nach unten" ${i === arr.length - 1 ? 'disabled' : ''}>↓</button>` : ''}
      <button class="iconbtn" data-arch="${c.id}" title="${c.archived ? 'Reaktivieren' : 'Ausblenden'}">${c.archived ? '↺' : '✕'}</button>
    </li>`;
    const manual = st.catSort !== 'alpha';
    const lb = st.lastBackup ? new Date(st.lastBackup).toLocaleString('de-CH') : 'noch nie';
    return `
      <section class="card"><h2>Grundeinstellungen</h2>
        <label class="f"><span>Stunden pro Tag (für Tage-Erfassung)</span>
          <input id="hpd" inputmode="decimal" value="${String(st.hoursPerDay).replace('.', ',')}"></label>
        <label class="f"><span>Anfangssaldo / Übertrag (h:mm, negativ mit «-»)</span>
          <input id="startbal" inputmode="text" value="${fmtH(st.startBalanceMin).replace('−', '-')}"></label>
        <button class="btn small" id="save-settings">Übernehmen</button>
      </section>

      <section class="card"><h2>Reihenfolge der Kategorien</h2>
        <div class="seg" style="margin-bottom:4px">
          <button type="button" data-sort="manual" class="${manual ? 'on' : ''}">Manuell (↑ ↓)</button>
          <button type="button" data-sort="alpha" class="${manual ? '' : 'on'}">Alphabetisch A–Z</button>
        </div>
        <div class="small muted">Gilt überall: Timer, Erfassen, Monat, Jahr und PDF.</div>
      </section>

      <section class="card"><h2>Sanität – einzahlen</h2>
        <ul class="list">${sortedCats().filter(c => c.side === 'plus').map(catRow).join('')}</ul>
      </section>
      <section class="card"><h2>Ausgleich – abbauen</h2>
        <ul class="list">${sortedCats().filter(c => c.side === 'minus').map(catRow).join('')}</ul>
      </section>
      <section class="card"><h2>Neue Kategorie</h2>
        <label class="f"><span>Name</span><input id="nc-name" placeholder="z.B. Projekt X"></label>
        <div class="grid2">
          <label class="f"><span>Konto</span><select id="nc-side"><option value="minus">Ausgleich (abbauen)</option><option value="plus">Sanität (einzahlen)</option></select></label>
          <label class="f"><span>Farbe</span><input type="color" id="nc-color" value="#2563eb"></label>
        </div>
        <button class="btn small" id="nc-add">Hinzufügen</button>
      </section>

      ${renderFreeSettings()}

      <section class="card"><h2>Datensicherung</h2>
        <p class="small muted" style="margin-top:0">Alle Daten liegen nur lokal auf diesem Gerät. Sichere regelmässig eine Kopie
          (z.B. in «Dateien» → iCloud Drive oder Synology). Letzte Sicherung: <b>${lb}</b></p>
        <div class="grid2">
          <button class="btn" id="exp">Sichern (Export)</button>
          <button class="btn secondary" id="imp">Wiederherstellen</button>
        </div>
        <input type="file" id="imp-file" accept="application/json,.json" hidden>
        <button class="btn small secondary block" id="csv" style="margin-top:10px">Alle Einträge als CSV (Excel)</button>
      </section>

      <section class="card small muted">
        Zeitkonten v${APP_VERSION} · ${state.entries.length} Einträge<br>
        Saldo = Sanität (eingezahlt) − Ausgleich (abgebaut). Ziel: ausgeglichen.
        <div style="margin-top:12px"><button class="btn small danger" id="reset">Alle Daten löschen</button></div>
      </section>`;
  }
  bind.settings = () => {
    document.getElementById('save-settings').onclick = () => {
      const hpd = parseNum(document.getElementById('hpd').value);
      const sbRaw = document.getElementById('startbal').value.trim().replace('−', '-');
      const neg = sbRaw.startsWith('-');
      const sb = sbRaw.replace(/^[-+±]/, '') === '' ? 0 : parseHours(sbRaw.replace(/^[-+±]/, ''));
      if (isNaN(hpd) || hpd <= 0 || hpd > 24) return toast('Stunden pro Tag ungültig');
      if (isNaN(sb)) return toast('Anfangssaldo ungültig');
      state.settings.hoursPerDay = hpd;
      state.settings.startBalanceMin = neg ? -sb : sb;
      save(); render(); toast('Gespeichert');
    };
    $view.querySelectorAll('[data-name]').forEach(inp => inp.addEventListener('change', () => {
      const c = cat(inp.dataset.name); const v = inp.value.trim();
      if (v) { c.name = v; save(); toast('Umbenannt'); } else inp.value = c.name;
    }));
    $view.querySelectorAll('[data-sort]').forEach(b => b.addEventListener('click', () => {
      state.settings.catSort = b.dataset.sort; save(); render();
    }));
    $view.querySelectorAll('[data-move]').forEach(b => b.addEventListener('click', () => {
      const c = cat(b.dataset.move);
      const same = state.categories.filter(x => x.side === c.side);
      const j = same.indexOf(c) + Number(b.dataset.dir);
      if (j < 0 || j >= same.length) return;
      const other = same[j];
      const a = state.categories.indexOf(c), o = state.categories.indexOf(other);
      state.categories[a] = other; state.categories[o] = c;
      save(); render();
    }));
    $view.querySelectorAll('[data-color]').forEach(inp => inp.addEventListener('change', () => {
      cat(inp.dataset.color).color = inp.value; save();
    }));
    $view.querySelectorAll('[data-arch]').forEach(b => b.addEventListener('click', () => {
      const c = cat(b.dataset.arch);
      const used = state.entries.some(e => e.cat === c.id);
      if (!c.archived && !used) {
        if (!confirm(`Kategorie «${c.name}» löschen?`)) return;
        state.categories = state.categories.filter(x => x.id !== c.id);
        toast('Gelöscht');
      } else {
        c.archived = !c.archived;
        toast(c.archived ? 'Ausgeblendet (Einträge bleiben erhalten)' : 'Reaktiviert');
      }
      if (state.timer && state.timer.cat === c.id && !state.categories.includes(c)) state.timer = null;
      save(); render();
    }));
    document.getElementById('nc-add').onclick = () => {
      const name = document.getElementById('nc-name').value.trim();
      if (!name) return toast('Bitte Namen eingeben');
      state.categories.push({ id: uid(), name, side: document.getElementById('nc-side').value,
        color: document.getElementById('nc-color').value, archived: false });
      save(); render(); toast('Kategorie hinzugefügt');
    };
    $view.querySelectorAll('[data-close]').forEach(b => b.addEventListener('click', () => closeFree(b.dataset.close)));
    $view.querySelectorAll('[data-undo]').forEach(b => b.addEventListener('click', () => {
      const cl = state.closures.find(x => x.id === b.dataset.undo);
      if (!cl || !confirm(`Abschluss «${cat(cl.cat).name}» (${fmtH(cl.min)} h) rückgängig machen?`)) return;
      state.entries.forEach(e => { if (e.closed === cl.id) delete e.closed; });
      state.closures = state.closures.filter(x => x !== cl);
      save(); render(); toast('Abschluss rückgängig gemacht');
    }));
    document.getElementById('exp').onclick = exportBackup;
    document.getElementById('csv').onclick = exportCSV;
    const file = document.getElementById('imp-file');
    document.getElementById('imp').onclick = () => file.click();
    file.onchange = async () => {
      const f = file.files[0]; if (!f) return;
      try {
        const data = JSON.parse(await f.text());
        if (!data || !Array.isArray(data.entries) || !Array.isArray(data.categories)) throw new Error('Format');
        if (!confirm(`Sicherung mit ${data.entries.length} Einträgen laden? Die aktuellen Daten werden ersetzt.`)) return;
        localStorage.setItem(STORE_KEY, JSON.stringify(data));
        state = load(); save(); render(); toast('Wiederhergestellt');
      } catch (e) { toast('Datei ist keine gültige Sicherung'); }
      file.value = '';
    };
    document.getElementById('reset').onclick = () => {
      if (!confirm('Wirklich ALLE Einträge und Einstellungen löschen? Das kann nicht rückgängig gemacht werden.')) return;
      if (!confirm('Ganz sicher? Vorher eine Sicherung machen!')) return;
      state = defaultState(); save(); render(); toast('Alle Daten gelöscht');
    };
  };

  // ---------- Dateien teilen / speichern ----------
  async function deliverFile(blob, filename, title) {
    const file = new File([blob], filename, { type: blob.type });
    // iOS: Teilen-Menü → «In Dateien sichern», Mail, AirDrop …
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title }); return true; }
      catch (e) { if (e && e.name === 'AbortError') return false; }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    return true;
  }
  async function exportBackup(label) {
    const data = { ...state, exportedAt: new Date().toISOString(), app: 'zeitkonten', appVersion: APP_VERSION };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const ok = await deliverFile(blob, `zeitkonten-sicherung-${typeof label === 'string' ? label : todayISO()}.json`, 'Zeitkonten Sicherung');
    if (ok) { state.settings.lastBackup = Date.now(); save(); render(); toast('Sicherung erstellt'); }
    return ok;
  }
  function exportCSV() {
    const q = (s) => `"${String(s ?? '').replace(/"/g, '""')}"`;
    const rows = [['Datum', 'Kategorie', 'Konto', 'Stunden', 'Minuten', 'Tage', 'Von', 'Bis', 'Notiz', 'Freizeit (nicht abgezogen)'].join(';')];
    for (const e of sortedEntries(state.entries).reverse()) {
      const c = cat(e.cat);
      rows.push([fmtDate(e.date, false), q(c.name), c.side === 'plus' ? 'Sanität' : 'Ausgleich',
        (signed(e) / 60).toFixed(2).replace('.', ','), signed(e), e.days ? String(e.days).replace('.', ',') : '',
        e.start ? fmtTime(e.start) : '', e.end ? fmtTime(e.end) : '', q(e.note), e.free ? (e.min / 60).toFixed(2).replace('.', ',') : ''].join(';'));
    }
    const blob = new Blob(['﻿' + rows.join('\r\n')], { type: 'text/csv' });
    deliverFile(blob, `zeitkonten-${todayISO()}.csv`, 'Zeitkonten CSV');
  }

  // ---------- PDF ----------
  const hexToRgb = (h) => { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };
  const pdfH = (min, sign) => fmtH(min, sign).replace('−', '-').replace('±', '');
  function newDoc(title, subtitle) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: 'mm', format: 'a4' });
    doc.setFont('helvetica', 'bold'); doc.setFontSize(18);
    doc.text(title, 15, 20);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(100);
    doc.text(subtitle, 15, 27);
    doc.setTextColor(0);
    return doc;
  }
  function autoTable(doc, opts) {
    const base = { theme: 'grid', styles: { fontSize: 9, cellPadding: 1.8 }, headStyles: { fillColor: [15, 23, 42] },
      footStyles: { fillColor: [226, 232, 240], textColor: 20, fontStyle: 'bold' }, margin: { left: 15, right: 15 } };
    const o = { ...base, ...opts };
    const inner = opts.didParseCell;
    o.didParseCell = (c) => {
      const cs = (opts.columnStyles || {})[c.column.index];
      if (cs && cs.halign && c.section !== 'body') c.cell.styles.halign = cs.halign;
      if (inner) inner(c);
    };
    if (typeof doc.autoTable === 'function') doc.autoTable(o);
    else window.jspdf_autotable.autoTable(doc, o);
    return doc.lastAutoTable.finalY;
  }
  function pdfFooter(doc) {
    const n = doc.getNumberOfPages();
    for (let i = 1; i <= n; i++) {
      doc.setPage(i); doc.setFontSize(8); doc.setTextColor(140);
      doc.text(`Erstellt am ${new Date().toLocaleString('de-CH')} · Zeitkonten`, 15, 288);
      doc.text(`Seite ${i}/${n}`, 195, 288, { align: 'right' });
    }
  }
  function summaryBlock(doc, y, items) {
    const w = 180 / items.length;
    items.forEach(([label, val, color], i) => {
      const x = 15 + i * w;
      doc.setDrawColor(226, 232, 240); doc.roundedRect(x, y, w - 3, 16, 2, 2);
      doc.setFontSize(8); doc.setTextColor(100); doc.text(label, x + 3, y + 5.5);
      doc.setFontSize(13); doc.setFont('helvetica', 'bold'); doc.setTextColor(...color); doc.text(val, x + 3, y + 12.5);
      doc.setFont('helvetica', 'normal'); doc.setTextColor(0);
    });
    return y + 22;
  }
  const C_PLUS = [15, 118, 110], C_MINUS = [180, 83, 9], C_TXT = [15, 23, 42], C_FREE = [79, 70, 229];
  const colorFor = (min) => (min > 0 ? C_PLUS : min < 0 ? C_MINUS : C_TXT);
  function catRows(s) {
    return [
      ...sortedCats().filter(c => s.byCat[c.id]).map(c => [c.name, c.side === 'plus' ? 'Sanität (+)' : 'Ausgleich (-)',
        pdfH(s.byCat[c.id]), fmtDays(s.byCat[c.id])]),
      ...sortedCats().filter(c => s.freeByCat[c.id]).map(c => [c.name, 'Freizeit (nicht abgezogen)',
        pdfH(s.freeByCat[c.id]), fmtDays(s.freeByCat[c.id])]),
    ];
  }
  function catTableStyles() {
    return { columnStyles: { 2: { halign: 'right' }, 3: { halign: 'right' } },
      didDrawCell: (d) => {
        if (d.section === 'body' && d.column.index === 0) {
          const c = state.categories.find(x => x.name === d.cell.raw);
          if (c) { d.doc.setFillColor(...hexToRgb(c.color)); d.doc.rect(d.cell.x, d.cell.y, 1.2, d.cell.height, 'F'); }
        }
      } };
  }

  async function pdfMonth(y, m) {
    if (!window.jspdf) return toast('PDF-Modul nicht geladen');
    const d = monthData(y, m);
    const doc = newDoc(`Zeitkonten – ${MONTHS[m]} ${y}`, `Monatsübersicht · Saldo = Sanität (eingezahlt) - Ausgleich (abgebaut) · 1 Tag = ${String(state.settings.hoursPerDay).replace('.', ',')} h`);
    let yy = summaryBlock(doc, 33, [
      ['Übertrag Vormonat', pdfH(d.before, true) + ' h', colorFor(d.before)],
      ['Sanität', pdfH(d.s.plus) + ' h', C_PLUS],
      ['Ausgleich', pdfH(d.s.minus) + ' h', C_MINUS],
      ['Saldo Monat', pdfH(d.s.saldo, true) + ' h', colorFor(d.s.saldo)],
      ['Stand Monatsende', pdfH(d.after, true) + ' h', colorFor(d.after)],
    ]);
    doc.setFontSize(11); doc.setFont('helvetica', 'bold'); doc.text('Nach Kategorie', 15, yy + 2); doc.setFont('helvetica', 'normal');
    yy = autoTable(doc, { startY: yy + 5, head: [['Kategorie', 'Konto', 'Stunden', 'Tage']], body: catRows(d.s),
      foot: [['Saldo', '', pdfH(d.s.saldo, true), fmtDays(d.s.saldo)]], ...catTableStyles() });
    const list = [...d.list].sort((a, b) => a.date.localeCompare(b.date) || (a.start || 0) - (b.start || 0));
    doc.setFontSize(11); doc.setFont('helvetica', 'bold'); doc.text('Einträge', 15, yy + 10); doc.setFont('helvetica', 'normal');
    autoTable(doc, { startY: yy + 13,
      head: [['Datum', 'Kategorie', 'Zeit', 'Notiz', '+/- Std.']],
      body: list.length ? list.map(e => [fmtDate(e.date), cat(e.cat).name,
        e.start && e.end ? `${fmtTime(e.start)}-${fmtTime(e.end)}` : e.days ? `${String(e.days).replace('.', ',')} Tg.` : '',
        e.note || '', e.free ? `(${pdfH(e.min)})` : pdfH(signed(e), true)]) : [['', 'Keine Einträge', '', '', '']],
      columnStyles: { 0: { cellWidth: 26 }, 2: { cellWidth: 22 }, 4: { halign: 'right', cellWidth: 20 } },
      didParseCell: (c) => { if (c.section === 'body' && c.column.index === 4 && c.cell.raw) c.cell.styles.textColor = String(c.cell.raw).startsWith('(') ? C_FREE : String(c.cell.raw).startsWith('-') ? C_MINUS : C_PLUS; },
    });
    if (d.s.free) { const fy = doc.lastAutoTable.finalY + 6; doc.setFontSize(8); doc.setTextColor(100);
      doc.text('Werte in Klammern = Freizeit, nur gezählt und nicht vom Saldo abgezogen.', 15, fy); doc.setTextColor(0); }
    pdfFooter(doc);
    await deliverFile(doc.output('blob'), `Zeitkonten_${y}-${pad(m + 1)}.pdf`, `Zeitkonten ${MONTHS[m]} ${y}`);
  }

  async function pdfYear(y) {
    if (!window.jspdf) return toast('PDF-Modul nicht geladen');
    const d = yearData(y);
    const doc = newDoc(`Zeitkonten – Jahr ${y}`, `Jahresübersicht · Saldo = Sanität (eingezahlt) - Ausgleich (abgebaut) · 1 Tag = ${String(state.settings.hoursPerDay).replace('.', ',')} h`);
    let yy = summaryBlock(doc, 33, [
      ['Übertrag Vorjahr', pdfH(d.before, true) + ' h', colorFor(d.before)],
      ['Sanität', pdfH(d.s.plus) + ' h', C_PLUS],
      ['Ausgleich', pdfH(d.s.minus) + ' h', C_MINUS],
      ['Saldo Jahr', pdfH(d.s.saldo, true) + ' h', colorFor(d.s.saldo)],
      ['Stand Jahresende', pdfH(d.after, true) + ' h', colorFor(d.after)],
    ]);
    doc.setFontSize(11); doc.setFont('helvetica', 'bold'); doc.text('Monate', 15, yy + 2); doc.setFont('helvetica', 'normal');
    yy = autoTable(doc, { startY: yy + 5,
      head: [['Monat', 'Sanität', 'Ausgleich', 'Saldo Monat', 'Stand kumuliert']],
      body: d.months.map(x => [MONTHS[x.m], x.plus ? pdfH(x.plus) : '-', x.minus ? pdfH(x.minus) : '-',
        x.plus || x.minus ? pdfH(x.saldo, true) : '-', pdfH(x.cum, true)]),
      foot: [['Total', pdfH(d.s.plus), pdfH(d.s.minus), pdfH(d.s.saldo, true), pdfH(d.after, true)]],
      columnStyles: { 1: { halign: 'right' }, 2: { halign: 'right' }, 3: { halign: 'right' }, 4: { halign: 'right' } },
      didParseCell: (c) => { if (c.section === 'body' && c.column.index === 3 && c.cell.raw !== '-') c.cell.styles.textColor = String(c.cell.raw).startsWith('-') ? C_MINUS : C_PLUS; },
    });
    // Monats-Kategorien-Matrix
    const used = [
      ...sortedCats().filter(c => d.s.byCat[c.id]).map(c => ({ c, key: 'byCat', p: c.side === 'plus' ? '+ ' : '- ' })),
      ...sortedCats().filter(c => d.s.freeByCat[c.id]).map(c => ({ c, key: 'freeByCat', p: 'F ' })),
    ];
    doc.setFontSize(11); doc.setFont('helvetica', 'bold'); doc.text('Nach Kategorie', 15, yy + 10); doc.setFont('helvetica', 'normal');
    yy = autoTable(doc, { startY: yy + 13, head: [['Kategorie', 'Konto', 'Stunden', 'Tage']], body: catRows(d.s),
      foot: [['Saldo', '', pdfH(d.s.saldo, true), fmtDays(d.s.saldo)]], ...catTableStyles() });
    if (used.length) {
      doc.addPage();
      doc.setFontSize(11); doc.setFont('helvetica', 'bold'); doc.text(`Kategorien pro Monat ${y} (Stunden; + Sanität, - Ausgleich, F Freizeit)`, 15, 20); doc.setFont('helvetica', 'normal');
      autoTable(doc, { startY: 24, styles: { fontSize: 8, cellPadding: 1.5 },
        head: [['Monat', ...used.map(u => u.p + u.c.name)]],
        body: d.months.map(x => [MONTHS_SHORT[x.m], ...used.map(u => x[u.key][u.c.id] ? pdfH(x[u.key][u.c.id]) : '')]),
        foot: [['Total', ...used.map(u => pdfH(d.s[u.key][u.c.id]))]],
        columnStyles: Object.fromEntries(used.map((_, i) => [i + 1, { halign: 'right' }])),
      });
    }
    pdfFooter(doc);
    await deliverFile(doc.output('blob'), `Zeitkonten_${y}.pdf`, `Zeitkonten ${y}`);
  }

  // ---------- Start ----------
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(r => r.update()).catch(() => {});
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { state = load(); if (ui.view !== 'add') render(); } });
  // Für automatische Tests
  window.__zeitkonten = { get state() { return state; }, parseHours, fmtH, fmtDays, totalBalance, sums, openFree, sortedCats, periodDue, rangeMinutes };
  render();
})();
