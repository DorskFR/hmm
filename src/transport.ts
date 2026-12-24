import { type Envelope, validateEnvelope } from './envelope.ts';
import type { OutboxStore } from './outbox-store.ts';

export type Transport = (envelope: Envelope) => Promise<void>;

export class SendError extends Error {
	retryable: boolean;
	status?: number;
	detail?: string;
	/** True when no HTTP response came back at all. */
	network?: boolean;
	/** Milliseconds the server asked to wait, from `Retry-After`. */
	retryAfter?: number;
	constructor(
		message: string,
		retryable: boolean,
		info: { status?: number; detail?: string; network?: boolean; retryAfter?: number } = {},
	) {
		super(message);
		this.name = 'SendError';
		this.retryable = retryable;
		this.status = info.status;
		this.detail = info.detail;
		this.network = info.network;
		this.retryAfter = info.retryAfter;
	}
}

async function detailOf(res: Response): Promise<string | undefined> {
	try {
		const body: unknown = await res.json();
		const error = (body as { error?: unknown } | null)?.error;
		return typeof error === 'string' && error ? error.slice(0, 300) : undefined;
	} catch {
		return undefined;
	}
}

export function retryAfterOf(value: string | null, now = Date.now()): number | undefined {
	if (!value) return undefined;
	const seconds = Number(value);
	const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
	return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

/** Long enough for a full report on a slow line; without it a silent server blocks every retry. */
const SEND_TIMEOUT = 180_000;
const PERMANENT_5XX = new Set([501, 505, 507, 508]);

export function httpTransport(endpoint: string, projectKey: string): Transport {
	const url = `${endpoint.replace(/\/+$/, '')}/v1/reports`;
	return async (envelope) => {
		let res: Response;
		try {
			res = await fetch(url, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-hmm-key': projectKey },
				body: JSON.stringify(envelope),
				credentials: 'omit',
				signal: AbortSignal.timeout(SEND_TIMEOUT),
			});
		} catch (err) {
			throw new SendError(err instanceof Error ? err.message : String(err), true, {
				network: true,
			});
		}
		const { status } = res;
		if (res.ok) {
			// A gateway or sign-in page in front of the server can answer 200 without passing it on.
			if (!/^text\/html\b/i.test(res.headers.get('content-type') ?? '')) return;
			const detail = 'A web page came back instead of a confirmation.';
			throw new SendError(detail, true, { status, detail });
		}
		const retryable =
			(status >= 500 && !PERMANENT_5XX.has(status)) || status === 408 || status === 429;
		const detail = await detailOf(res);
		throw new SendError(`the server answered ${status}${detail ? `: ${detail}` : ''}`, retryable, {
			status,
			detail,
			retryAfter: retryAfterOf(res.headers.get('retry-after')),
		});
	};
}

export const isRetryable = (err: unknown) =>
	(err as { retryable?: unknown } | null)?.retryable !== false;

export type SendFailure = { message: string; status?: number; network?: boolean };

export function failureOf(err: unknown): SendFailure {
	if (err instanceof SendError) {
		const failure: SendFailure = { message: err.status ? (err.detail ?? '') : err.message };
		if (err.status) failure.status = err.status;
		if (err.network) failure.network = true;
		return failure;
	}
	if (err instanceof TypeError) return { message: err.message, network: true };
	return { message: err instanceof Error ? err.message : String(err) };
}

export type Pending = {
	envelope: Envelope;
	queuedAt: number;
	attempts: number;
	triedAt?: number;
	nextAt?: number;
	error?: SendFailure;
	/** The server's last answer was a refusal, not a failure. */
	refused?: boolean;
};

export type Outcome = {
	/** A `rejected` report is still in the outbox. */
	state: 'sent' | 'rejected';
	envelope: Envelope;
	error?: SendFailure;
};

export const OUTBOX_MAX = 20;
/** How long the other tabs leave a stored report to the panel that is sending it. */
export const SEND_LEASE = SEND_TIMEOUT + 60_000;
const BACKOFF_BASE = 30_000;
export const BACKOFF_CAP = 15 * 60_000;
const HOUR = 60 * 60_000;
const RETRY_AFTER_CAP = HOUR;

export const backoff = (attempts: number) =>
	Math.min(BACKOFF_CAP, BACKOFF_BASE * 2 ** Math.max(0, attempts - 1));

/** Refusals can end too: a full budget is raised, a missing project is added. */
export const refusedBackoff = (attempts: number) =>
	Math.min(24 * HOUR, HOUR * 2 ** Math.max(0, attempts - 1));

const delayOf = (attempts: number, err: unknown) =>
	Math.max(
		isRetryable(err) ? backoff(attempts) : refusedBackoff(attempts),
		Math.min(RETRY_AFTER_CAP, (err instanceof SendError && err.retryAfter) || 0),
	);

const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);

function failureFrom(raw: unknown): SendFailure | undefined {
	const f = raw as Partial<SendFailure> | null;
	if (!f || typeof f.message !== 'string') return undefined;
	const failure: SendFailure = { message: f.message.slice(0, 500) };
	if (finite(f.status)) failure.status = f.status;
	if (f.network === true) failure.network = true;
	return failure;
}

/** Plain envelopes are what 0.9.0 and earlier stored; they read as new and never tried. */
function entryOf(raw: unknown, now: number): Pending | null {
	if (validateEnvelope(raw).ok) {
		return { envelope: raw as Envelope, queuedAt: now, attempts: 0 };
	}
	const r = raw as Partial<Pending> | null;
	if (!r || typeof r !== 'object' || !validateEnvelope(r.envelope).ok) return null;
	const entry: Pending = {
		envelope: r.envelope as Envelope,
		queuedAt: finite(r.queuedAt) ? r.queuedAt : now,
		attempts: finite(r.attempts) && r.attempts > 0 ? Math.floor(r.attempts) : 0,
	};
	if (finite(r.triedAt)) entry.triedAt = r.triedAt;
	if (finite(r.nextAt)) entry.nextAt = r.nextAt;
	const error = failureFrom(r.error);
	if (error) entry.error = error;
	if (r.refused === true) entry.refused = true;
	return entry;
}

export async function readOutbox(store: OutboxStore, now = Date.now()): Promise<Pending[]> {
	try {
		const raw = await store.all();
		return raw
			.flatMap((entry) => entryOf(entry, now) ?? [])
			.sort((a, b) => a.queuedAt - b.queuedAt);
	} catch {
		return [];
	}
}

const edit = (store: OutboxStore, id: string, change: (e: Pending) => Pending | null) =>
	store
		.change(id, (raw) => {
			const entry = entryOf(raw, Date.now());
			return entry && change(entry);
		})
		.catch(() => {});

function failed(entry: Pending, err: unknown, now: number): Pending {
	const { refused: _, ...rest } = entry;
	const attempts = entry.attempts + 1;
	return {
		...rest,
		attempts,
		triedAt: now,
		nextAt: now + delayOf(attempts, err),
		error: failureOf(err),
		...(isRetryable(err) ? {} : { refused: true }),
	};
}

async function put(store: OutboxStore, entry: Pending, now: number): Promise<boolean> {
	if ((await readOutbox(store, now)).length >= OUTBOX_MAX) return false;
	return store.add(entry);
}

/** Stores a report whose send just failed with `err`. False when the outbox is full or cannot be written. */
export function enqueue(
	store: OutboxStore,
	envelope: Envelope,
	err?: unknown,
	now = Date.now(),
): Promise<boolean> {
	const entry: Pending = { envelope, queuedAt: now, attempts: 0 };
	return put(store, err === undefined ? entry : failed(entry, err, now), now);
}

/** Stores a report that is about to be sent, so that a reload or a crash meanwhile cannot lose it. */
export const reserve = (store: OutboxStore, envelope: Envelope, now = Date.now()) =>
	put(store, { envelope, queuedAt: now, attempts: 0, nextAt: now + SEND_LEASE }, now);

export const postpone = (store: OutboxStore, id: string, err: unknown, now = Date.now()) =>
	edit(store, id, (entry) => failed(entry, err, now));

export const discard = (store: OutboxStore, id: string) => edit(store, id, () => null);

/**
 * Moves the reports that 0.14 and earlier kept in `localStorage`. The old key goes only once every
 * report is stored, so a failure loses nothing and the next visit tries again.
 */
export async function adoptLegacy(
	storage: Storage,
	key: string,
	store: OutboxStore,
	now = Date.now(),
): Promise<void> {
	try {
		const raw = storage.getItem(key);
		if (raw === null) return;
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch {}
		for (const [i, old] of (Array.isArray(parsed) ? parsed : []).entries()) {
			const entry = entryOf(old, now + i);
			if (entry && !(await store.add(entry))) return;
		}
		storage.removeItem(key);
	} catch {}
}

export type FlushOptions = {
	force?: boolean;
	only?: string;
	/** Left alone: another send of this report is under way. */
	except?: string;
	now?: () => number;
};

/** Sends every due entry; a failing entry stays and never blocks the ones after it. */
export async function flush(
	store: OutboxStore,
	transport: Transport,
	{ force = false, only, except, now = Date.now }: FlushOptions = {},
): Promise<Outcome[]> {
	const outcomes: Outcome[] = [];
	for (const { envelope, nextAt = 0 } of await readOutbox(store, now())) {
		if ((only && envelope.id !== only) || envelope.id === except) continue;
		if (!force && nextAt > now()) continue;
		try {
			await transport(envelope);
		} catch (err) {
			await postpone(store, envelope.id, err, now());
			if (!isRetryable(err)) outcomes.push({ state: 'rejected', envelope, error: failureOf(err) });
			continue;
		}
		await discard(store, envelope.id);
		outcomes.push({ state: 'sent', envelope });
	}
	return outcomes;
}

export const nextDue = (queue: Pending[]) =>
	queue.length ? Math.min(...queue.map((e) => e.nextAt ?? 0)) : null;
