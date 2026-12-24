import { type APIRequestContext, expect, type Page, test } from '@playwright/test';
import type { Envelope } from '../../src/envelope.ts';
import { VERSION } from '../../src/version.ts';

const ORIGIN = `http://localhost:${process.env.HMM_TEST_PORT ?? 4188}`;
const part = (page: Page, id: string) => page.locator(`[data-hmm] [data-id="${id}"]`);
const received = async (request: APIRequestContext): Promise<Envelope[]> =>
	(await request.get('/__reports')).json();

async function clickOnPage(page: Page, selector: string) {
	const box = await page.locator(selector).boundingBox();
	if (!box) throw new Error(`${selector} is not visible`);
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
}

async function pick(page: Page, selector: string) {
	await part(page, 'pick').click();
	await expect(part(page, 'panel')).toBeHidden();
	await clickOnPage(page, selector);
	await expect(part(page, 'panel')).toBeVisible();
}

const savedReports = (page: Page) =>
	page.evaluate(
		() =>
			new Promise<any[]>((resolve, fail) => {
				const open = indexedDB.open('hmm', 1);
				open.onerror = () => fail(open.error);
				open.onsuccess = () => {
					const all = open.result.transaction('outbox').objectStore('outbox').getAll();
					all.onsuccess = () => {
						open.result.close();
						resolve(all.result);
					};
				};
			}),
	);
const legacyKeys = (page: Page) =>
	page.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith('hmm:outbox')));

async function sendDraft(page: Page) {
	await part(page, 'review').click();
	await part(page, 'send').click();
}

test.beforeEach(async ({ request }) => {
	await request.delete('/__reports');
});

test('a comment is reviewed, sent and received as a valid report', async ({ page, request }) => {
	await page.goto('/');
	await part(page, 'launcher').click();
	await expect(part(page, 'review')).toBeDisabled();
	await expect(part(page, 'subtitle')).toHaveText("Tell us what's on your mind.");
	await expect(page.locator('[data-hmm]').getByRole('radio')).toHaveCount(0);
	await page.locator('[data-hmm]').getByLabel('Details').fill('The price is hard to read');

	await part(page, 'review').click();
	await expect(part(page, 'subtitle')).toHaveText('This is everything that will be sent.');
	await expect(part(page, 'said')).toHaveText('The price is hard to read');
	await expect(part(page, 'review-body')).toContainText(new URL(ORIGIN).host);
	await part(page, 'raw').getByRole('button').click();
	await expect(part(page, 'raw').getByText('"appVersion": "1.2.3"')).toBeVisible();
	expect(await received(request)).toHaveLength(0);

	await part(page, 'send').click();
	await expect(part(page, 'message')).toHaveText('Your feedback was sent.');
	await expect(part(page, 'result')).toContainText('Thanks!');
	await expect(part(page, 'result').getByRole('alert')).toHaveCount(0);
	await expect(part(page, 'result').locator('[role="status"]')).toHaveCount(0);

	const [report, ...rest] = await received(request);
	expect(rest).toHaveLength(0);
	expect(report).not.toHaveProperty('category');
	expect(report).toMatchObject({
		v: 1,
		kind: 'feedback',
		project: 'demo',
		comment: 'The price is hard to read',
		client: { name: '@dorsk/hmm' },
		context: { app: 'demo-shop', appVersion: '1.2.3' },
		page: { url: `${ORIGIN}/`, title: 'hmm demo shop', viewport: { width: 1280 } },
		items: [],
		attachments: [],
	});

	await part(page, 'done').click();
	await expect(part(page, 'panel')).toBeHidden();
	await part(page, 'launcher').click();
	await expect(part(page, 'comment')).toHaveValue('');
});

test('selecting an element records it with a screenshot and does not click it', async ({
	page,
	request,
}) => {
	await page.goto('/');
	await page.evaluate(() => {
		document.querySelector('#buy')?.addEventListener('click', () => {
			document.title = 'clicked';
		});
	});
	await part(page, 'launcher').click();
	await part(page, 'pick').click();
	await expect(page.locator('[data-hmm] .hint')).toHaveText(
		'Click what you mean, or press Tab and then Enter. Press Esc to cancel.',
	);
	await clickOnPage(page, '#buy');

	await expect(part(page, 'item-label')).toHaveText('<button> Add to cart');
	await expect(part(page, 'item').locator('img')).toBeVisible();
	await expect(part(page, 'item-comment')).toBeFocused();
	await expect(page.locator('[data-hmm] .pin')).toHaveText('1');
	expect(await page.title()).toBe('hmm demo shop');

	await part(page, 'item-comment').fill('Make this bigger');
	await sendDraft(page);
	await expect(part(page, 'message')).toBeVisible();

	const [report] = await received(request);
	expect(report?.comment).toBe('');
	expect(report?.items).toHaveLength(1);
	const item = report?.items[0];
	expect(item).toMatchObject({
		type: 'element',
		url: `${ORIGIN}/`,
		comment: 'Make this bigger',
		target: { selector: '#buy', tag: 'button', text: 'Add to cart', attrs: { type: 'button' } },
	});
	const attachment = report?.attachments[0];
	expect(attachment?.id).toBe(item?.attachment);
	expect(attachment?.data.startsWith('iVBORw0KGgo')).toBe(true);
	expect(attachment?.width).toBeGreaterThan(20);
	expect(attachment?.height).toBeGreaterThan(10);

	const pixel = await page.evaluate(async (data) => {
		const image = new Image();
		image.src = `data:image/png;base64,${data}`;
		await image.decode();
		const canvas = document.createElement('canvas');
		canvas.width = image.width;
		canvas.height = image.height;
		const context = canvas.getContext('2d');
		context?.drawImage(image, 0, 0);
		return [...(context?.getImageData(4, Math.floor(image.height / 2), 1, 1).data ?? [])];
	}, attachment?.data ?? '');
	expect(pixel).toEqual([10, 125, 79, 255]);
});

test('test hooks win over ids in the recorded selector', async ({ page, request }) => {
	await page.goto('/');
	await part(page, 'launcher').click();
	await pick(page, '[data-testid="wishlist"]');
	await sendDraft(page);
	await expect(part(page, 'message')).toBeVisible();
	const [report] = await received(request);
	expect(report?.items[0]).toMatchObject({ target: { selector: '[data-testid="wishlist"]' } });
});

test('Escape cancels a selection and then closes the panel', async ({ page }) => {
	await page.goto('/');
	await part(page, 'launcher').click();
	await part(page, 'pick').click();
	await expect(part(page, 'panel')).toBeHidden();
	await page.keyboard.press('Escape');
	await expect(part(page, 'panel')).toBeVisible();
	await expect(part(page, 'item')).toHaveCount(0);

	await part(page, 'comment').press('Escape');
	await expect(part(page, 'panel')).toBeHidden();
	await expect(part(page, 'launcher')).toBeVisible();
});

test.describe('Mod+Enter', () => {
	const hostEnters = (page: Page) =>
		page.evaluate(() => (window as unknown as { hostEnters: number }).hostEnters);

	test.beforeEach(async ({ page }) => {
		await page.goto('/');
		await page.evaluate(() => {
			const w = window as unknown as { hostEnters: number };
			w.hostEnters = 0;
			const composer = document.createElement('textarea');
			composer.id = 'composer';
			document.body.prepend(composer);
			window.addEventListener('keydown', (e) => {
				if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) w.hostEnters++;
			});
		});
		await part(page, 'launcher').click();
	});

	for (const mod of ['Control', 'Meta'])
		test(`${mod}+Enter reviews, sends and closes, and never reaches the page`, async ({
			page,
			request,
		}) => {
			await part(page, 'comment').fill('sent from the keyboard');
			await page.keyboard.press('Enter');
			await expect(part(page, 'comment')).toHaveValue('sent from the keyboard\n');
			await page.keyboard.press(`${mod}+Enter`);
			await expect(part(page, 'said')).toBeVisible();
			await page.keyboard.press(`${mod}+Enter`);
			await expect(part(page, 'message')).toHaveText('Your feedback was sent.');
			expect(await received(request)).toHaveLength(1);
			await page.keyboard.press(`${mod}+Enter`);
			await expect(part(page, 'panel')).toBeHidden();
			await expect(part(page, 'launcher')).toBeFocused();
			expect(await hostEnters(page)).toBe(0);
		});

	test('the page keeps its own shortcut while the focus is outside the panel', async ({ page }) => {
		await part(page, 'comment').fill('still a draft');
		await page.locator('#composer').focus();
		await page.keyboard.press('Control+Enter');
		await expect(part(page, 'comment')).toBeVisible();
		expect(await hostEnters(page)).toBe(1);
	});

	test('does nothing with an empty report or on key repeat', async ({ page, request }) => {
		await part(page, 'comment').press('Control+Enter');
		await expect(part(page, 'review')).toBeDisabled();
		await expect(part(page, 'comment')).toBeVisible();

		await part(page, 'comment').fill('held down');
		await page.keyboard.down('Control');
		await page.keyboard.down('Enter');
		await expect(part(page, 'said')).toBeVisible();
		await page.keyboard.down('Enter');
		await page.keyboard.down('Enter');
		await page.keyboard.up('Enter');
		await page.keyboard.up('Control');
		await page.waitForTimeout(300);
		await expect(part(page, 'said')).toBeVisible();
		expect(await received(request)).toHaveLength(0);
	});

	test('does nothing while an element is being picked', async ({ page }) => {
		await part(page, 'comment').fill('picking');
		await part(page, 'pick').click();
		await expect(part(page, 'panel')).toBeHidden();
		await page.keyboard.press('Control+Enter');
		await page.keyboard.press('Escape');
		await expect(part(page, 'comment')).toHaveValue('picking');
	});

	test('the done view still closes by itself after a keyboard send', async ({ page }) => {
		await part(page, 'comment').fill('closes by itself');
		await page.keyboard.press('Control+Enter');
		await expect(part(page, 'said')).toBeVisible();
		await page.keyboard.press('Control+Enter');
		await expect(part(page, 'result')).toContainText('Thanks!');
		await expect(part(page, 'panel')).toBeHidden({ timeout: 6_000 });
		await expect(part(page, 'launcher')).toBeFocused();
	});
});

test('a viewport screenshot is attached at the viewport size', async ({ page, request }) => {
	await page.goto('/');
	await part(page, 'launcher').click();
	await part(page, 'shot').click();
	await expect(part(page, 'item-label')).toHaveText('Screenshot');
	await sendDraft(page);
	await expect(part(page, 'message')).toBeVisible();

	const [report] = await received(request);
	expect(report?.items[0]).toMatchObject({ type: 'screenshot' });
	expect(report?.attachments[0]).toMatchObject({ mime: 'image/png', width: 1280, height: 800 });
});

async function shotPixels(page: Page, points: [number, number][]) {
	const src = await page.locator('[data-hmm] img.shot').first().getAttribute('src');
	return page.evaluate(
		async ([src, points]) => {
			const img = new Image();
			img.src = src ?? '';
			await img.decode();
			const canvas = document.createElement('canvas');
			canvas.width = img.width;
			canvas.height = img.height;
			const g = canvas.getContext('2d');
			g?.drawImage(img, 0, 0);
			return points.map(([x, y]) => [...(g?.getImageData(x, y, 1, 1).data ?? [])].slice(0, 3));
		},
		[src, points] as const,
	);
}

test('a viewport screenshot of a scrolled page shows what is on screen', async ({ page }) => {
	await page.goto('/');
	await page.evaluate(() => {
		const blocks = ['red', 'lime', 'blue'].map((color) => {
			const block = document.body.appendChild(document.createElement('div'));
			block.style.cssText = `height: 1500px; background: ${color}`;
			return block;
		});
		const badge = document.body.firstElementChild?.appendChild(document.createElement('div'));
		if (badge)
			badge.style.cssText =
				'position: fixed; left: 0; top: 0; width: 60px; height: 60px; background: black';
		window.scrollTo(0, (blocks[1]?.offsetTop ?? 0) + 300);
	});
	await part(page, 'launcher').click();
	await part(page, 'shot').click();
	await expect(part(page, 'item-label')).toHaveText('Screenshot');

	const [badge, middle] = await shotPixels(page, [
		[30, 30],
		[640, 400],
	]);
	expect(badge).toEqual([0, 0, 0]);
	expect(middle).toEqual([0, 255, 0]);
});

test('a viewport screenshot of a long page is quick', async ({ page }) => {
	await page.goto('/');
	await page.evaluate(() => {
		const list = document.body.appendChild(document.createElement('section'));
		for (let i = 0; i < 3000; i++) {
			const row = list.appendChild(document.createElement('div'));
			row.style.cssText = 'display: flex; gap: 4px; padding: 4px; border: 1px solid #ccc';
			row.innerHTML = `<b>Row ${i}</b><span>lorem ipsum ${i}</span><em>dolor</em>`;
		}
	});
	await part(page, 'launcher').click();
	const started = Date.now();
	await part(page, 'shot').click();
	await expect(part(page, 'item-label')).toHaveText('Screenshot', { timeout: 30_000 });
	expect(Date.now() - started).toBeLessThan(3_000);
});

type Rgb = [number, number, number];
const pixelsOf = (page: Page, base64: string) =>
	page.evaluate(async (data) => {
		const bitmap = await createImageBitmap(
			await (await fetch(`data:image/png;base64,${data}`)).blob(),
		);
		const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
		const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
		ctx.drawImage(bitmap, 0, 0);
		const { data: rgba } = ctx.getImageData(0, 0, bitmap.width, bitmap.height);
		const seen: Record<string, number> = {};
		for (let i = 0; i < rgba.length; i += 4) {
			const key = `${rgba[i]},${rgba[i + 1]},${rgba[i + 2]}`;
			seen[key] = (seen[key] ?? 0) + 1;
		}
		return Object.entries(seen).map(([k, n]) => ({ rgb: k.split(',').map(Number) as Rgb, n }));
	}, base64);

for (const shot of ['element', 'viewport'])
	test(`secret fields and marked regions are blocks in the ${shot} screenshot`, async ({
		page,
		request,
	}) => {
		await page.goto('/');
		await page.evaluate(() => {
			const box = document.createElement('div');
			box.id = 'pay';
			box.style.cssText =
				'position:fixed;left:20px;top:80px;width:420px;height:200px;background:#fff;z-index:50';
			box.innerHTML = `
				<input autocomplete="billing cc-number" value="4111 1111 1111 1111"
					style="display:block;width:300px;font-size:24px;color:rgb(255,0,0);background:#fff">
				<div data-hmm-mask style="width:300px;font-size:24px;color:rgb(255,0,0)">IBAN FR76</div>
				<canvas data-hmm-mask width="300" height="40"></canvas>
				<p style="margin:0;font-size:24px;color:rgb(0,0,255)">visible</p>`;
			document.body.append(box);
			const ctx = box.querySelector('canvas')?.getContext('2d');
			if (ctx) {
				ctx.fillStyle = 'rgb(255,0,0)';
				ctx.fillRect(0, 0, 300, 40);
			}
		});
		await part(page, 'launcher').click();
		if (shot === 'viewport') await part(page, 'shot').click();
		else {
			await part(page, 'pick').click();
			await page.mouse.click(430, 270);
		}
		await expect(part(page, 'item')).toHaveCount(1);
		await sendDraft(page);
		await expect(part(page, 'result')).toBeVisible();
		const [report] = await received(request);
		const colours = await pixelsOf(page, report?.attachments[0]?.data ?? '');
		const reddish = colours.filter(({ rgb: [r, g, b] }) => r > 180 && g < 90 && b < 90);
		expect(reddish).toEqual([]);
		const blue = colours.filter(({ rgb: [r, g, b] }) => b > 180 && r < 90 && g < 90);
		expect(blue.length, 'ordinary text is still drawn').toBeGreaterThan(0);
	});

test('images stop before the report outgrows the server, with a clear message', async ({
	page,
	request,
}) => {
	test.setTimeout(90_000);
	await page.goto('/');
	await part(page, 'launcher').click();
	const noise = await page.evaluate(async () => {
		const noise = new OffscreenCanvas(760, 760);
		const image = new ImageData(760, 760);
		for (let at = 0; at < image.data.length; at += 65_536)
			crypto.getRandomValues(image.data.subarray(at, at + 65_536));
		for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
		(noise.getContext('2d') as OffscreenCanvasRenderingContext2D).putImageData(image, 0, 0);
		// Two by two pixel blocks: scaling down to half does not average the noise away.
		const canvas = new OffscreenCanvas(1520, 1520);
		const ctx = canvas.getContext('2d') as OffscreenCanvasRenderingContext2D;
		ctx.imageSmoothingEnabled = false;
		ctx.drawImage(noise, 0, 0, 1520, 1520);
		const blob = await canvas.convertToBlob({ type: 'image/png' });
		const bytes = new Uint8Array(await blob.arrayBuffer());
		let text = '';
		for (let i = 0; i < bytes.length; i += 30_000)
			text += String.fromCharCode(...bytes.subarray(i, i + 30_000));
		return btoa(text);
	});
	const input = part(page, 'upload').locator('input[type="file"]');
	for (let n = 1; n <= 10; n++) {
		await input.setInputFiles({
			name: `${n}.png`,
			mimeType: 'image/png',
			buffer: Buffer.from(noise, 'base64'),
		});
		await expect(
			part(page, 'item')
				.nth(n - 1)
				.or(part(page, 'error')),
		).toBeVisible();
		if (await part(page, 'error').isVisible()) break;
	}
	await expect(part(page, 'error')).toHaveText('The report is too large. Remove an image.');
	await sendDraft(page);
	await expect(part(page, 'result')).toBeVisible();
	const [report] = await received(request);
	expect(report?.attachments.length).toBeGreaterThan(1);
	expect(JSON.stringify(report).length).toBeLessThan(8 * 1024 * 1024);
});

test('a report the server finds too large says so and keeps the draft', async ({ page }) => {
	await page.goto('/');
	await page.route('**/v1/reports', (route) => route.fulfill({ status: 413, body: 'too large' }));
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('big one');
	await sendDraft(page);
	await expect(part(page, 'error')).toHaveText('The report is too large. Remove an image.');
});

test('an element can be picked with the keyboard, and Escape gives the focus back', async ({
	page,
}) => {
	await page.goto('/');
	await page.evaluate(() => {
		const box = document.createElement('div');
		box.id = 'keys';
		box.innerHTML = '<button id="one">One</button><button id="two"><i>Two</i></button>';
		document.body.prepend(box);
	});
	await part(page, 'launcher').click();
	await part(page, 'pick').focus();
	await page.keyboard.press('Enter');
	await expect(part(page, 'glass')).toBeFocused();
	await page.keyboard.press('Tab');
	await page.keyboard.press('Tab');
	const two = await page.locator('#two').boundingBox();
	const outline = await part(page, 'outline').boundingBox();
	expect(Math.abs((outline?.x ?? 0) - (two?.x ?? 99))).toBeLessThan(3);
	await expect(part(page, 'launcher-status')).toHaveText('<button> Two');
	await page.keyboard.press('Shift+Tab');
	await expect(part(page, 'launcher-status')).toHaveText('<button> One');
	await page.keyboard.press('ArrowUp');
	await expect(part(page, 'launcher-status')).toContainText('<div>');
	await page.keyboard.press('ArrowDown');
	await expect(part(page, 'launcher-status')).toHaveText('<button> One');
	await page.keyboard.press('Enter');
	await expect(part(page, 'item-label')).toHaveText('<button> One');

	await part(page, 'pick').focus();
	await page.keyboard.press('Enter');
	await expect(part(page, 'glass')).toBeFocused();
	await page.keyboard.press('Escape');
	await expect(part(page, 'pick')).toBeFocused();
	await expect(part(page, 'item')).toHaveCount(1);
});

test('an image file from the device is attached as a PNG that fits the limits', async ({
	page,
	request,
}) => {
	await page.goto('/');
	const jpeg = await page.evaluate(() => {
		const canvas = document.createElement('canvas');
		canvas.width = 3200;
		canvas.height = 1000;
		const ctx = canvas.getContext('2d');
		if (!ctx) throw new Error('no 2d context');
		ctx.fillStyle = '#3366cc';
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		return canvas.toDataURL('image/jpeg').split(',')[1] ?? '';
	});
	await part(page, 'launcher').click();
	const chooser = page.waitForEvent('filechooser');
	await part(page, 'upload').locator('label').click();
	await (await chooser).setFiles({
		name: 'photo.jpg',
		mimeType: 'image/jpeg',
		buffer: Buffer.from(jpeg, 'base64'),
	});
	await expect(part(page, 'item').locator('img')).toBeVisible();

	await part(page, 'upload')
		.locator('input')
		.setInputFiles({
			name: 'notes.txt',
			mimeType: 'text/plain',
			buffer: Buffer.from('not an image'),
		});
	await expect(part(page, 'error')).toHaveText('This image could not be read.');
	await expect(part(page, 'item')).toHaveCount(1);

	await sendDraft(page);
	await expect(part(page, 'message')).toBeVisible();
	const [report] = await received(request);
	expect(report?.items[0]).toMatchObject({ type: 'screenshot' });
	expect(report?.attachments[0]).toMatchObject({ mime: 'image/png', width: 1600, height: 500 });
});

test('the panel shows the installed hmm version', async ({ page }) => {
	await page.goto('/');
	await part(page, 'launcher').click();
	await expect(part(page, 'version')).toHaveText(`hmm ${VERSION}`);
});

async function dropFiles(page: Page, files: { name: string; type: string; png: boolean }[]) {
	const transfer = await page.evaluateHandle(async (list) => {
		const data = new DataTransfer();
		for (const file of list) {
			let body: Blob = new Blob(['not an image'], { type: file.type });
			if (file.png) {
				const canvas = document.createElement('canvas');
				canvas.width = 40;
				canvas.height = 20;
				const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
				if (blob) body = blob;
			}
			data.items.add(new File([body], file.name, { type: file.type }));
		}
		return data;
	}, files);
	const panel = part(page, 'panel');
	await panel.dispatchEvent('dragenter', { dataTransfer: transfer });
	await panel.dispatchEvent('dragover', { dataTransfer: transfer });
	await panel.dispatchEvent('drop', { dataTransfer: transfer });
}

test('images dropped on the panel are attached, other files are refused', async ({
	page,
	request,
}) => {
	await page.goto('/');
	await part(page, 'launcher').click();
	await expect(part(page, 'drop-hint')).toBeVisible();

	await dropFiles(page, [
		{ name: 'a.png', type: 'image/png', png: true },
		{ name: 'b.png', type: 'image/png', png: true },
	]);
	await expect(part(page, 'item').locator('img')).toHaveCount(2);

	await dropFiles(page, [{ name: 'notes.txt', type: 'text/plain', png: false }]);
	await expect(part(page, 'error')).toHaveText('This image could not be read.');
	await expect(part(page, 'item')).toHaveCount(2);

	await sendDraft(page);
	await expect(part(page, 'message')).toBeVisible();
	const [report] = await received(request);
	expect(report?.attachments).toHaveLength(2);
	expect(report?.attachments[0]).toMatchObject({ mime: 'image/png', width: 40, height: 20 });
});

test('items and their images can be removed, and the draft discarded', async ({
	page,
	request,
}) => {
	await page.goto('/');
	await part(page, 'launcher').click();
	await pick(page, '#buy');
	await pick(page, '.price');
	await part(page, 'shot').click();
	await expect(part(page, 'item')).toHaveCount(3);

	await part(page, 'remove-image').first().click();
	await expect(part(page, 'item').first().locator('img')).toHaveCount(0);
	await part(page, 'remove').nth(1).click();
	await expect(part(page, 'item')).toHaveCount(2);

	await sendDraft(page);
	await expect(part(page, 'message')).toBeVisible();
	const [report] = await received(request);
	expect(report?.items.map((i) => i.type)).toEqual(['element', 'screenshot']);
	expect(report?.items[0]).not.toHaveProperty('attachment');
	expect(report?.attachments).toHaveLength(1);

	await part(page, 'done').click();
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('never mind');
	await part(page, 'discard').click();
	await expect(part(page, 'comment')).toHaveValue('');
	await expect(part(page, 'review')).toBeDisabled();
});

test('secrets are scrubbed before the review and never leave the page', async ({
	page,
	request,
}) => {
	await page.goto('/?access_token=supersecretvalue&q=1');
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('login fails with token=abcd1234secret');
	await pick(page, 'input[name="password"]');

	await part(page, 'review').click();
	await expect(part(page, 'review-body')).toContainText('token=[redacted]');
	await expect(part(page, 'review-body')).not.toContainText('abcd1234secret');
	await expect(part(page, 'review-body')).not.toContainText('supersecretvalue');
	await part(page, 'send').click();
	await expect(part(page, 'message')).toBeVisible();

	const [report] = await received(request);
	const text = JSON.stringify({ ...report, attachments: [] });
	expect(text).not.toContain('abcd1234secret');
	expect(text).not.toContain('supersecretvalue');
	expect(text).not.toContain('hunter2');
	expect(report?.page?.url).toBe(`${ORIGIN}/?access_token=redacted&q=1`);
	expect(report?.items[0]).toMatchObject({ target: { tag: 'input', html: '' } });
});

test('the draft survives a reload', async ({ page }) => {
	await page.goto('/');
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('Is there a dark mode?');
	await pick(page, '#buy');
	await part(page, 'item-comment').fill('here');

	await page.reload();
	await part(page, 'launcher').click();
	await expect(part(page, 'comment')).toHaveValue('Is there a dark mode?');
	await expect(part(page, 'item-comment')).toHaveValue('here');
	await expect(part(page, 'item').locator('img')).toBeVisible();
});

test('a stored draft that is not well formed is ignored', async ({ page }) => {
	await page.goto('/');
	await page.evaluate(() =>
		sessionStorage.setItem(
			'hmm:draft:demo',
			JSON.stringify({
				category: 'idea',
				comment: 'stale',
				items: [{ id: 'x', type: 'element' }],
				attachments: [],
			}),
		),
	);
	await page.reload();
	await part(page, 'launcher').click();
	await expect(part(page, 'comment')).toHaveValue('');
	await expect(part(page, 'item')).toHaveCount(0);
});

test('a failed send is queued, shown with its error and retried manually', async ({
	page,
	request,
}) => {
	await page.goto('/');
	await request.get('/__fail?n=1');
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('sent while the server was down');
	await sendDraft(page);
	await expect(part(page, 'message')).toContainText(
		'saved on this device and will be sent automatically',
	);
	await expect(part(page, 'result')).toContainText('Saved for later');
	await expect(part(page, 'reason')).toHaveText('The server answered 503. unavailable');
	await expect(part(page, 'launcher-count')).toHaveText('1');
	expect(await received(request)).toHaveLength(0);

	await part(page, 'show-activity').click();
	await expect(part(page, 'subtitle')).toHaveText(
		'Reports waiting to be sent, and what this page sent.',
	);
	const pending = part(page, 'pending');
	await expect(pending).toHaveCount(1);
	await expect(pending).toContainText('sent while the server was down');
	await expect(part(page, 'pending-meta')).toContainText('Attachments: 0');
	await expect(part(page, 'pending-meta')).toContainText('Attempts: 1');
	await expect(part(page, 'pending-meta')).toContainText('Next try');
	await expect(part(page, 'pending-error')).toHaveText('The server answered 503. unavailable');
	await expect(part(page, 'history')).toHaveAttribute('data-state', 'pending');

	await part(page, 'retry').click();
	await expect(part(page, 'pending')).toHaveCount(0);
	await expect(part(page, 'history')).toHaveAttribute('data-state', 'sent');
	await expect(part(page, 'history')).toContainText('Sent');
	await expect(part(page, 'launcher-count')).toHaveCount(0);
	expect((await received(request))[0]?.comment).toBe('sent while the server was down');
	expect(await savedReports(page)).toEqual([]);

	await part(page, 'back').click();
	await expect(part(page, 'pending-note')).toHaveCount(0);
	await expect(part(page, 'show-activity')).toHaveText('Recent reports');
});

test('a queued report is retried automatically while the page is open', async ({
	page,
	request,
}) => {
	await page.clock.install();
	await page.goto('/');
	await request.get('/__fail?n=1');
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('retry me later');
	await sendDraft(page);
	await expect(part(page, 'result')).toContainText('Saved for later');
	await page.clock.fastForward(29_000);
	expect(await received(request)).toHaveLength(0);
	await page.clock.fastForward(2_000);
	await expect.poll(async () => (await received(request)).length).toBe(1);
	await expect(part(page, 'launcher-count')).toHaveCount(0);
	await expect(part(page, 'launcher-status')).toHaveText('A saved report was sent.');
});

test('a request that never reaches the server is explained and can be discarded', async ({
	page,
}) => {
	await page.route('https://hmm.test/v1/reports', (route) => route.abort('blockedbyclient'));
	await page.goto('/bare.html');
	await page.evaluate(() =>
		(window as any).hmm.init({ projectKey: 'blocked', endpoint: 'https://hmm.test' }),
	);
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('blocked by the page');
	await sendDraft(page);
	await expect(part(page, 'reason')).toContainText('No answer came back. The server may be down');
	await expect(part(page, 'reason')).toContainText('(Failed to fetch)');
	await expect(part(page, 'launcher')).toHaveAttribute('title', /1 waiting to send/);

	await part(page, 'done').click();
	await part(page, 'launcher').click();
	await expect(part(page, 'pending-note')).toContainText('1 waiting to send');
	await part(page, 'pending-note').getByRole('button').click();
	await expect(part(page, 'pending-error')).toContainText('No answer came back');
	await part(page, 'discard-pending').click();
	await expect(part(page, 'pending')).toHaveCount(0);
	await expect(part(page, 'retry-all')).toHaveCount(0);
	await expect(part(page, 'history')).toHaveAttribute('data-state', 'discarded');
	expect(await savedReports(page)).toEqual([]);
});

test('reports queued by an older version are sent on the next visit', async ({ page, request }) => {
	await page.goto('/');
	await page.evaluate(() => {
		const old = {
			v: 1,
			id: 'legacy-1',
			kind: 'feedback',
			project: 'demo',
			createdAt: '2026-11-20T10:00:00.000Z',
			client: { name: '@dorsk/hmm', version: '0.9.0' },
			context: {},
			comment: 'queued by 0.9.0',
			items: [],
			attachments: [],
		};
		localStorage.setItem('hmm:outbox:demo', JSON.stringify([old]));
	});
	await page.reload();
	await expect.poll(async () => (await received(request)).length).toBe(1);
	expect((await received(request))[0]?.id).toBe('legacy-1');
	await expect.poll(() => savedReports(page)).toEqual([]);
	expect(await legacyKeys(page)).toEqual([]);
	await part(page, 'launcher').click();
	await part(page, 'show-activity').click();
	await expect(part(page, 'history')).toContainText('queued by 0.9.0');
	await expect(part(page, 'history')).toHaveAttribute('data-state', 'sent');
});

test('a queued report the server later rejects is shown as rejected, and stays', async ({
	page,
}) => {
	await page.goto('/bare.html');
	await page.evaluate(() => {
		const { init, SendError } = (window as any).hmm;
		let calls = 0;
		init({
			projectKey: 'later',
			transport: async () => {
				calls++;
				throw calls === 1
					? new SendError('down', true, { status: 503 })
					: new SendError('the server answered 507', false, {
							status: 507,
							detail: 'storage budget reached',
						});
			},
		});
	});
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('too late');
	await sendDraft(page);
	await part(page, 'show-activity').click();
	await part(page, 'retry-all').click();
	await expect(part(page, 'history')).toHaveAttribute('data-state', 'rejected');
	await expect(part(page, 'pending')).toHaveCount(1);
	await expect(part(page, 'refused')).toHaveText('Rejected');
	await expect(part(page, 'pending-error')).toHaveText(
		'The server answered 507. storage budget reached',
	);
	expect(await savedReports(page)).toHaveLength(1);
});

test('a send the server refuses is kept on the device and says so', async ({ page }) => {
	await page.goto('/bare.html');
	await page.evaluate(() => {
		const { init, SendError } = (window as any).hmm;
		init({
			projectKey: 'bare',
			transport: async () => {
				throw new SendError('no', false, { status: 403, detail: 'unknown project' });
			},
		});
	});
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('keep me');
	await sendDraft(page);
	await expect(part(page, 'result')).toContainText('Not sent');
	await expect(part(page, 'message')).toHaveText(
		"This app can't send feedback right now. Your feedback stays on this device and is tried again from time to time.",
	);
	await expect(part(page, 'reason')).toHaveText('The server answered 403. unknown project');
	await expect(part(page, 'launcher-count')).toHaveText('1');
	expect(await savedReports(page)).toHaveLength(1);
});

test('a report that is too large goes back to the draft, to remove an image', async ({ page }) => {
	await page.goto('/bare.html');
	await page.evaluate(() => {
		const { init, SendError } = (window as any).hmm;
		init({
			projectKey: 'bare',
			transport: async () => {
				throw new SendError('too large', false, { status: 413 });
			},
		});
	});
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('huge');
	await sendDraft(page);
	await expect(part(page, 'error')).toHaveText('The report is too large. Remove an image.');
	await part(page, 'back').click();
	await expect(part(page, 'comment')).toHaveValue('huge');
	expect(await savedReports(page)).toEqual([]);
});

test('without an outbox a permanently rejected send keeps the draft and says so', async ({
	page,
}) => {
	await page.goto('/bare.html');
	await page.evaluate(() => {
		const { init, SendError } = (window as any).hmm;
		init({
			projectKey: 'bare',
			outbox: false,
			transport: async () => {
				throw new SendError('rejected', false);
			},
		});
	});
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('keep me');
	await sendDraft(page);
	await expect(part(page, 'error')).toHaveText("This app can't send feedback right now.");
	await part(page, 'back').click();
	await expect(part(page, 'comment')).toHaveValue('keep me');
	expect(await page.evaluate(() => indexedDB.databases())).toEqual([]);
});

test('a host transport, context and beforeSend shape what is sent', async ({ page, request }) => {
	await page.goto('/bare.html');
	await page.evaluate(() => {
		const w = window as any;
		w.sent = [];
		w.notified = [];
		w.widget = w.hmm.init({
			projectKey: 'bare',
			launcher: false,
			labels: { title: 'Tell us', send: 'Ship it' },
			context: async () => ({ route: 'bare' }),
			beforeSend: (e: any) => ({ ...e, context: { ...e.context, checked: true } }),
			transport: async (e: any) => void w.sent.push(e),
			onSent: (e: any) => w.notified.push(e.id),
		});
	});
	await expect(part(page, 'launcher')).toHaveCount(0);
	await page.evaluate(() => (window as any).widget.open());
	expect(await page.evaluate(() => (window as any).widget.isOpen)).toBe(true);
	await expect(part(page, 'panel').locator('h2')).toHaveText('Tell us');

	await part(page, 'comment').fill('through the host');
	await part(page, 'review').click();
	await expect(part(page, 'send')).toHaveText('Ship it');
	await part(page, 'send').click();
	await expect(part(page, 'message')).toBeVisible();

	const sent = await page.evaluate(() => (window as any).sent);
	expect(sent).toHaveLength(1);
	expect(sent[0]).toMatchObject({
		project: 'bare',
		comment: 'through the host',
		context: { route: 'bare', checked: true },
	});
	expect(await page.evaluate(() => (window as any).notified)).toEqual([sent[0].id]);
	expect(await received(request)).toHaveLength(0);

	await page.evaluate(() => (window as any).widget.destroy());
	await expect(page.locator('[data-hmm]')).toHaveCount(0);
});

test('beforeSend returning null blocks the report', async ({ page }) => {
	await page.goto('/bare.html');
	await page.evaluate(() => {
		const w = window as any;
		w.sent = 0;
		w.hmm.init({
			projectKey: 'bare',
			beforeSend: () => null,
			transport: async () => void w.sent++,
		});
	});
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('blocked');
	await part(page, 'review').click();
	await expect(part(page, 'error')).toHaveText('This feedback cannot be sent from this page.');
	await expect(part(page, 'send')).toHaveCount(0);
	expect(await page.evaluate(() => (window as any).sent)).toBe(0);
});

test('init validates its options and replaces a previous instance', async ({ page }) => {
	await page.goto('/bare.html');
	const errors = await page.evaluate(() => {
		const { init } = (window as any).hmm;
		const message = (fn: () => void) => {
			try {
				fn();
				return '';
			} catch (err) {
				return (err as Error).message;
			}
		};
		const out = [
			message(() => init({ projectKey: 'has space', endpoint: '/' })),
			message(() => init({ projectKey: 'ok' })),
		];
		init({ projectKey: 'one', endpoint: location.origin });
		init({ projectKey: 'two', endpoint: location.origin });
		return out;
	});
	expect(errors[0]).toContain('projectKey');
	expect(errors[1]).toContain('endpoint or transport');
	await expect(page.locator('[data-hmm]')).toHaveCount(1);
});

const surface = (page: Page) =>
	page.evaluate(() => {
		const probe = document.createElement('div');
		probe.style.background = 'var(--surface)';
		document.body.append(probe);
		const color = getComputedStyle(probe).backgroundColor;
		probe.remove();
		return color;
	});
const background = (page: Page, id: string) =>
	part(page, id).evaluate((el) => getComputedStyle(el).backgroundColor);

test('the panel is drawn with the host theme and follows a theme switch', async ({ page }) => {
	await page.goto('/');
	await part(page, 'launcher').click();
	const light = await surface(page);
	expect(await background(page, 'panel')).toBe(light);

	await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dracula'));
	const dark = await surface(page);
	expect(dark).not.toBe(light);
	await expect.poll(() => background(page, 'panel')).toBe(dark);
});

test('as a component, the host opens it and reads its state', async ({ page, request }) => {
	await page.goto('/component.html');
	await expect(part(page, 'launcher')).toHaveCount(0);
	await expect(page.getByTestId('host-state')).toHaveText('closed');
	await page.getByTestId('host-open').click();
	await expect(page.getByTestId('host-state')).toHaveText('open');
	await expect(part(page, 'comment')).toBeFocused();

	await part(page, 'comment').fill('from a component');
	await sendDraft(page);
	await expect(part(page, 'message')).toBeVisible();
	const [report] = await received(request);
	expect(report).toMatchObject({ project: 'component', comment: 'from a component' });

	await part(page, 'done').click();
	await expect(page.getByTestId('host-state')).toHaveText('closed');
	await expect(part(page, 'panel')).toHaveCount(0);
});

const CORS = {
	'access-control-allow-origin': '*',
	'access-control-allow-headers': 'content-type, x-hmm-key',
	'access-control-allow-methods': 'POST, OPTIONS',
};

test('a server rejection is explained to the user and in the console', async ({ page }) => {
	const errors: string[] = [];
	page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
	await page.route('https://hmm.test/v1/reports', (route) =>
		route.request().method() === 'POST'
			? route.fulfill({ status: 403, headers: CORS, json: { error: 'unknown project' } })
			: route.fulfill({ status: 204, headers: CORS }),
	);
	await page.goto('/bare.html');
	await page.evaluate(() =>
		(window as any).hmm.init({ projectKey: 'eql', endpoint: 'https://hmm.test' }),
	);
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('nobody will read this');
	await sendDraft(page);
	await expect(part(page, 'message')).toContainText("This app can't send feedback right now.");
	const logged = errors.filter((e) => e.includes('[hmm]'));
	expect(logged).toHaveLength(1);
	expect(logged[0]).toContain('"eql"');
	expect(logged[0]).toContain(ORIGIN);
	expect(logged[0]).toContain('403');
	expect(logged[0]).toContain('unknown project');
	expect(await savedReports(page)).toHaveLength(1);
});

test('a component with invalid options logs once and renders nothing', async ({ page }) => {
	const errors: string[] = [];
	const crashes: Error[] = [];
	page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
	page.on('pageerror', (err) => crashes.push(err));
	await page.goto('/bare.html');
	await page.evaluate(() => {
		const w = window as any;
		w.mountHmm({ projectKey: 'has space', endpoint: location.origin });
		w.mountHmm({ projectKey: 'no-endpoint' });
	});
	await expect(page.locator('h1')).toHaveText('Bare page');
	await expect(page.locator('[data-hmm]')).toHaveCount(0);
	expect(crashes).toEqual([]);
	const logged = errors.filter((e) => e.startsWith('[hmm]'));
	expect(logged).toHaveLength(2);
	expect(logged[0]).toContain('projectKey');
	expect(logged[1]).toContain('endpoint or transport');
	expect(await page.evaluate(() => (window as any).hmm.hmm.mounted)).toBe(false);
});

test('a blank endpoint turns the component off without an error', async ({ page }) => {
	const errors: string[] = [];
	page.on('console', (msg) => msg.type() === 'error' && errors.push(msg.text()));
	await page.goto('/bare.html');
	await page.evaluate(() => {
		const w = window as any;
		w.mountHmm({ projectKey: 'off', endpoint: '' });
		w.mountHmm({ projectKey: 'off', endpoint: '   ' });
		w.hmm.hmm.open();
	});
	await expect(page.locator('[data-hmm]')).toHaveCount(0);
	expect(errors).toEqual([]);
	expect(await page.evaluate(() => (window as any).hmm.hmm.mounted)).toBe(false);
});

test('the French labels render the panel in French', async ({ page }) => {
	await page.goto('/bare.html');
	await page.evaluate(() => {
		const { init, LABELS_FR } = (window as any).hmm;
		init({ projectKey: 'fr', endpoint: location.origin, labels: LABELS_FR });
	});
	await part(page, 'launcher').click();
	await expect(part(page, 'panel').locator('h2')).toHaveText('Envoyer un retour');
	await expect(part(page, 'review')).toHaveText('Vérifier');
});

test('the done view closes by itself once the report is delivered', async ({ page }) => {
	await page.clock.install();
	await page.goto('/');
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('closes by itself');
	await sendDraft(page);
	await expect(part(page, 'result')).toContainText('Thanks!');

	await page.clock.runFor(2_500);
	await expect(part(page, 'panel')).toBeVisible();
	await page.clock.runFor(1_000);
	await expect(part(page, 'panel')).toBeHidden();
	await expect(part(page, 'launcher')).toBeFocused();
});

test('a queued report keeps the done view open', async ({ page, request }) => {
	await page.clock.install();
	await page.goto('/');
	await request.get('/__fail?n=1');
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('stays open');
	await sendDraft(page);
	await expect(part(page, 'result')).toContainText('Saved for later');

	await page.clock.runFor(10_000);
	await expect(part(page, 'result')).toBeVisible();
});

test('pointing at or focusing the done view holds it open', async ({ page }) => {
	await page.clock.install();
	await page.goto('/');
	await part(page, 'launcher').click();
	await part(page, 'comment').fill('hold on');
	await sendDraft(page);
	await expect(part(page, 'result')).toContainText('Thanks!');

	const box = await part(page, 'result').boundingBox();
	if (!box) throw new Error('the done view is not visible');
	await page.mouse.move(box.x + 10, box.y + 10);
	await page.clock.runFor(10_000);
	await expect(part(page, 'result')).toBeVisible();

	await part(page, 'done').focus();
	await page.mouse.move(1, 1);
	await page.clock.runFor(10_000);
	await expect(part(page, 'result')).toBeVisible();

	await page.locator('#buy').focus();
	await page.clock.runFor(3_500);
	await expect(part(page, 'panel')).toBeHidden();
	await expect(page.locator('#buy')).toBeFocused();
});

for (const fx of ['label', 'none']) {
	test(`the details textarea stays inside its field (focus effect ${fx})`, async ({ page }) => {
		await page.goto('/');
		await page.evaluate((fx) => {
			document.documentElement.dataset.fxFocus = fx;
		}, fx);
		await part(page, 'launcher').click();
		await part(page, 'comment').focus();
		const boxes = await part(page, 'comment').evaluate((textarea) => {
			const field = textarea.closest('[data-tsu="Field"]');
			const next = field?.nextElementSibling;
			if (!field || !next) throw new Error('the details field is not followed by a row');
			const r = (el: Element) => el.getBoundingClientRect();
			return { field: r(field).toJSON(), textarea: r(textarea).toJSON(), next: r(next).toJSON() };
		});
		expect(boxes.textarea.top).toBeGreaterThanOrEqual(boxes.field.top);
		expect(boxes.textarea.bottom).toBeLessThanOrEqual(boxes.field.bottom + 0.5);
		expect(boxes.next.top).toBeGreaterThanOrEqual(boxes.field.bottom);
	});
}
