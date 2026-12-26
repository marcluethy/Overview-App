// Automatische Tests der Zeitkonten-App.
// Jeder Test startet mit leerem Speicher (oder mit vorgegebenen Daten) in iPhone-Grösse.
const { test, expect } = require('@playwright/test');
const fs = require('fs');
const path = require('path');

const V1_DATEN = fs.readFileSync(path.join(__dirname, 'fixtures', 'v1.0-daten.json'), 'utf8');
const KEY = 'zeitkonten.v1';

// ---------- Hilfsfunktionen ----------
async function openApp(page, { data, now } = {}) {
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  page.on('dialog', (d) => d.accept());
  if (now) await page.clock.install({ time: new Date(now) });
  if (data) {
    await page.addInitScript(([k, d]) => { if (!localStorage.getItem(k)) localStorage.setItem(k, d); }, [KEY, data]);
  }
  await page.goto('/');
  await expect(page.locator('#view-title')).toHaveText('Übersicht');
  return errors;
}
const state = (page) => page.evaluate(() => JSON.parse(JSON.stringify(window.__zeitkonten.state)));
const saldoMin = (page) => page.evaluate(() => window.__zeitkonten.totalBalance());
const tab = (page, view) => page.click(`.tabbar [data-view=${view}]`);
async function startTimer(page, cat) {
  await page.click(`[data-pick=${cat}]`);
  await page.click('#timer-start');
  await expect(page.locator('#timer-stop')).toBeVisible();
}

async function addEntry(page, { cat, date = '2026-12-03', hours, days, range, note, deduct }) {
  await tab(page, 'add');
  await page.selectOption('select[name=cat]', cat);
  await page.fill('input[name=date]', date);
  if (hours !== undefined) { await page.click('[data-mode=hours]'); await page.fill('input[name=hours]', hours); }
  if (days !== undefined) { await page.click('[data-mode=days]'); await page.fill('input[name=days]', days); }
  if (range) {
    await page.click('[data-mode=range]');
    await page.fill('input[name=from]', range[0]);
    await page.fill('input[name=to]', range[1]);
  }
  if (deduct !== undefined) {
    const sw = page.locator('input[name=deduct]');
    if ((await sw.isChecked()) !== deduct) await sw.click();
  }
  if (note) await page.fill('textarea[name=note]', note);
  await page.click('button[type=submit]');
}

async function download(page, selector) {
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click(selector)]);
  const file = await dl.path();
  return { name: dl.suggestedFilename(), bytes: fs.readFileSync(file) };
}

// ---------- Rechnen ----------
test('Eingaben für Stunden werden richtig verstanden', async ({ page }) => {
  await openApp(page);
  const r = await page.evaluate(() => {
    const z = window.__zeitkonten;
    return {
      parse: ['2:30', '2.5', '2,5', '45m', '1h15', '0:05', '8', 'x', '', '2:3x'].map(z.parseHours),
      fmt: [0, 5, 150, -150, 1439].map((m) => z.fmtH(m, true)),
      range: [z.rangeMinutes('18:00', '20:15'), z.rangeMinutes('22:00', '06:00'), z.rangeMinutes('10:00', '10:00')],
    };
  });
  expect(r.parse).toEqual([150, 150, 150, 45, 75, 5, 480, NaN, NaN, NaN]);
  expect(r.fmt).toEqual(['±0:00', '+0:05', '+2:30', '−2:30', '+23:59']);
  expect(r.range).toEqual([135, 480, NaN]); // über Mitternacht = 8 h, gleiche Zeit = ungültig
});

test('Saldo: Sanität minus Ausgleich, Tage mit Stunden pro Tag', async ({ page }) => {
  const errors = await openApp(page);
  await addEntry(page, { cat: 'san', days: '1' });            // +8:24
  await addEntry(page, { cat: 'san', hours: '2:30' });        // +2:30
  await addEntry(page, { cat: 'sgnor', range: ['18:00', '20:15'] }); // −2:15
  await addEntry(page, { cat: 'privat', days: '0,5' });       // −4:12
  expect(await saldoMin(page)).toBe(504 + 150 - 135 - 252);
  await tab(page, 'home');
  await expect(page.locator('.saldo-big')).toHaveText('+4:27 h');

  // Stunden pro Tag ändern wirkt nur auf neue Tage-Einträge
  await tab(page, 'settings');
  await page.fill('#hpd', '10');
  await page.click('#save-settings');
  await addEntry(page, { cat: 'san', days: '1' });
  expect(await saldoMin(page)).toBe(267 + 600);
  expect(errors).toEqual([]);
});

test('Übersicht: Saldo über 20 h steht gross in Tagen, bis und mit 20 h in Stunden', async ({ page }) => {
  const errors = await openApp(page);
  const gross = page.locator('.saldo-big');
  const klein = page.locator('.saldo-big + .muted');
  const setSaldo = async (min) => {
    await page.evaluate(([k, m]) => {
      const s = JSON.parse(JSON.stringify(window.__zeitkonten.state));
      s.settings.startBalanceMin = m;
      localStorage.setItem(k, JSON.stringify(s));
    }, [KEY, min]);
    await page.reload();
  };

  await setSaldo(1200);
  await expect(gross).toHaveText('+20:00 h');
  await expect(klein).toContainText('Guthaben ≈ 2.4 Tage à 8,4 h');

  await setSaldo(1475);
  await expect(gross).toHaveText('+2.9 Tage +24:35 h');
  await expect(gross).toHaveClass(/pos/);
  await expect(klein).toContainText('Guthaben bei 8,4 h pro Tag');

  await setSaldo(-1200);
  await expect(gross).toHaveText('−20:00 h');

  await setSaldo(-1475);
  await expect(gross).toHaveText('−2.9 Tage −24:35 h');
  await expect(gross).toHaveClass(/neg/);
  await expect(klein).toContainText('Rückstand bei 8,4 h pro Tag');

  // Sehr hoher Saldo darf die Seite nicht verbreitern
  await setSaldo(60000);
  await expect(gross).toContainText('+1000:00 h');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  expect(errors).toEqual([]);
});

test('Ungültige Eingaben werden nicht gespeichert', async ({ page }) => {
  await openApp(page);
  await addEntry(page, { cat: 'san', hours: 'abc' });
  await expect(page.locator('#toast')).toContainText('gültige Dauer');
  await addEntry(page, { cat: 'san', hours: '0' });
  expect((await state(page)).entries).toHaveLength(0);
});

// ---------- Bearbeiten ----------
test('Eintrag bearbeiten, duplizieren und löschen', async ({ page }) => {
  const errors = await openApp(page);
  await addEntry(page, { cat: 'src', hours: '3', note: 'Kurs' });
  await tab(page, 'home');
  await page.click('[data-edit]');
  await expect(page.locator('#view-title')).toHaveText('Eintrag bearbeiten');
  await page.fill('input[name=hours]', '1:45');
  await page.click('button[type=submit]');
  let s = await state(page);
  expect(s.entries).toHaveLength(1);
  expect(s.entries[0].min).toBe(105);
  expect(s.entries[0].note).toBe('Kurs');

  await page.click('[data-edit]');
  await page.click('#dup');
  await page.click('button[type=submit]');
  expect((await state(page)).entries).toHaveLength(2);

  await tab(page, 'month');
  await page.locator('[data-edit]').first().click();
  await page.click('#del');
  expect((await state(page)).entries).toHaveLength(1);
  expect(errors).toEqual([]);
});

// ---------- Timer ----------
test('Timer: starten, übersteht Neuladen, stoppen erzeugt Eintrag', async ({ page }) => {
  const errors = await openApp(page, { now: '2026-12-05T14:00:00' });
  await startTimer(page, 'sgnor');
  await expect(page.locator('#timer-stop')).toBeVisible();
  await page.clock.fastForward('01:30:00');
  await page.reload(); // App geschlossen und wieder geöffnet
  await expect(page.locator('#timer-stop')).toBeVisible();
  await expect(page.locator('#timer-clock')).toContainText('1:30');
  await page.click('#timer-stop');
  await expect(page.locator('#view-title')).toHaveText('Erfassen');
  await expect(page.locator('input[name=from]')).toHaveValue('14:00');
  await page.click('button[type=submit]');
  const s = await state(page);
  expect(s.timer).toBeNull();
  expect(s.entries).toHaveLength(1);
  expect(s.entries[0]).toMatchObject({ cat: 'sgnor', date: '2026-12-05', min: 90 });
  expect(await saldoMin(page)).toBe(-90);
  expect(errors).toEqual([]);
});

test('Timer: kurzer Lauf zählt 1 Minute, nicht 24 Stunden', async ({ page }) => {
  await openApp(page, { now: '2026-12-05T14:00:00' });
  await startTimer(page, 'src');
  await page.clock.fastForward('00:00:20');
  await page.click('#timer-stop');
  await page.click('button[type=submit]');
  expect((await state(page)).entries[0].min).toBe(1);
});

test('Kategorie antippen öffnet Erfassen vorausgefüllt, kein «+ Neu» mehr', async ({ page }) => {
  const errors = await openApp(page);
  await expect(page.locator('#new-entry')).toHaveCount(0);
  await expect(page.locator('#pick-card h2')).toHaveText('Erfassen');
  await page.click('[data-pick=src]');
  await expect(page.locator('#view-title')).toHaveText('Erfassen');
  await expect(page.locator('select[name=cat]')).toHaveValue('src');
  await expect(page.locator('input[name=deduct]')).toBeChecked();
  await page.fill('input[name=hours]', '2');
  await page.click('button[type=submit]');
  const s = await state(page);
  expect(s.entries[0]).toMatchObject({ cat: 'src', min: 120 });
  expect(s.timer).toBeNull();
  // Sanität: kein Saldo-Schalter
  await page.click('[data-pick=san]');
  await expect(page.locator('select[name=cat]')).toHaveValue('san');
  await expect(page.locator('input[name=deduct]')).toHaveCount(0);
  // Schalter-Vorgabe «aus» wird pro Kategorie gemerkt
  await tab(page, 'home');
  await page.click('[data-pick=sgnor]');
  await page.locator('input[name=deduct]').click();
  await page.fill('input[name=hours]', '1');
  await page.click('button[type=submit]');
  await page.click('[data-pick=sgnor]');
  await expect(page.locator('input[name=deduct]')).not.toBeChecked();
  expect(errors).toEqual([]);
});

test('Timer aus Erfassen: übernimmt Kategorie, Saldo-Schalter und Notiz', async ({ page }) => {
  const errors = await openApp(page, { now: '2026-12-05T14:00:00' });
  await page.click('[data-pick=sgnor]');
  await page.locator('input[name=deduct]').click(); // aus = Freizeit
  await page.fill('textarea[name=note]', 'Sitzung');
  await page.click('#timer-start');
  await expect(page.locator('#view-title')).toHaveText('Übersicht');
  await expect(page.locator('#timer-stop')).toBeVisible();
  await expect(page.locator('#pick-card')).toBeVisible();
  // Während der Timer läuft: kein zweiter Timer, Erfassen geht trotzdem
  await page.click('[data-pick=src]');
  await expect(page.locator('#timer-start')).toHaveCount(0);
  await tab(page, 'home');
  await page.clock.fastForward('00:45:00');
  await page.click('#timer-stop');
  await expect(page.locator('select[name=cat]')).toHaveValue('sgnor');
  await expect(page.locator('input[name=deduct]')).not.toBeChecked();
  await expect(page.locator('textarea[name=note]')).toHaveValue('Sitzung');
  await expect(page.locator('#timer-start')).toHaveCount(0);
  await page.click('button[type=submit]');
  const s = await state(page);
  expect(s.entries[0]).toMatchObject({ cat: 'sgnor', min: 45, free: true, note: 'Sitzung' });
  expect(await saldoMin(page)).toBe(0);
  expect(errors).toEqual([]);
});

test('Beim Bearbeiten gibt es keinen Timer-Knopf', async ({ page }) => {
  await openApp(page);
  await addEntry(page, { cat: 'src', hours: '1' });
  await page.locator('[data-edit]').first().click();
  await expect(page.locator('#view-title')).toHaveText('Eintrag bearbeiten');
  await expect(page.locator('#timer-start')).toHaveCount(0);
});

// ---------- Freizeit ----------
test('Freizeit: zählt nicht im Saldo, Schalter wird gemerkt, Abschliessen und Rückgängig unter «Mehr»', async ({ page }) => {
  const errors = await openApp(page);
  await addEntry(page, { cat: 'san', hours: '5' });
  await addEntry(page, { cat: 'sgnor', hours: '3', deduct: false });
  expect(await saldoMin(page)).toBe(300);

  // Schalter merkt sich «aus» für SGNOR, SRC bleibt «ein»
  await tab(page, 'add');
  await page.selectOption('select[name=cat]', 'sgnor');
  await expect(page.locator('input[name=deduct]')).not.toBeChecked();
  await page.selectOption('select[name=cat]', 'src');
  await expect(page.locator('input[name=deduct]')).toBeChecked();
  await page.selectOption('select[name=cat]', 'san');
  await expect(page.locator('input[name=deduct]')).toHaveCount(0); // bei Sanität kein Schalter

  await addEntry(page, { cat: 'sgnor', hours: '1:15', date: '2026-12-04' });
  expect(await page.evaluate(() => window.__zeitkonten.openFree())).toEqual({ sgnor: 255 });

  // Übersicht zeigt Zähler, aber keinen Abschliessen-Knopf
  await tab(page, 'home');
  await expect(page.locator('.list .num.free').first()).toBeVisible();
  await expect(page.locator('[data-close]')).toHaveCount(0);

  await tab(page, 'settings');
  await page.click('[data-close=sgnor]');
  expect(await page.evaluate(() => window.__zeitkonten.openFree())).toEqual({});
  expect((await state(page)).closures).toHaveLength(1);
  expect(await saldoMin(page)).toBe(300); // Saldo unverändert

  await page.click('[data-undo]');
  expect(await page.evaluate(() => window.__zeitkonten.openFree())).toEqual({ sgnor: 255 });
  expect((await state(page)).closures).toHaveLength(0);

  // Freizeit-Eintrag auf «abziehen» umstellen wirkt sofort auf den Saldo
  await tab(page, 'month');
  await page.locator('[data-edit]').first().click();
  await page.locator('input[name=deduct]').click();
  await page.click('button[type=submit]');
  expect(await saldoMin(page)).toBeLessThan(300);
  expect(errors).toEqual([]);
});

// ---------- Kategorien ----------
test('Kategorien: hinzufügen, umbenennen, sortieren, ausblenden', async ({ page }) => {
  const errors = await openApp(page);
  const chips = () => page.$$eval('[data-pick]', (els) => els.map((e) => e.textContent.trim()));
  await tab(page, 'settings');
  await page.fill('#nc-name', 'Alpha Projekt');
  await page.click('#nc-add');
  await page.locator('[data-name=privat]').fill('Zuhause');
  await page.locator('[data-name=privat]').dispatchEvent('change');

  await page.click('[data-move=katamed][data-dir="-1"]');
  await tab(page, 'home');
  expect(await chips()).toEqual(['Sanität Basel', 'Zuhause', 'SGNOR', 'KATAMED', 'SRC', 'Alpha Projekt']);

  await tab(page, 'settings');
  await page.click('[data-sort=alpha]');
  await expect(page.locator('[data-move]')).toHaveCount(0);
  await tab(page, 'home');
  expect(await chips()).toEqual(['Sanität Basel', 'Alpha Projekt', 'KATAMED', 'SGNOR', 'SRC', 'Zuhause']);
  await tab(page, 'add');
  const opts = await page.$$eval('select[name=cat] option', (els) => els.map((e) => e.textContent));
  expect(opts).toEqual(['Sanität Basel', 'Alpha Projekt', 'KATAMED', 'SGNOR', 'SRC', 'Zuhause']);

  // Benutzte Kategorie wird nur ausgeblendet, Einträge bleiben
  await addEntry(page, { cat: 'src', hours: '1' });
  await tab(page, 'settings');
  await page.click('[data-arch=src]');
  await tab(page, 'home');
  expect(await chips()).not.toContain('SRC');
  expect((await state(page)).entries).toHaveLength(1);
  expect(errors).toEqual([]);
});

// ---------- Ansichten & PDF ----------
test('Monat und Jahr: Übertrag, Summen und PDF', async ({ page }) => {
  const errors = await openApp(page, { data: V1_DATEN, now: '2026-12-05T12:00:00' });
  await tab(page, 'month');
  await expect(page.locator('.stat .v').nth(2)).toHaveText('+7:08'); // Saldo Dezember
  await page.click('#prev'); // November
  await expect(page.locator('.nav-period .p')).toHaveText(/November/);
  await page.click('#next');
  await expect(page.locator('.nav-period .p')).toHaveText(/Dezember/);

  const m = await download(page, '#pdf');
  expect(m.name).toMatch(/^Zeitkonten_\d{4}-\d{2}\.pdf$/);
  expect(m.bytes.subarray(0, 5).toString()).toBe('%PDF-');
  expect(m.bytes.length).toBeGreaterThan(3000);

  await tab(page, 'year');
  const total = page.locator('table.t').first().locator('tfoot td');
  await expect(total).toHaveText(['Total', '10:54', '10:58', '−0:04', '−0:04']);
  const y = await download(page, '#pdf');
  expect(y.name).toMatch(/^Zeitkonten_\d{4}\.pdf$/);
  expect(y.bytes.subarray(0, 5).toString()).toBe('%PDF-');
  expect(errors).toEqual([]);
});

// ---------- Daten ----------
test('Daten aus Version 1.0 werden korrekt übernommen', async ({ page }) => {
  const errors = await openApp(page, { data: V1_DATEN });
  const s = await state(page);
  expect(s.entries).toHaveLength(7);
  expect(s.closures).toEqual([]);
  expect(await saldoMin(page)).toBe(-4);
  await expect(page.locator('.saldo-big')).toHaveText('−0:04 h');
  for (const v of ['add', 'month', 'year', 'settings', 'home']) await tab(page, v);
  expect(errors).toEqual([]);
});

test('Sicherung exportieren und wiederherstellen', async ({ page }) => {
  const errors = await openApp(page);
  await addEntry(page, { cat: 'san', hours: '4' });
  await addEntry(page, { cat: 'katamed', hours: '1', deduct: false });
  await tab(page, 'settings');
  const backup = await download(page, '#exp');
  expect(backup.name).toMatch(/^zeitkonten-sicherung-.*\.json$/);
  const parsed = JSON.parse(backup.bytes.toString());
  expect(parsed.entries).toHaveLength(2);
  expect((await state(page)).settings.lastBackup).toBeTruthy();

  // alles löschen und wiederherstellen
  await page.click('#reset');
  expect((await state(page)).entries).toHaveLength(0);
  await page.setInputFiles('#imp-file', { name: 'b.json', mimeType: 'application/json', buffer: backup.bytes });
  await expect.poll(async () => (await state(page)).entries.length).toBe(2);
  expect(await saldoMin(page)).toBe(240);

  const csv = await download(page, '#csv');
  expect(csv.bytes.toString()).toContain('Freizeit (nicht abgezogen)');
  expect(errors).toEqual([]);
});

test('Ungültige Sicherungsdatei wird abgelehnt', async ({ page }) => {
  await openApp(page, { data: V1_DATEN });
  await tab(page, 'settings');
  await page.setInputFiles('#imp-file', { name: 'x.json', mimeType: 'application/json', buffer: Buffer.from('{"foo":1}') });
  await expect(page.locator('#toast')).toContainText('keine gültige Sicherung');
  expect((await state(page)).entries).toHaveLength(7);
});

// ---------- Monats-/Jahresabschluss ----------
test.describe('Abschluss-Karte', () => {
  const withDone = (done) => { const d = JSON.parse(V1_DATEN); d.settings.periodDone = done; return JSON.stringify(d); };

  test('erscheint nicht beim ersten Start und nicht mitten im Monat', async ({ page }) => {
    await openApp(page, { data: V1_DATEN, now: '2026-12-05T12:00:00' });
    await expect(page.locator('.card.period')).toHaveCount(0);
    expect((await state(page)).settings.periodDone).toBe('2026-11');
  });

  test('Monatswechsel: Karte mit Sicherung und Monats-PDF', async ({ page }) => {
    await openApp(page, { data: withDone('2027-02'), now: '2027-04-01T09:00:00' });
    await expect(page.locator('.card.period h2')).toHaveText(/Monatsabschluss März 2027/);
    await expect(page.locator('#pb-year')).toHaveCount(0);
    const b = await download(page, '#pb-json');
    expect(b.name).toBe('zeitkonten-sicherung-2027-03.json');
    await expect(page.locator('.card.period')).toContainText('Sicherung gespeichert');
    const pdf = await download(page, '#pb-month');
    expect(pdf.name).toBe('Zeitkonten_2027-03.pdf');
    await page.click('#pb-done');
    await expect(page.locator('.card.period')).toHaveCount(0);
    expect((await state(page)).settings.periodDone).toBe('2027-03');
  });

  test('Jahreswechsel: zusätzlich Jahres-PDF', async ({ page }) => {
    await openApp(page, { data: withDone('2026-11'), now: '2027-01-03T09:00:00' });
    await expect(page.locator('.card.period h2')).toHaveText(/Jahresabschluss 2026/);
    const pdf = await download(page, '#pb-year');
    expect(pdf.name).toBe('Zeitkonten_2026.pdf');
    const b = await download(page, '#pb-json');
    expect(b.name).toBe('zeitkonten-sicherung-jahr-2026.json');
  });
});

// ---------- Offline-Dateien ----------
test('Alle Dateien für den Offline-Betrieb sind vorhanden', async ({ request }) => {
  const sw = fs.readFileSync(path.join(__dirname, '..', 'sw.js'), 'utf8');
  const list = sw.match(/const ASSETS = \[([\s\S]*?)\];/)[1].match(/'([^']+)'/g).map((s) => s.slice(1, -1));
  expect(list.length).toBeGreaterThan(5);
  for (const f of list) {
    const res = await request.get(f);
    expect(res.status(), f).toBe(200);
  }
});
