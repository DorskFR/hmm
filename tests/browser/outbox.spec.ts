import { expect, type Page, type Route, test } from '@playwright/test';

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

/** The panel against a real URL; `answer` decides what the server does. */
async function serve(page: Page, answer: (route: Route) => Promise<void> | void) {
	await page.unroute('https://hmm.test/v1/reports');
	await page.route('https://hmm.test/v1/reports', answer);
}
const open = async (page: Page) => {
	await page.goto('/bare.html');
	await page.evaluate(() =>
		(window as any).hmm.init({ projectKey: 'outage', endpoint: 'https://hmm.test' }),
	);
};
const cors = { 'access-control-allow-origin': '*' };
const reply = (status: number, body: object) => (route: Route) =>
	route.fulfill({ status, json: body, headers: cors });

async function addPicture(page: Page, bytes: Buffer) {
	await part(page, 'upload')
		.locator('input[type="file"]')
		.setInputFiles({ name: 'big.png', mimeType: 'image/png', buffer: bytes });
	await expect(page.locator('[data-hmm] [data-item]')).toHaveCount(1);
}

for (const [name, down] of [
	['answering 500', reply(500, { error: 'internal error' })],
	['not reachable', (route: Route) => route.abort('connectionrefused')],
	[
		'replaced by a web page',
		(route: Route) =>
			route.fulfill({
				status: 200,
				body: '<h1>Back soon</h1>',
				contentType: 'text/html',
				headers: cors,
			}),
	],
	['refusing', reply(403, { error: 'unknown project' })],
] as const) {
	test(`a report with a picture outlives two hours of a server ${name}`, async ({ page }) => {
		await page.clock.install();
		let tries = 0;
		await serve(page, async (route) => {
			tries++;
			await down(route);
		});
		await open(page);
		const picture = Buffer.from(await noise(page), 'base64');
		await part(page, 'launcher').click();
		await addPicture(page, picture);
		await part(page, 'comment').fill('the server is away');
		await part(page, 'review').click();
		await part(page, 'send').click();
		await expect(part(page, 'result')).toContainText(name === 'refusing' ? 'Not sent' : 'Saved');

		for (let quarter = 0; quarter < 8; quarter++) {
			const before = tries;
			await part(page, 'launcher-count').waitFor({ state: 'attached' });
			await page.clock.runFor(15 * 60_000);
			if (name !== 'refusing') await expect.poll(() => tries).toBeGreaterThan(before);
			if (quarter === 3) await open(page);
		}
		await expect(part(page, 'launcher-count')).toHaveText('1');

		const received: any[] = [];
		await serve(page, async (route) => {
			const report = route.request().postDataJSON();
			received.push(report);
			await reply(202, { id: report.id })(route);
		});
		await page.evaluate(() => dispatchEvent(new Event('online')));
		await expect(part(page, 'launcher-count')).toHaveCount(0);
		expect(received.map((r) => r.comment)).toEqual(['the server is away']);
		expect(received[0].attachments[0].data.length).toBeGreaterThan(1_000_000);
	});
}

test('a reload while the report is being sent loses nothing and leaves no second draft', async ({
	page,
}) => {
	await page.clock.install();
	const ids: string[] = [];
	await serve(page, (route) => void ids.push(route.request().postDataJSON().id));
	await open(page);
	await sendComment(page, 'reload in the middle');
	await expect.poll(() => ids.length).toBe(1);

	await serve(page, async (route) => {
		const report = route.request().postDataJSON();
		ids.push(report.id);
		await reply(202, { id: report.id })(route);
	});
	await open(page);
	await expect(part(page, 'launcher-count')).toHaveText('1');
	await part(page, 'launcher').click();
	await expect(part(page, 'comment')).toHaveValue('');
	await page.clock.runFor(5 * 60_000);
	await expect(part(page, 'launcher-count')).toHaveCount(0);
	expect(ids).toEqual([ids[0], ids[0]]);
});

test('with a full device the panel says so and keeps the words and the picture', async ({
	page,
	context,
}) => {
	await serve(page, reply(503, { error: 'storage unavailable' }));
	await open(page);
	const picture = Buffer.from(await noise(page), 'base64');
	const devtools = await context.newCDPSession(page);
	const quota = (quotaSize?: number) =>
		devtools.send('Storage.overrideQuotaForOrigin', {
			origin: new URL(page.url()).origin,
			quotaSize,
		});
	await quota(500_000);
	await part(page, 'launcher').click();
	await addPicture(page, picture);
	await part(page, 'comment').fill('no room for me');
	await part(page, 'review').click();
	await part(page, 'send').click();
	await expect(part(page, 'error')).toContainText('could not be saved on this device');
	await expect(part(page, 'launcher-count')).toHaveCount(0);
	await part(page, 'back').click();
	await expect(part(page, 'comment')).toHaveValue('no room for me');
	await expect(page.locator('[data-hmm] [data-item]')).toHaveCount(1);

	await open(page);
	await part(page, 'launcher').click();
	await expect(part(page, 'comment')).toHaveValue('no room for me');
	await quota();
	await part(page, 'review').click();
	await part(page, 'send').click();
	await expect(part(page, 'result')).toContainText('Saved for later');
	const { usage = 0 } = await page.evaluate(() => navigator.storage.estimate());
	expect(usage).toBeLessThan(2 * picture.length);
});

test('of a draft too large for the storage the text survives a reload', async ({ page }) => {
	await open(page);
	await page.evaluate(() => sessionStorage.setItem('host', 'x'.repeat(4_000_000)));
	const picture = Buffer.from(await noise(page), 'base64');
	await part(page, 'launcher').click();
	await addPicture(page, picture);
	await part(page, 'comment').fill('half written');
	await open(page);
	await part(page, 'launcher').click();
	await expect(part(page, 'comment')).toHaveValue('half written');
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
		await expect(part(page, 'error')).toHaveText(
			options === '{}'
				? 'Sending failed, and your feedback could not be saved on this device. Keep this page open and try again.'
				: 'Sending failed. Please try again.',
		);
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
