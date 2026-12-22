import { expect, type Page, test } from '@playwright/test';

const part = (page: Page, id: string) => page.locator(`[data-hmm] [data-id="${id}"]`);
const style = (page: Page, id: string, prop: string) =>
	part(page, id).evaluate((el, p) => getComputedStyle(el).getPropertyValue(p), prop);

test.beforeEach(async ({ request }) => {
	await request.delete('/__reports');
});

test('the standalone script styles the panel, leaves the page alone and sends', async ({
	page,
	request,
}) => {
	await page.goto('/standalone.html');
	await part(page, 'launcher').click();
	await expect(part(page, 'panel')).toBeVisible();

	const host = await page.evaluate(() => ({
		margin: getComputedStyle(document.body).margin,
		scheme: getComputedStyle(document.documentElement).colorScheme,
		font: getComputedStyle(document.body).fontFamily,
	}));
	expect(host).toEqual({
		margin: '8px',
		scheme: 'normal',
		font: expect.not.stringMatching(/Inter/),
	});
	expect(await style(page, 'panel', 'background-color')).not.toBe('rgba(0, 0, 0, 0)');
	expect(await style(page, 'subtitle', 'font-family')).toMatch(/Inter|system-ui|sans-serif/);
	const input = await part(page, 'upload').locator('input[type="file"]').boundingBox();
	expect(input?.width).toBeLessThanOrEqual(1);
	await expect(part(page, 'upload')).toContainText('Add image');

	const dark = await style(page, 'panel', 'background-color');
	await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'solarizedlight'));
	expect(await style(page, 'panel', 'background-color')).not.toBe(dark);

	await page.locator('[data-hmm]').getByLabel('Details').fill('Works without a bundler');
	await part(page, 'review').click();
	await part(page, 'send').click();
	await expect(part(page, 'message')).toHaveText('Your feedback was sent.');

	const reports = await (await request.get('/__reports')).json();
	expect(reports).toHaveLength(1);
	expect(reports[0].comment).toBe('Works without a bundler');
	expect(reports[0].context).toEqual({ page: 'standalone' });
});

for (const [file, styles] of [
	['csp-nonce', 2],
	['csp-linked', 0],
] as const) {
	test(`${file}: the standalone panel is styled and works under a strict CSP`, async ({
		page,
		request,
	}) => {
		await page.addInitScript(() => {
			const w = window as any;
			w.violations = [];
			document.addEventListener('securitypolicyviolation', (e) =>
				w.violations.push(
					`${e.effectiveDirective} ${e.blockedURI} ${e.sourceFile}:${e.lineNumber}`,
				),
			);
		});
		await page.goto(`/${file}.html`);
		await expect(page.locator('style[data-hmm-styles]')).toHaveCount(styles);
		await part(page, 'launcher').click();
		const frame = page.locator('[data-hmm] div:has(> [data-id="panel"])');
		await expect(frame).toHaveCSS('position', 'fixed');
		expect(await style(page, 'panel', 'background-color')).not.toBe('rgba(0, 0, 0, 0)');

		await part(page, 'pick').click();
		await expect(part(page, 'glass')).toBeVisible();
		const copy = await page.locator('#copy').boundingBox();
		await page.mouse.click((copy?.x ?? 0) + 5, (copy?.y ?? 0) + 5);
		await expect(page.locator('[data-hmm] [data-item]')).toHaveCount(1);
		await part(page, 'review').click();
		await part(page, 'send').click();
		await expect(part(page, 'message')).toHaveText('Your feedback was sent.');
		const reports = await (await request.get('/__reports')).json();
		expect(reports[0].attachments).toHaveLength(1);
		expect(await page.evaluate(() => (window as any).violations)).toEqual([]);
	});
}
