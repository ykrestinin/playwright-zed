import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  // One text snapshot for every platform and project, so the committed one works everywhere.
  snapshotPathTemplate: '{testDir}/{testFilePath}-snapshots/{arg}{ext}',
  reporter: [['list'], ['html', { open: 'never' }]],
  projects: [
    { name: 'chromium', use: { browserName: 'chromium' } },
    // Feature 005: a second project that also runs on Chromium, so CI installs no extra browser.
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
});
