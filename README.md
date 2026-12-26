# Zeitkonten

Persönliche Web-App (PWA) fürs iPhone, um zwei Zeitkonten im Gleichgewicht zu halten:

- **Sanität (einzahlen):** Überstunden und zusätzliche Tage für die Sanität Basel.
- **Ausgleich (abbauen):** Zeit für Privat, SGNOR, SRC, KATAMED und frei definierbare weitere Kategorien.

**Saldo = Sanität − Ausgleich.** Positiv heisst Guthaben (es darf noch abgebaut werden), negativ heisst Rückstand. Ziel: ausgeglichen.

## Funktionen

- Erfassung als **Stunden** (`2:30`, `2,5`, `45m`), **Von–Bis** oder **Tage** (`1`, `0,5`; Umrechnung mit einstellbaren Stunden pro Tag, Standard 8,4 h).
- **Freizeit-Erfassung:** Bei Ausgleich-Kategorien lässt sich «Vom Sanität-Saldo abziehen» ausschalten. Die Zeit wird dann nur in einem Freizeit-Zähler pro Kategorie gezählt, den man unter «Mehr» abschliessen (auf Null stellen) und dort auch wieder öffnen kann.
- **Erfassen per Kategorie-Tipp** in der Übersicht: öffnet «Erfassen» vorausgefüllt; dort lässt sich wahlweise ein **Start/Stopp-Timer** starten (läuft weiter, auch wenn die App geschlossen wird).
- **Übersicht** mit Gesamtsaldo (über 20 h im Plus oder Minus gross in Tagen, dahinter die genauen Stunden), aktuellem Monat und letzten Einträgen.
- **Monats-** und **Jahresansicht** mit Übertrag, Totals pro Kategorie und **PDF-Export** (über das Teilen-Menü in «Dateien» sichern, mailen usw.).
- Kategorien umbenennen, einfärben, ausblenden, neue hinzufügen und sortieren (manuell oder alphabetisch); Anfangssaldo/Übertrag.
- **Abschluss-Sicherung:** Beim ersten Öffnen nach einem Monats- bzw. Jahreswechsel bietet die Übersicht die fertige Sicherung sowie Monats- und Jahres-PDF an (ein Tipp öffnet das Teilen-Menü). Eine Web-App kann auf dem iPhone nicht im Hintergrund speichern, daher dieser halbautomatische Weg.
- **Datensicherung** als JSON (Export/Wiederherstellen) und CSV-Export für Excel.
- Funktioniert offline; keine Server, kein Konto, keine Tracker.

## Daten

Alle Daten liegen ausschliesslich lokal im Speicher der App auf dem Gerät (`localStorage`). Es wird nichts übertragen. Deshalb regelmässig unter **Mehr → Sichern** eine Sicherung in iCloud Drive oder auf die Synology legen; die App erinnert nach 30 Tagen daran.

## Aufs iPhone

1. Die App muss über HTTPS erreichbar sein (z.B. GitHub Pages: *Settings → Pages → Deploy from branch → `main` / root*).
2. Die URL in **Safari** öffnen → Teilen-Symbol → **Zum Home-Bildschirm**.
3. Ab jetzt über das Icon starten. Daten der Home-Bildschirm-App sind getrennt von Safari.

## Entwicklung

Reines HTML/CSS/JavaScript ohne Build-Schritt. Lokal testen:

```sh
python3 -m http.server 8000
```

Bei Änderungen an Dateien die Cache-Version in `sw.js` erhöhen, damit installierte Apps das Update laden.

### Automatische Tests

```sh
npm install
npx playwright install chromium   # einmalig
npm test
```

Die Tests (`tests/app.spec.js`) öffnen die App in iPhone-Grösse und prüfen Rechnen, Erfassen, Timer, Freizeit, Kategorien, Monat/Jahr mit PDF, Sicherung, Abschluss-Karte und die Übernahme alter Daten. Auf GitHub laufen sie bei jedem Pull Request automatisch (Chromium und WebKit/Safari-Engine); erst bei grünem Häkchen mergen. Neue Funktionen bekommen immer passende Tests.

PDF-Erzeugung: [jsPDF](https://github.com/parallax/jsPDF) und [jsPDF-AutoTable](https://github.com/simonbengtsson/jsPDF-AutoTable) (MIT, in `vendor/`).
