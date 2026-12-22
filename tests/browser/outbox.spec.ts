import { expect, type Page, test } from '@playwright/test';

const part = (page: Page, id: string) => page.locator(`[data-hmm] [data-id="${id}"]`);

test.beforeEach(async ({ request }) => {
	await request.delete('/__reports');
});

/** Mounts the panel on the bare page with a server that is down until `window.up` is true. */
async function start(page: Page, options = '{}') {
	await page.goto('/bare.html');
	await page.evaluate((extra) => {
		const w = window as any;
		w.sent = [];
		w.hmm.init({
			projectKey: 'offline',
			transport: async (envelope: unknown) => {
				if (!w.up) throw new w.hmm.SendError('down', true, { status: 503 });
				w.sent.push(envelope);
			},
			...JSON.parse(extra),
		});
	}, options);
}

async function sendComment(page: Page, comment: string) {
	await part(page, 'launcher').click();
	await part(page, 'comment').fill(comment);
	await part(page, 'review').click();
	await part(page, 'send').click();
}

/** A PNG of noise, so that it does not compress. */
const noise = (page: Page) =>
	page.evaluate(async () => {
		const canvas = document.createElement('canvas');
		canvas.width = canvas.height = 760;
		const context = canvas.getContext('2d') as CanvasRenderingContext2D;
		const image = context.createImageData(760, 760);
		for (let i = 0; i < image.data.length; i += 65_536)
			crypto.getRandomValues(image.data.subarray(i, i + 65_536));
		for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
		context.putImageData(image, 0, 0);
		return canvas.toDataURL('image/png').split(',')[1] as string;
	});

test('a saved report with a large image leaves localStorage alone and is sent after a reload', async ({
	page,
}) => {
	await start(page);
	const image = await noise(page);
	expect(image.length).toBeGreaterThan(2_000_000);
	await part(page, 'launcher').click();
	await part(page, 'upload')
		.locator('input[type="file"]')
		.setInputFiles({
			name: 'big.png',
			mimeType: 'image/png',
			buffer: Buffer.from(image, 'base64'),
		});
	await expect(page.locator('[data-hmm] [data-item]')).toHaveCount(1);
	await part(page, 'comment').fill('with a picture');
	await part(page, 'review').click();
	await part(page, 'send').click();
	await expect(part(page, 'result')).toContainText('Saved for later');
	expect(await page.evaluate(() => JSON.stringify({ ...localStorage }).length)).toBeLessThan(1000);

	await start(page);
	await expect(part(page, 'launcher-count')).toHaveText('1');
	await page.evaluate(() => {
		(window as any).up = true;
		dispatchEvent(new Event('online'));
	});
	await expect(part(page, 'launcher-count')).toHaveCount(0);
	const sent = await page.evaluate(() =>
		(window as any).sent.map((e: any) => [e.comment, e.attachments[0].data.length]),
	);
	expect(sent).toEqual([['with a picture', expect.any(Number)]]);
	expect(sent[0][1]).toBeGreaterThan(1_000_000);
});

test('another tab shows what waits, and stops showing it once it is sent', async ({ context }) => {
	const [one, two] = [await context.newPage(), await context.newPage()];
	await start(one);
	await start(two);
	await sendComment(one, 'from the first tab');
	await expect(part(two, 'launcher-count')).toHaveText('1');
	await one.evaluate(() => {
		(window as any).up = true;
		dispatchEvent(new Event('online'));
	});
	await expect(part(two, 'launcher-count')).toHaveCount(0);
});

for (const [name, options, prepare] of [
	[
		'without IndexedDB',
		'{}',
		() => Object.defineProperty(window, 'indexedDB', { value: undefined }),
	],
	['with outbox: false', '{"outbox":false}', () => {}],
] as const) {
	test(`${name} a report that cannot be sent stays in the panel`, async ({ page }) => {
		await page.addInitScript(prepare);
		await start(page, options);
		await sendComment(page, 'keep me here');
		await expect(part(page, 'error')).toHaveText('Sending failed. Please try again.');
		await expect(part(page, 'launcher-count')).toHaveCount(0);
		await part(page, 'back').click();
		await expect(part(page, 'comment')).toHaveValue('keep me here');
		expect(await page.evaluate(() => Object.keys(localStorage))).toEqual([]);
		if (options !== '{}') expect(await page.evaluate(() => indexedDB.databases())).toEqual([]);
	});
}

test('labels can be functions that receive their value', async ({ page }) => {
	await start(page);
	await page.evaluate(() => {
		const w = window as any;
		w.hmm.init({
			projectKey: 'offline',
			transport: async () => {
				throw new w.hmm.SendError('down', true, { status: 503 });
			},
			labels: {
				launcher: () => 'Avis',
				pendingCount: ({ n }: { n: number }) => (n === 1 ? 'un retour attend' : `${n} attendent`),
			},
		});
	});
	await expect(part(page, 'launcher')).toContainText('Avis');
	await sendComment(page, 'compte');
	await expect(part(page, 'launcher')).toHaveAttribute('title', /\(un retour attend\)/);
});
