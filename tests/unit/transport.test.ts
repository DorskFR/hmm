import { expect, test } from '@playwright/test';
import type { Envelope } from '../../src/envelope.ts';
import type { OutboxStore } from '../../src/outbox-store.ts';
import {
	adoptLegacy,
	BACKOFF_CAP,
	backoff,
	discard,
	enqueue,
	failureOf,
	flush,
	httpTransport,
	nextDue,
	OUTBOX_MAX,
	type Pending,
	readOutbox,
	refusedBackoff,
	reserve,
	retryAfterOf,
	SEND_LEASE,
	SendError,
} from '../../src/transport.ts';
import { sample } from './fixture.ts';

type Memory = OutboxStore & { entries: Map<string, unknown> };

function memory(raw: unknown[] = [], full = false): Memory {
	const entries = new Map(raw.map((entry, i) => [idOf(entry) ?? `#${i}`, entry]));
	return {
		entries,
		all: async () => structuredClone([...entries.values()]),
		add: async (entry) => {
			if (!full) entries.set(entry.envelope.id, structuredClone(entry));
			return !full;
		},
		change: async (id, edit) => {
			if (!entries.has(id)) return;
			const next = edit(structuredClone(entries.get(id)));
			if (next) entries.set(id, next);
			else entries.delete(id);
		},
		watch: () => () => {},
		close: () => {},
	};
}
const idOf = (entry: unknown) => (entry as Partial<Pending>).envelope?.id;

function legacyStorage(value: string) {
	const map = new Map([['k', value]]);
	return {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, text: string) => void map.set(key, text),
		removeItem: (key: string) => void map.delete(key),
	} as Storage;
}

const report = (id: string): Envelope => ({ ...sample(), id });

test('queued reports are sent in order and removed', async () => {
	const store = memory();
	expect(await enqueue(store, report('a'))).toBe(true);
	expect(await enqueue(store, report('b'))).toBe(true);
	const seen: string[] = [];

	const outcomes = await flush(store, async (e) => void seen.push(e.id));

	expect(outcomes.map((o) => [o.envelope.id, o.state])).toEqual([
		['a', 'sent'],
		['b', 'sent'],
	]);
	expect(seen).toEqual(['a', 'b']);
	expect(store.entries.size).toBe(0);
});

test('reports kept in localStorage by older versions move over and send', async () => {
	const queued = { envelope: report('b'), queuedAt: 7, attempts: 2, nextAt: 9 };
	const storage = legacyStorage(JSON.stringify([report('a'), queued, { nope: true }]));
	const store = memory();

	await adoptLegacy(storage, 'k', store, 42);

	expect(storage.getItem('k')).toBeNull();
	expect(await readOutbox(store)).toEqual([
		queued,
		{ envelope: report('a'), queuedAt: 42, attempts: 0 },
	]);
	const seen: string[] = [];
	await flush(store, async (e) => void seen.push(e.id), { now: () => 100 });
	expect(seen).toEqual(['b', 'a']);
});

test('the old queue stays in localStorage until every report is stored', async () => {
	const old = JSON.stringify([report('a')]);
	const storage = legacyStorage(old);
	await adoptLegacy(storage, 'k', memory([], true));
	expect(storage.getItem('k')).toBe(old);

	const corrupt = legacyStorage('not json');
	await adoptLegacy(corrupt, 'k', memory());
	expect(corrupt.getItem('k')).toBeNull();
});

test('a failed send is stored with its error, attempt and backoff', async () => {
	const store = memory();
	await enqueue(store, report('a'), new TypeError('Failed to fetch'), 1000);
	expect(await readOutbox(store, 1000)).toEqual([
		{
			envelope: report('a'),
			queuedAt: 1000,
			attempts: 1,
			triedAt: 1000,
			nextAt: 1000 + backoff(1),
			error: { message: 'Failed to fetch', network: true },
		},
	]);
});

test('malformed metadata falls back to safe defaults', async () => {
	const store = memory([
		{ envelope: report('a'), attempts: 'x', queuedAt: null, error: { message: 3 } },
	]);
	expect(await readOutbox(store, 5)).toEqual([{ envelope: report('a'), queuedAt: 5, attempts: 0 }]);
});

test('backoff doubles and is capped', async () => {
	expect([1, 2, 3, 4].map(backoff)).toEqual([30_000, 60_000, 120_000, 240_000]);
	expect(backoff(50)).toBe(BACKOFF_CAP);
});

test('entries are not retried before they are due, unless forced', async () => {
	const store = memory();
	await enqueue(store, report('a'), new SendError('down', true), 0);
	const seen: string[] = [];
	const send = async (e: Envelope) => void seen.push(e.id);

	expect(await flush(store, send, { now: () => backoff(1) - 1 })).toEqual([]);
	expect(seen).toEqual([]);
	await flush(store, send, { now: () => 1, force: true });
	expect(seen).toEqual(['a']);
});

test('a retryable failure keeps the report and pushes back its next try', async () => {
	const store = memory();
	await enqueue(store, report('a'), new SendError('down', true), 0);
	let t = backoff(1);
	await flush(
		store,
		async () => {
			throw new SendError('the server answered 503', true, { status: 503, detail: 'busy' });
		},
		{ now: () => t },
	);
	expect((await readOutbox(store, t))[0]).toMatchObject({
		attempts: 2,
		triedAt: t,
		nextAt: t + backoff(2),
		error: { status: 503, message: 'busy' },
	});
	t += 1;
	await flush(
		store,
		async () => {
			throw new SendError('slow down', true, { status: 429, retryAfter: 3_600_000 });
		},
		{ now: () => t, force: true },
	);
	expect((await readOutbox(store, t))[0]?.nextAt).toBe(t + 3_600_000);
});

test('a stuck entry does not block the ones behind it', async () => {
	const store = memory();
	await enqueue(store, report('stuck'));
	await enqueue(store, report('fine'));
	const outcomes = await flush(store, async (e) => {
		if (e.id === 'stuck') throw new SendError('down', true, { status: 503 });
	});
	expect(outcomes.map((o) => [o.envelope.id, o.state])).toEqual([['fine', 'sent']]);
	expect((await readOutbox(store)).map((e) => e.envelope.id)).toEqual(['stuck']);
});

test('a refused report is reported as rejected, kept, and tried again more slowly', async () => {
	const store = memory();
	await enqueue(store, report('a'), undefined, 0);
	const refuse = async () => {
		throw new SendError('the server answered 507', false, { status: 507, detail: 'full' });
	};
	const error = { status: 507, message: 'full' };
	expect(await flush(store, refuse, { now: () => 0 })).toEqual([
		{ state: 'rejected', envelope: report('a'), error },
	]);
	const [kept] = await readOutbox(store);
	expect(kept).toMatchObject({ envelope: report('a'), refused: true, attempts: 1, error });
	expect(kept?.nextAt).toBe(refusedBackoff(1));

	const outcomes = await flush(store, async () => {}, { now: () => refusedBackoff(1) });
	expect(outcomes.map((o) => o.state)).toEqual(['sent']);
	expect(store.entries.size).toBe(0);
});

test('no number of failures and no age removes a report', async () => {
	const store = memory();
	for (const id of ['500', '503', '400', 'network']) await enqueue(store, report(id), undefined, 0);
	const fail = async (e: Envelope) => {
		if (e.id === 'network') throw new TypeError('Failed to fetch');
		const status = Number(e.id);
		throw new SendError('x', status >= 500, { status });
	};
	const DAY = 86_400_000;
	for (let day = 0; day < 40; day++)
		await flush(store, fail, { force: true, now: () => day * DAY });
	const kept = await readOutbox(store);
	expect(kept.map((e) => e.attempts)).toEqual([40, 40, 40, 40]);
	expect(kept.every((e) => (e.nextAt ?? 0) <= 40 * DAY)).toBe(true);

	const outcomes = await flush(store, async () => {}, { now: () => 40 * DAY });
	expect(outcomes.map((o) => o.state)).toEqual(['sent', 'sent', 'sent', 'sent']);
});

test('a report is stored before its first send, and left to that send for a while', async () => {
	const store = memory();
	expect(await reserve(store, report('a'), 0)).toBe(true);
	const seen: string[] = [];
	const send = async (e: Envelope) => void seen.push(e.id);
	await flush(store, send, { now: () => SEND_LEASE - 1 });
	await flush(store, send, { now: () => 1, force: true, except: 'a' });
	expect(seen).toEqual([]);
	await flush(store, send, { now: () => SEND_LEASE });
	expect(seen).toEqual(['a']);
});

test('one entry can be retried or discarded on its own', async () => {
	const store = memory();
	for (const id of ['a', 'b', 'c'])
		await enqueue(store, report(id), new SendError('down', true), 0);
	const seen: string[] = [];
	await flush(store, async (e) => void seen.push(e.id), {
		only: 'b',
		force: true,
		now: () => 1,
	});
	expect(seen).toEqual(['b']);
	await discard(store, 'a');
	expect((await readOutbox(store)).map((e) => e.envelope.id)).toEqual(['c']);
});

test('nextDue is the earliest next try', async () => {
	expect(nextDue([])).toBeNull();
	const base = { envelope: report('a'), queuedAt: 0, attempts: 1 };
	expect(
		nextDue([
			{ ...base, nextAt: 50 },
			{ ...base, nextAt: 20 },
		]),
	).toBe(20);
	expect(nextDue([{ ...base, nextAt: 50 }, base])).toBe(0);
});

test('failureOf explains network errors and keeps the server message', async () => {
	expect(failureOf(new TypeError('Failed to fetch'))).toEqual({
		message: 'Failed to fetch',
		network: true,
	});
	expect(failureOf(new SendError('blocked', true, { network: true }))).toEqual({
		message: 'blocked',
		network: true,
	});
	expect(failureOf(new SendError('the server answered 507', false, { status: 507 }))).toEqual({
		message: '',
		status: 507,
	});
	expect(failureOf('nope')).toEqual({ message: 'nope' });
});

test('Retry-After is read as seconds or a date', async () => {
	expect(retryAfterOf('120')).toBe(120_000);
	expect(retryAfterOf(new Date(61_000).toUTCString(), 1000)).toBe(60_000);
	expect(retryAfterOf(null)).toBeUndefined();
	expect(retryAfterOf('soon')).toBeUndefined();
	expect(retryAfterOf('0')).toBeUndefined();
});

test('enqueue reports failure when the queue is full or nothing can be written', async () => {
	const store = memory();
	for (let i = 0; i < OUTBOX_MAX; i++) expect(await enqueue(store, report(`r${i}`))).toBe(true);
	expect(await enqueue(store, report('r5'))).toBe(false);
	expect(await enqueue(memory([], true), report('a'))).toBe(false);
});

test('corrupt or invalid queue entries are ignored', async () => {
	const store = memory([{ nope: true }, { envelope: { id: 1 } }, report('ok')]);
	const seen: string[] = [];
	await flush(store, async (e) => void seen.push(e.id));
	expect(seen).toEqual(['ok']);

	const broken = { ...memory(), all: () => Promise.reject(new Error('no database')) };
	expect(await flush(broken, async () => {})).toEqual([]);
});

test.describe('httpTransport', () => {
	const realFetch = globalThis.fetch;
	test.afterEach(() => {
		globalThis.fetch = realFetch;
	});
	const answer = (status: number, body: string) => {
		const calls: { url: string; init: RequestInit }[] = [];
		globalThis.fetch = (async (url: string, init: RequestInit) => {
			calls.push({ url, init });
			return new Response(body, { status, headers: { 'content-type': 'application/json' } });
		}) as typeof fetch;
		return calls;
	};
	const failure = async (status: number, body: string) => {
		answer(status, body);
		try {
			await httpTransport('https://hmm.test', 'app')(sample());
		} catch (err) {
			return err as SendError;
		}
		throw new Error('the transport did not throw');
	};

	test('posts the envelope with the project key and no credentials', async () => {
		const calls = answer(202, '{}');
		await httpTransport('https://hmm.test//', 'app')(sample());
		expect(calls).toHaveLength(1);
		expect(calls[0]?.url).toBe('https://hmm.test/v1/reports');
		expect(calls[0]?.init).toMatchObject({
			method: 'POST',
			credentials: 'omit',
			headers: { 'x-hmm-key': 'app' },
		});
	});

	test('a web page answered with 200 is not a delivery', async () => {
		globalThis.fetch = (async () =>
			new Response('<!doctype html><title>Sign in</title>', {
				status: 200,
				headers: { 'content-type': 'text/html; charset=utf-8' },
			})) as typeof fetch;
		const err = await httpTransport('https://hmm.test', 'app')(sample()).catch((e) => e);
		expect(err).toBeInstanceOf(SendError);
		expect(err).toMatchObject({ retryable: true, status: 200 });
	});

	test('a permanent rejection carries the status and the server message', async () => {
		const err = await failure(403, JSON.stringify({ error: 'unknown project' }));
		expect(err).toBeInstanceOf(SendError);
		expect(err).toMatchObject({ retryable: false, status: 403, detail: 'unknown project' });
		expect(err.message).toBe('the server answered 403: unknown project');
	});

	test('a rejection without a readable body still has its status', async () => {
		for (const body of ['<html>nope</html>', '', '{"error": 42}']) {
			const err = await failure(400, body);
			expect(err).toMatchObject({ retryable: false, status: 400, detail: undefined });
			expect(err.message).toBe('the server answered 400');
		}
	});

	test('server errors, timeouts and rate limits are retryable', async () => {
		for (const status of [500, 503, 408, 429]) {
			const err = await failure(status, JSON.stringify({ error: 'busy' }));
			expect(err).toMatchObject({ retryable: true, status, detail: 'busy' });
		}
	});

	test('a full storage budget and other permanent 5xx are not retried', async () => {
		for (const status of [501, 507]) {
			const err = await failure(status, JSON.stringify({ error: 'storage budget reached' }));
			expect(err).toMatchObject({ retryable: false, status, detail: 'storage budget reached' });
		}
	});

	test('Retry-After is carried on the error', async () => {
		globalThis.fetch = (async () =>
			new Response('', { status: 503, headers: { 'retry-after': '90' } })) as typeof fetch;
		const err = await httpTransport('https://hmm.test', 'app')(sample()).catch((e) => e);
		expect(err).toMatchObject({ retryable: true, status: 503, retryAfter: 90_000 });
	});

	test('a request that never gets a response is a retryable network error', async () => {
		globalThis.fetch = (async () => {
			throw new TypeError('Failed to fetch');
		}) as typeof fetch;
		const err = await httpTransport('https://hmm.test', 'app')(sample()).catch((e) => e);
		expect(err).toBeInstanceOf(SendError);
		expect(err).toMatchObject({ retryable: true, network: true, message: 'Failed to fetch' });
		expect(err.status).toBeUndefined();
	});
});
