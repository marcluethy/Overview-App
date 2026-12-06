// Automatische Tests der Zeitkonten-App (npm test)
const { defineConfig, devices } = require('@playwright/test');

const PORT = 4173;
const projects = [
  // iPhone-Grösse im Chromium-Browser (läuft überall)
  { name: 'iphone-chromium', use: { ...devices['iPhone 13'], browserName: 'chromium' } },
];
// In GitHub zusätzlich mit WebKit, der Browser-Engine von Safari auf dem iPhone
if (process.env.CI) projects.push({ name: 'iphone-webkit', use: { ...devices['iPhone 13'] } });

module.exports = defineConfig({
  testDir: 'tests',
  fullyParallel: true,
  retries: 0,
  reporter: process.env.CI ? [['list'], ['github']] : 'list',
  use: {
    baseURL: `http://localhost:${PORT}/`,
    acceptDownloads: true,
    trace: 'off',
    serviceWorkers: 'block', // Cache des Service Workers darf Tests nicht verfälschen
  },
  webServer: {
    command: `python3 -m http.server ${PORT}`,
    url: `http://localhost:${PORT}/`,
    reuseExistingServer: !process.env.CI,
    stdout: 'ignore',
    stderr: 'ignore',
  },
  projects,
});
