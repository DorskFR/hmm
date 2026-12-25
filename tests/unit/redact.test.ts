import { expect, test } from '@playwright/test';
import { clamp } from '../../src/core.ts';
import { LIMITS } from '../../src/envelope.ts';
import { redactEnvelope, redactText, redactUrl } from '../../src/redact.ts';
import { PNG, sample } from './fixture.ts';

const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dBjftJeZ4CVPmB92K27uhbUJU1p1r';

test('redacts tokens, keys and credentials in free text', () => {
	const cases: [string, string][] = [
		[`my session is ${JWT} ok`, 'my session is [redacted-jwt] ok'],
		['Authorization: Bearer abcdef1234567890', 'Authorization: [redacted] [redacted]'],
		['key sk-abcdefghijklmnopqrstuvwx here', 'key [redacted-key] here'],
		['ghp_abcdefghijklmnopqrstuvwxyz0123456789', '[redacted-key]'],
		['AKIAIOSFODNN7EXAMPLE', '[redacted-key]'],
		['password=hunter2secret', 'password=[redacted]'],
		['{"access_token": "abcd1234"}', '{"access_token": "[redacted]"}'],
		['API_KEY = zzzz9999', 'API_KEY = [redacted]'],
		[
			'-----BEGIN RSA PRIVATE KEY-----\nMIIabc\n-----END RSA PRIVATE KEY-----',
			'[redacted-private-key]',
		],
	];
	for (const [input, expected] of cases) expect(redactText(input)).toBe(expected);
});

test('redacts the value of a form field with a secret-looking name', () => {
	const cases: [string, string][] = [
		[
			'<input type="hidden" name="csrfmiddlewaretoken" value="AbC123xyz">',
			'<input type="hidden" name="csrfmiddlewaretoken" value="[redacted]">',
		],
		[
			'<input name="authenticity_token" type="hidden" value="Zm9vYmFy/+=">',
			'<input name="authenticity_token" type="hidden" value="[redacted]">',
		],
		["<input name='_csrf' value='s3cr3t'>", "<input name='_csrf' value='[redacted]'>"],
		[
			'<input name=__RequestVerificationToken value=CfDJ8abc>',
			'<input name=__RequestVerificationToken value=[redacted]>',
		],
	];
	for (const [input, expected] of cases) {
		expect(redactText(input)).toBe(expected);
		expect(redactText(expected)).toBe(expected);
	}
	const search = '<input name="q" value="shoes"><input name="email" value="a@b.c">';
	expect(redactText(search)).toBe(search);
	const split = '<input name="csrf_token"><input name="q" value="shoes">';
	expect(redactText(split)).toBe(split);
});

test('leaves ordinary text alone and is stable when applied twice', () => {
	const plain = 'The author said the checkout button is hard to find: move it up, please.';
	expect(redactText(plain)).toBe(plain);
	const once = redactText('token=abcd1234 and password: hunter2');
	expect(redactText(once)).toBe(once);
});

test('redacts credentials and secret query parameters in URLs', () => {
	expect(redactUrl('https://user:pw@example.com/a?access_token=abc&q=shoes&code=xyz#top')).toBe(
		'https://example.com/a?access_token=redacted&q=shoes&code=redacted#top',
	);
	expect(redactUrl('https://example.com/cb#id_token=abcdefgh')).toBe(
		'https://example.com/cb#id_token=redacted',
	);
	expect(redactUrl('not a url token=abcd1234')).toBe('not a url token=[redacted]');
});

test('scrubs every string of a report except attachment data', () => {
	const envelope = sample();
	envelope.comment = 'token=abcd1234';
	envelope.context = { deep: { list: ['password=hunter2secret'] } };
	const [first] = envelope.items;
	if (!first || !envelope.page) throw new Error('the fixture lost its item or page');
	first.comment = `see ${JWT}`;
	first.url = 'https://example.com/?api_key=abc';
	envelope.page.url = 'https://example.com/?session=abc&q=1';

	const clean = redactEnvelope(envelope);

	expect(clean.comment).toBe('token=[redacted]');
	expect(clean.context).toEqual({ deep: { list: ['password=[redacted]'] } });
	expect(clean.items[0]?.comment).toBe('see [redacted-jwt]');
	expect(clean.items[0]?.url).toBe('https://example.com/?api_key=redacted');
	expect(clean.page?.url).toBe('https://example.com/?session=redacted&q=1');
	expect(clean.attachments[0]?.data).toBe(PNG);
	expect(envelope.comment).toBe('token=abcd1234');
});

test('drops NUL characters from every string and context key', () => {
	const envelope = sample();
	envelope.comment = 'a\0b';
	envelope.context = { 'k\0ey': ['x\0y'] };
	const clean = redactEnvelope(envelope);
	expect(clean.comment).toBe('ab');
	expect(clean.context).toEqual({ key: ['xy'] });
});

test('drops the half of an emoji that was cut in two and keeps whole ones', () => {
	const half = '😀'.slice(0, 1);
	const envelope = sample();
	envelope.comment = `${'a'.repeat(LIMITS.comment - 1)}😀`;
	envelope.context = { [`k${half}`]: [`😀 x${half}`, '😀'.slice(1)] };
	const [first] = envelope.items;
	if (first?.type !== 'element' || !envelope.page)
		throw new Error('the fixture lost its element or page');
	envelope.page.title = `Shop ${half}`;
	first.target.text = `😀 Add ${half}…`;
	first.target.html = `<b>${half}…`;
	first.target.attrs = { title: `Buy ${half}` };

	const clean = clamp(redactEnvelope(envelope));

	expect(clean.comment).toBe('a'.repeat(LIMITS.comment - 1));
	expect(clean.context).toEqual({ k: ['😀 x', ''] });
	expect(clean.page?.title).toBe('Shop ');
	expect(clean.items[0]).toMatchObject({
		target: { text: '😀 Add …', html: '<b>…', attrs: { title: 'Buy ' } },
	});
});

test('redacts secret parameters of URLs inside text, relative and nested ones too', () => {
	const cases: [string, string][] = [
		[
			'<a href="https://app.example/login?code=9f8e7d&state=12">',
			'<a href="https://app.example/login?code=redacted&state=12">',
		],
		['<a href="/login?code=9f8e7d">', '<a href="/login?code=redacted">'],
		[
			'<img src="https://b.example/x.png?w=1&amp;X-Amz-Signature=ab12&amp;h=2">',
			'<img src="https://b.example/x.png?w=1&amp;X-Amz-Signature=redacted&amp;h=2">',
		],
		[
			'see /sso?redirect=https%3A%2F%2Fapp%2Fcb%3Faccess_token%3DabcDEF%26x%3D1 please',
			'see /sso?redirect=https%3A%2F%2Fapp%2Fcb%3Faccess_token%3Dredacted%26x%3D1 please',
		],
		['https://user:hunter2@host.example/a', 'https://host.example/a'],
	];
	for (const [input, expected] of cases) {
		expect(redactText(input)).toBe(expected);
		expect(redactText(expected)).toBe(expected);
	}
	expect(redactUrl('https://app/sso?next=https%3A%2F%2Fapp%2Fcb%3Fcode%3DXYZ')).toBe(
		'https://app/sso?next=https%3A%2F%2Fapp%2Fcb%3Fcode%3Dredacted',
	);
	for (const plain of ['key: Enter does nothing', 'is the code = 5 case right?', '/list?page=2'])
		expect(redactText(plain)).toBe(plain);
});
