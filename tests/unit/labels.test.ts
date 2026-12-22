import { expect, test } from '@playwright/test';
import { LABELS, LABELS_FR, textsOf } from '../../src/labels.ts';

test('the French labels cover exactly the English keys, each with text', () => {
	expect(Object.keys(LABELS_FR).sort()).toEqual(Object.keys(LABELS).sort());
	for (const [key, value] of Object.entries(LABELS_FR)) expect(value.trim(), key).not.toBe('');
});

test('strings fill their placeholder, functions receive the value', () => {
	const texts = textsOf({
		title: 'Tell us',
		attachments: '{n} image(s), {other}',
		pendingCount: ({ n }) => (n === 1 ? 'one report' : `${n} reports`),
	});
	expect(texts.title).toBe('Tell us');
	expect(texts.attachments({ n: 3 })).toBe('3 image(s), {other}');
	expect(texts.pendingCount({ n: 1 })).toBe('one report');
	expect(texts.pendingCount({ n: 2 })).toBe('2 reports');
	expect(texts.moved({ place: '$& top' })).toBe('Moved: $& top');
	expect(texts.close).toBe('Close');
});

test('a function is called each time the text is read', () => {
	let language = 'en';
	const texts = textsOf({ send: () => (language === 'en' ? 'Send' : 'Envoyer') });
	expect(texts.send).toBe('Send');
	language = 'fr';
	expect(texts.send).toBe('Envoyer');
});
