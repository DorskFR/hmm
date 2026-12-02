import { devices, expect, type Locator, type Page, test } from '@playwright/test';

const { defaultBrowserType: _, ...pixel } = devices['Pixel 7'];
test.use(pixel);

const part = (page: Page, id: string) => page.locator(`[data-hmm] [data-id="${id}"]`);
const open = (page: Page, launcher: object) =>
	page.goto(`/launchers.html?launcher=${encodeURIComponent(JSON.stringify(launcher))}`);
const rect = async (locator: Locator) => {
	const box = await locator.boundingBox();
	if (!box) throw new Error('not visible');
	return { top: box.y, bottom: box.y + box.height, height: box.height };
};

type Screen = { keyboard?: number; offsetTop?: number; scale?: number };

test.beforeEach(async ({ page }) => {
	await page.addInitScript(() => {
		const state = { keyboard: 0, offsetTop: 0, scale: 1 };
		const vv = new EventTarget();
		Object.defineProperties(vv, {
			width: { get: () => innerWidth / state.scale },
			height: { get: () => (innerHeight - state.keyboard) / state.scale },
			offsetLeft: { get: () => 0 },
			offsetTop: { get: () => state.offsetTop },
			scale: { get: () => state.scale },
		});
		Object.defineProperty(window, 'visualViewport', { value: vv, configurable: true });
		Object.assign(window, {
			screenAs: (next: Partial<typeof state>) => {
				Object.assign(state, { keyboard: 0, offsetTop: 0, scale: 1 }, next);
				vv.dispatchEvent(new Event('resize'));
			},
		});
	});
});

const screenAs = (page: Page, next: Screen) =>
	page.evaluate((n) => (window as unknown as { screenAs: (n: Screen) => void }).screenAs(n), next);

async function expectFits(page: Page, top: number, bottom: number) {
	await expect
		.poll(async () => (await rect(part(page, 'panel'))).bottom)
		.toBeLessThanOrEqual(bottom);
	const panel = await rect(part(page, 'panel'));
	expect(panel.top).toBeGreaterThanOrEqual(top);
	for (const id of ['close', 'comment', 'review', 'discard']) {
		const box = await rect(part(page, id));
		expect(box.top, id).toBeGreaterThanOrEqual(panel.top);
		expect(box.bottom, id).toBeLessThanOrEqual(panel.bottom);
	}
	expect((await rect(part(page, 'comment'))).height).toBeGreaterThanOrEqual(60);
}

test('the panel fits above the soft keyboard and keeps the textarea usable', async ({ page }) => {
	await open(page, { form: 'edge', side: 'right', align: 'center' });
	await part(page, 'launcher').click();
	await expect(part(page, 'comment')).toBeFocused();
	const height = page.viewportSize()?.height ?? 0;
	const full = (await rect(part(page, 'panel'))).height;

	await screenAs(page, { keyboard: 340 });
	await expectFits(page, 0, height - 340);
	await expect(part(page, 'comment')).toBeFocused();

	await screenAs(page, { keyboard: 0 });
	await expect.poll(async () => (await rect(part(page, 'panel'))).height).toBe(full);
});

test('the panel follows a visual viewport scrolled down by the keyboard', async ({ page }) => {
	await open(page, { form: 'floating', anchor: 'bottom-right' });
	await part(page, 'launcher').click();
	await screenAs(page, { keyboard: 380, offsetTop: 200 });
	const height = page.viewportSize()?.height ?? 0;
	await expectFits(page, 200, 200 + height - 380);
});

test('pinch zoom keeps the panel on the layout viewport', async ({ page }) => {
	await open(page, { form: 'floating', anchor: 'bottom-right' });
	await part(page, 'launcher').click();
	const before = await rect(part(page, 'panel'));
	await screenAs(page, { scale: 2, offsetTop: 100 });
	await page.evaluate(() => new Promise(requestAnimationFrame));
	await page.evaluate(() => new Promise(requestAnimationFrame));
	expect(await rect(part(page, 'panel'))).toEqual(before);
});
