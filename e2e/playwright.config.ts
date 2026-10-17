import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  timeout: 180_000,
  workers: 1,
  fullyParallel: false,
  reporter: [['list']],
  expect: { timeout: 15_000 },
});
