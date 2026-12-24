import { defineConfig } from '@playwright/test';

/** Its own port per run, so that parts of the suite can run side by side. */
const origin = `http://localhost:${process.env.HMM_TEST_PORT ?? 4188}`;

export default defineConfig({
	forbidOnly: !!process.env.CI,
	retries: process.env.CI ? 1 : 0,
	reporter: process.env.CI ? 'github' : 'list',
	expect: { timeout: 10000 },
	workers: 1,
	projects: [
		{ name: 'unit', testDir: 'tests/unit', testMatch: '**/*.test.ts' },
		{
			name: 'browser',
			testDir: 'tests/browser',
			testMatch: '**/*.spec.ts',
			use: {
				browserName: 'chromium',
				viewport: { width: 1280, height: 800 },
				baseURL: origin,
			},
		},
	],
	webServer: {
		command: `node demo/serve.mjs ${new URL(origin).port}`,
		url: `${origin}/`,
		reuseExistingServer: !process.env.CI,
	},
});
