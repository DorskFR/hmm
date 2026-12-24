<script lang="ts">
	import {
		Badge,
		Button,
		Callout,
		Card,
		Cluster,
		CodeBlock,
		Disclosure,
		EmptyState,
		Field,
		FileButton,
		Heading,
		IconButton,
		KeyValue,
		type KeyValueRow,
		Stack,
		Text,
		Textarea,
	} from '@dorsk/tsumikit';
	import { onMount, tick, untrack } from 'svelte';
	import { register } from './controller.svelte.ts';
	import { clamp, type Options, readable, setupOf, shortUrl, storageOf, uid } from './core.ts';
	import { type Draft, emptyDraft, isEmpty, loadDraft, saveDraft } from './draft.ts';
	import {
		type Attachment,
		type ElementItem,
		ENVELOPE_VERSION,
		type Envelope,
		type Item,
		LIMITS,
		imageChars,
		validateEnvelope,
	} from './envelope.ts';
	import { describeElement, labelOf } from './inspect.ts';
	import Launcher from './Launcher.svelte';
	import {
		type Anchor,
		type Corner,
		fitSpot,
		moveTo,
		type Placement,
		panelOrigin,
		placementFor,
		shiftPlacement,
		resolveLauncher,
		type Spot,
	} from './launcher.ts';
	import { type Texts, textsOf } from './labels.ts';
	import { followModals } from './modal-layer.ts';
	import { idbOutbox, type OutboxStore } from './outbox-store.ts';
	import { loadSpot, saveSpot, spotKey } from './placement-store.ts';
	import { elementAt, type Step, stepFrom } from './picker.ts';
	import { redactEnvelope } from './redact.ts';
	import { capture, fromFile, preload, type Shot, TooLarge } from './shot.ts';
	import {
		adoptLegacy,
		BACKOFF_CAP,
		discard as discardPending,
		failureOf,
		flush,
		isRetryable,
		nextDue,
		type Pending,
		postpone,
		readOutbox,
		reserve,
		type SendFailure,
	} from './transport.ts';
	import { VERSION } from './version.ts';

	let {
		projectKey,
		endpoint,
		transport,
		context,
		beforeSend,
		launcher = true,
		position,
		labels,
		outbox: keepsOutbox = true,
		onSent,
		launcherContent,
		open = $bindable(false),
	}: Options & { open?: boolean } = $props();

	const L = $derived(textsOf(labels));
	const setup = $derived(setupOf({ projectKey, endpoint, transport }));
	const deliver = $derived(setup.transport);
	const enabled = $derived(deliver !== null);
	const draftKey = $derived(`hmm:draft:${projectKey}`);
	const legacyKey = $derived(`hmm:outbox:${projectKey}`);
	const resolved = $derived(resolveLauncher(launcher, position));
	const spotStorageKey = $derived(
		spotKey(resolved?.storageKey, globalThis.location?.origin ?? '', projectKey),
	);
	const screen = () =>
		typeof document === 'undefined'
			? { width: 0, height: 0 }
			: {
					width: document.documentElement.clientWidth,
					height: document.documentElement.clientHeight,
				};
	let stored = $state.raw<Spot | null>(
		untrack(() => loadSpot(storageOf(() => localStorage), spotStorageKey)),
	);
	let viewport = $state.raw(screen());
	let launcherSize = $state.raw({ width: 0, height: 0 });
	let status = $state('');
	const userSpot = $derived(
		stored && resolved?.movable ? fitSpot(stored, resolved, viewport, launcherSize) : null,
	);
	const placed = $derived(resolved && moveTo(resolved, userSpot, viewport));

	let host = $state<HTMLElement>();
	let launcherEl = $state<HTMLElement>();
	let panelEl = $state<HTMLElement>();
	let at = $state<Corner | null>(null);
	let spot = $state<{ left: number; top: number } | null>(null);
	let opener: HTMLElement | null = null;
	const EDGE_MARGIN = 16;
	const AUTO_CLOSE_MS = 3000;
	const STORE_WAIT_MS = 3000;
	let session: Storage | null = null;
	let local: Storage | null = null;
	let store: OutboxStore | null = null;
	let frame = 0;

	let ready = $state(false);
	let draft = $state<Draft>(emptyDraft());
	let view = $state<'edit' | 'review' | 'done' | 'activity'>('edit');
	let dropping = $state(false);
	let busy = $state<'' | 'capture' | 'send'>('');
	let error = $state('');
	let message = $state('');
	let result = $state<'sent' | 'saved' | 'refused'>('sent');
	const delivered = $derived(result === 'sent');
	let sending = $state<string | null>(null);
	let holding = $state(false);
	let pending = $state.raw<Envelope | null>(null);
	let picking = $state(false);
	let outline = $state.raw<DOMRect | null>(null);
	let pins = $state.raw<{ n: number; x: number; y: number }[]>([]);

	type PlainLabel = { [K in keyof Texts]: Texts[K] extends string ? K : never }[keyof Texts];
	type Logged = {
		id: string;
		at: number;
		excerpt: string;
		attachments: number;
		state: 'sent' | 'rejected' | 'pending' | 'discarded';
		error?: SendFailure;
	};
	let outbox = $state.raw<Pending[]>([]);
	let history = $state.raw<Logged[]>([]);
	const settled = $derived(history.filter((h) => !outbox.some((e) => e.envelope.id === h.id)));
	let failure = $state.raw<SendFailure | null>(null);
	let retrying = $state<string | null>(null);
	let chain = Promise.resolve();
	let timer = 0;
	let live = false;

	const empty = $derived(isEmpty(draft));
	const rows = $derived<KeyValueRow[]>(
		pending?.page ? [{ label: L.page, value: shortUrl(pending.page.url) }] : [],
	);
	const ids = { title: uid(), comment: uid(), attach: uid() };
	const waiting = $derived(L.pendingCount({ n: outbox.length }));

	const STATES: Record<Logged['state'], { label: PlainLabel; tone: 'ok' | 'danger' | 'warn' | 'muted' }> =
		{
			sent: { label: 'stateSent', tone: 'ok' },
			rejected: { label: 'stateRejected', tone: 'danger' },
			pending: { label: 'statePending', tone: 'warn' },
			discarded: { label: 'stateDiscarded', tone: 'muted' },
		};
	function when(t: number) {
		const date = new Date(t);
		return date.toDateString() === new Date().toDateString()
			? date.toLocaleTimeString(undefined, { timeStyle: 'medium' })
			: date.toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
	}
	const excerptOf = (e: Envelope) => e.comment || e.items.find((i) => i.comment)?.comment || '';

	function failureText(f: SendFailure) {
		if (f.network) return f.message ? `${L.errorNetwork} (${f.message})` : L.errorNetwork;
		const head = f.status ? L.errorStatus({ status: f.status }) : '';
		return [head, f.message].filter(Boolean).join(' ');
	}

	function metaOf(entry: Pending) {
		const parts = [
			L.queuedAt({ time: when(entry.queuedAt) }),
			L.attachments({ n: entry.envelope.attachments.length }),
			L.attempts({ n: entry.attempts }),
		];
		if (entry.triedAt) parts.push(L.lastTry({ time: when(entry.triedAt) }));
		if (entry.nextAt && entry.nextAt > Date.now())
			parts.push(L.nextTry({ time: when(entry.nextAt) }));
		return parts.join(' · ');
	}

	function note(envelope: Envelope, state: Logged['state'], error?: SendFailure) {
		const record: Logged = {
			id: envelope.id,
			at: Date.now(),
			excerpt: excerptOf(envelope),
			attachments: envelope.attachments.length,
			state,
		};
		if (error) record.error = error;
		history = [record, ...history.filter((h) => h.id !== envelope.id)];
	}

	async function refresh() {
		const from = store;
		const queue = from ? await readOutbox(from) : [];
		if (from !== store) return;
		outbox = queue;
		schedule();
	}

	function schedule() {
		clearTimeout(timer);
		const due = nextDue(outbox);
		if (!live || due === null) return;
		const wait = Math.min(BACKOFF_CAP, Math.max(1000, due - Date.now()));
		timer = window.setTimeout(() => void retry(), wait);
	}

	function retry(options: { force?: boolean; only?: string } = {}) {
		chain = chain.then(async () => {
			const from = store;
			const send = deliver;
			if (!from || !send || !live) return;
			const outcomes = await flush(from, send, { ...options, except: sending ?? undefined }).catch(() => []);
			for (const { envelope, state, error } of outcomes) {
				note(envelope, state, error);
				if (state === 'rejected' && error) rejected(error);
			}
			if (outcomes.some((o) => o.state === 'sent')) status = L.sentLater;
			await refresh();
		});
		return chain;
	}

	async function retryNow(only?: string) {
		if (retrying) return;
		retrying = only ?? '*';
		await retry({ force: true, only });
		retrying = null;
	}

	async function drop(entry: Pending) {
		if (!store) return;
		await discardPending(store, entry.envelope.id);
		note(entry.envelope, 'discarded', entry.error);
		await refresh();
	}

	const titleOf = (item: Item) => (item.type === 'element' ? labelOf(item.target) : L.screenshot);
	const imageOf = (attachments: Attachment[], item: Item) => {
		const found = attachments.find((a) => a.id === item.attachment);
		return found && `data:image/png;base64,${found.data}`;
	};
	const part = (selector: string) => host?.querySelector<HTMLElement>(selector);

	function placePins() {
		if (!open || picking || view !== 'edit') {
			pins = [];
			return;
		}
		pins = draft.items.flatMap((item, i) => {
			if (item.type !== 'element' || item.url !== location.href) return [];
			let target: Element | null = null;
			try {
				target = document.querySelector(item.target.selector);
			} catch {}
			const r = target?.getBoundingClientRect();
			if (!r || (!r.width && !r.height)) return [];
			return [{ n: i + 1, x: Math.max(0, r.left - 8), y: Math.max(0, r.top - 8) }];
		});
	}

	function removeItem(item: Item) {
		draft.items = draft.items.filter((i) => i.id !== item.id);
		draft.attachments = draft.attachments.filter((a) => a.id !== item.attachment);
	}

	function removeImage(item: ElementItem) {
		draft.attachments = draft.attachments.filter((a) => a.id !== item.attachment);
		delete item.attachment;
	}

	function attach(shot: Shot): string {
		const attachment: Attachment = { id: uid(), mime: 'image/png', ...shot };
		draft.attachments.push(attachment);
		return attachment.id;
	}

	async function focusItem(id: string) {
		await tick();
		part(`[data-item="${id}"]`)?.focus();
	}

	const STEPS: Record<string, Step> = {
		Tab: 'next',
		ArrowUp: 'parent',
		ArrowDown: 'child',
	};
	let candidate: Element | null = null;

	function beginPick() {
		if (busy) return;
		error = draft.items.length >= LIMITS.items ? L.full : '';
		picking = !error;
	}

	function onMove(event: MouseEvent) {
		if (!host) return;
		candidate = elementAt(document, host, event.clientX, event.clientY);
		outline = candidate?.getBoundingClientRect() ?? null;
	}

	function onPickKey(event: KeyboardEvent) {
		if (event.metaKey || event.ctrlKey || event.altKey) return;
		const step = event.key === 'Tab' && event.shiftKey ? 'previous' : STEPS[event.key];
		if (!step && event.key !== 'Escape' && event.key !== 'Enter') return;
		event.preventDefault();
		event.stopPropagation();
		if (event.key === 'Escape') {
			picking = false;
			void tick().then(() => part('[data-id="pick"]')?.focus());
		} else if (step && host) {
			const scope = host.closest('dialog') ?? document.body;
			candidate = stepFrom(candidate, step, scope, host);
			candidate?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
			outline = candidate?.getBoundingClientRect() ?? null;
			status = candidate ? labelOf(describeElement(candidate)) : '';
		} else if (candidate && !event.repeat) {
			const target = candidate;
			picking = false;
			void addElement(target);
		}
	}

	function onPick(event: MouseEvent) {
		event.preventDefault();
		event.stopPropagation();
		const target = host && elementAt(document, host, event.clientX, event.clientY);
		if (!target) return;
		picking = false;
		void addElement(target);
	}

	async function addElement(target: Element) {
		if (!host) return;
		const item: ElementItem = {
			id: uid(),
			type: 'element',
			url: location.href,
			comment: '',
			target: describeElement(target),
		};
		busy = 'capture';
		error = '';
		if (draft.attachments.length < LIMITS.attachments) {
			try {
				item.attachment = attach(await capture(window, target, host, roomLeft()));
			} catch (err) {
				console.warn('[hmm] screenshot failed', err);
				if (err instanceof TooLarge) error = L.tooLarge;
			}
		}
		draft.items.push(item);
		busy = '';
		await focusItem(item.id);
	}

	const roomLeft = () => LIMITS.attachmentsChars - imageChars(draft.attachments);

	function roomForImage() {
		error =
			draft.items.length >= LIMITS.items || draft.attachments.length >= LIMITS.attachments
				? L.full
				: '';
		return !error;
	}

	async function addImage(take: () => Promise<Shot>, failed: string): Promise<boolean> {
		if (busy || !roomForImage()) return false;
		busy = 'capture';
		let added = false;
		try {
			const id = uid();
			const attachment = attach(await take());
			draft.items.push({ id, type: 'screenshot', url: location.href, comment: '', attachment });
			void focusItem(id);
			added = true;
		} catch (err) {
			console.warn('[hmm] image failed', err);
			error = err instanceof TooLarge ? L.tooLarge : failed;
		}
		busy = '';
		return added;
	}

	function addShot() {
		const exclude = host;
		if (exclude) void addImage(() => capture(window, null, exclude, roomLeft()), L.shotFailed);
	}

	async function addFiles(files: File[]) {
		for (const file of files) {
			if (!(await addImage(() => fromFile(file, roomLeft()), L.uploadFailed))) return;
		}
	}

	const carriesFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes('Files');

	function onDragOver(event: DragEvent) {
		if (!carriesFiles(event)) return;
		event.preventDefault();
		const accepted = view === 'edit' && !busy;
		if (event.dataTransfer) event.dataTransfer.dropEffect = accepted ? 'copy' : 'none';
		dropping = accepted;
	}

	function onDragLeave(event: DragEvent) {
		const to = event.relatedTarget;
		if (!(to instanceof Node && panelEl?.contains(to))) dropping = false;
	}

	function onDrop(event: DragEvent) {
		if (!carriesFiles(event)) return;
		event.preventDefault();
		dropping = false;
		if (view === 'edit') void addFiles([...(event.dataTransfer?.files ?? [])]);
	}

	async function build(): Promise<Envelope | null> {
		const { comment, items, attachments } = $state.snapshot(draft) as Draft;
		const used = new Set(items.map((item) => item.attachment));
		const envelope: Envelope = {
			v: ENVELOPE_VERSION,
			id: uid(),
			kind: 'feedback',
			project: projectKey,
			createdAt: new Date().toISOString(),
			client: { name: '@dorsk/hmm', version: VERSION },
			page: {
				url: location.href,
				title: document.title.slice(0, 300),
				viewport: { width: innerWidth, height: innerHeight },
				userAgent: navigator.userAgent.slice(0, 400),
				language: navigator.language.slice(0, 50),
			},
			context: (await context?.()) ?? {},
			comment: comment.trim(),
			items,
			attachments: attachments.filter((a) => used.has(a.id)),
		};
		const clean = clamp(redactEnvelope(envelope));
		return beforeSend ? await beforeSend(clean) : clean;
	}

	async function review() {
		if (busy || empty) return;
		error = '';
		pending = null;
		try {
			const envelope = await build();
			if (!envelope) error = L.blocked;
			else {
				const check = validateEnvelope(envelope);
				if (check.ok) pending = envelope;
				else {
					console.warn('[hmm] invalid report', check.errors);
					error =
						imageChars(envelope.attachments) > LIMITS.attachmentsChars ? L.tooLarge : L.failed;
				}
			}
		} catch (err) {
			console.warn('[hmm] could not build the report', err);
			error = L.failed;
		}
		if (pending) view = 'review';
	}

	function finish(outcome: typeof result) {
		pending = null;
		draft = emptyDraft();
		result = outcome;
		message = { sent: L.sent, saved: L.queued, refused: `${L.rejected} ${L.kept}` }[outcome];
		holding = false;
		view = 'done';
	}

	function rejected(f: SendFailure) {
		const status = f.status ? ` (${f.status})` : '';
		console.error(
			`[hmm] the report for project "${projectKey}" from ${location.origin} was rejected${status}: ${f.message || 'no reason given'}`,
		);
	}

	/** A database that never answers must not hold back the send. */
	const storedFirst = (outbox: OutboxStore, envelope: Envelope) =>
		Promise.race([
			reserve(outbox, envelope),
			new Promise<false>((resolve) => setTimeout(resolve, STORE_WAIT_MS, false)),
		]);

	async function send() {
		const envelope = pending;
		if (!envelope || busy || !deliver) return;
		busy = 'send';
		error = '';
		const from = store;
		const saved = !!from && (await storedFirst(from, envelope));
		if (saved) sending = envelope.id;
		try {
			await deliver(envelope);
			note(envelope, 'sent');
			finish('sent');
			if (from) void discardPending(from, envelope.id).then(refresh);
		} catch (err) {
			await failedSend(envelope, err, saved ? from : null);
			return;
		} finally {
			sending = null;
			busy = '';
		}
		onSent?.(envelope);
	}

	async function failedSend(envelope: Envelope, err: unknown, from: OutboxStore | null) {
		const retryable = isRetryable(err);
		const reason = failureOf(err);
		if (retryable) console.warn('[hmm] sending failed', err);
		else rejected(reason);
		const tooLarge = reason.status === 413;
		if (from && !tooLarge) {
			await postpone(from, envelope.id, err);
			failure = reason;
			note(envelope, retryable ? 'pending' : 'rejected', reason);
			await refresh();
			finish(retryable ? 'saved' : 'refused');
			return;
		}
		if (from) await discardPending(from, envelope.id);
		if (!retryable) note(envelope, 'rejected', reason);
		error = retryable ? (store ? L.notSaved : L.failed) : tooLarge ? L.tooLarge : L.rejected;
	}

	export function show(corner?: Corner) {
		if (!enabled) return;
		at = corner ?? null;
		open = true;
	}

	export function hide() {
		close(true);
	}

	function close(refocus: boolean) {
		open = false;
		const back = opener?.isConnected ? opener : part('[data-id="launcher"]');
		opener = null;
		if (refocus) void tick().then(() => back?.focus());
	}

	const PLACES: Record<Anchor, PlainLabel> = {
		top: 'placeTop',
		bottom: 'placeBottom',
		left: 'placeLeft',
		right: 'placeRight',
		'top-left': 'placeTopLeft',
		'top-right': 'placeTopRight',
		'bottom-left': 'placeBottomLeft',
		'bottom-right': 'placeBottomRight',
	};

	function placeName(spot: Spot) {
		if (spot.form === 'floating') return L[PLACES[spot.anchor]];
		if (spot.form === 'corner') return L[PLACES[spot.corner]];
		const span = spot.side === 'left' || spot.side === 'right' ? viewport.height : viewport.width;
		return `${L[PLACES[spot.side]]} ${Math.round((100 * spot.offset) / Math.max(1, span))}%`;
	}

	function relocate(spot: Spot | null) {
		stored = spot;
		saveSpot(local, spotStorageKey, spot);
		status = spot ? L.moved({ place: placeName(spot) }) : L.moveReset;
		if (open) void tick().then(place);
	}

	function placement(): Placement {
		if (!at && placed && launcherEl) return placementFor(placed, launcherEl.getBoundingClientRect());
		return { mode: 'corner', corner: at ?? (position === 'bottom-left' ? 'bottom-left' : 'bottom-right') };
	}

	/** The part of the page on screen: a soft keyboard shrinks the visual viewport, not the layout one. */
	function visibleArea() {
		const vv = globalThis.visualViewport;
		if (!vv || Math.abs(vv.scale - 1) > 0.01) return { left: 0, top: 0, width: innerWidth, height: innerHeight };
		return { left: vv.offsetLeft, top: vv.offsetTop, width: vv.width, height: vv.height };
	}

	function place() {
		if (!panelEl) return;
		const area = visibleArea();
		panelEl.style.maxHeight = '';
		panelEl.style.setProperty('--room', `${area.height}px`);
		if (area.top + area.height < innerHeight - 1) panelEl.style.setProperty('--inset-bottom', '0px');
		else panelEl.style.removeProperty('--inset-bottom');
		const { width, height } = panelEl.getBoundingClientRect();
		const bottom = Number.parseFloat(getComputedStyle(panelEl).scrollMarginBottom) || 0;
		const { maxHeight, ...origin } = panelOrigin(
			shiftPlacement(placement(), area.left, area.top),
			{ width, height },
			{ width: area.width, height: area.height - bottom },
			EDGE_MARGIN,
			EDGE_MARGIN / 2,
		);
		panelEl.style.maxHeight = maxHeight === undefined ? '' : `${maxHeight}px`;
		spot = { left: origin.left + area.left, top: origin.top + area.top };
	}

	function revealFocus() {
		const focused = document.activeElement;
		if (focused instanceof HTMLElement && panelEl?.contains(focused) && focused.matches('textarea, input'))
			focused.scrollIntoView({ block: 'nearest' });
	}

	export function isOpen() {
		return open;
	}

	function onKey(event: KeyboardEvent) {
		if (event.key !== 'Escape' || !open || picking) return;
		event.preventDefault();
		event.stopPropagation();
		hide();
	}

	const MOD_ENTER = 'Meta+Enter Control+Enter';
	const modEnterHint = /mac|iphone|ipad/i.test(globalThis.navigator?.platform ?? '')
		? '⌘↵'
		: 'Ctrl+↵';
	let advancing = false;

	async function advance() {
		if (advancing) return;
		if (view === 'done') return hide();
		const from = view;
		advancing = true;
		try {
			await (from === 'review' ? send() : review());
		} finally {
			advancing = false;
		}
		if (view === from) return;
		await tick();
		const active = document.activeElement;
		if (active && active !== document.body && !host?.contains(active)) return;
		// The control that had the focus is gone. Without this the next shortcut would go to the page.
		panelEl?.focus({ preventScroll: true });
		holding = false;
	}

	function onModEnter(event: KeyboardEvent) {
		if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
		if (event.altKey || event.shiftKey || event.isComposing) return;
		if (!open || picking || view === 'activity') return;
		if (!panelEl?.contains(event.target as Node)) return;
		event.preventDefault();
		event.stopPropagation();
		if (!event.repeat) void advance();
	}

	$effect(() => {
		const node = host;
		if (!node) return;
		node.addEventListener('keydown', onModEnter, true);
		return () => node.removeEventListener('keydown', onModEnter, true);
	});

	$effect(() => {
		if (open)
			untrack(() => {
				const focused = document.activeElement;
				if (!opener && focused instanceof HTMLElement && !host?.contains(focused)) opener = focused;
				preload();
				void tick().then(() => part('[data-id="comment"]')?.focus());
			});
		else
			untrack(() => {
				picking = false;
				at = null;
				spot = null;
				if (view === 'done' || view === 'activity') view = 'edit';
			});
	});

	$effect(() => {
		if (!picking) return;
		candidate = null;
		void tick().then(() => part('[data-id="glass"]')?.focus({ preventScroll: true }));
		document.addEventListener('keydown', onPickKey, true);
		return () => {
			document.removeEventListener('keydown', onPickKey, true);
			outline = null;
			candidate = null;
		};
	});

	$effect(placePins);

	$effect(() => {
		if (!open || view !== 'done' || !delivered || holding) return;
		const timeout = window.setTimeout(() => {
			const active = document.activeElement;
			const idle = !active || active === document.body || active === panelEl;
			close(idle);
		}, AUTO_CLOSE_MS);
		return () => clearTimeout(timeout);
	});

	$effect(() => {
		if (host) return followModals(host);
	});

	$effect(() => {
		if (!launcherEl) return;
		const el = launcherEl;
		const measure = () => {
			viewport = screen();
			launcherSize = { width: el.offsetWidth, height: el.offsetHeight };
		};
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(el);
		addEventListener('resize', measure);
		return () => {
			observer.disconnect();
			removeEventListener('resize', measure);
		};
	});

	$effect(() => {
		if (!panelEl) return;
		place();
		const observer = new ResizeObserver(place);
		observer.observe(panelEl);
		addEventListener('resize', place);
		const vv = globalThis.visualViewport;
		let pending = 0;
		const follow = () => {
			cancelAnimationFrame(pending);
			pending = requestAnimationFrame(() => {
				place();
				revealFocus();
			});
		};
		vv?.addEventListener('resize', follow);
		vv?.addEventListener('scroll', follow);
		return () => {
			observer.disconnect();
			removeEventListener('resize', place);
			vv?.removeEventListener('resize', follow);
			vv?.removeEventListener('scroll', follow);
			cancelAnimationFrame(pending);
		};
	});

	$effect(() => {
		if (setup.error) console.error(`[hmm] the panel is not shown: ${setup.error.replace(/^hmm: /, '')}`);
	});

	$effect(() => {
		if (!enabled || !ready) return;
		const project = projectKey;
		const usesOutbox = keepsOutbox;
		return untrack(() => {
			const online = () => void retry({ force: true });
			const visible = () => {
				if (document.visibilityState === 'visible') void retry();
			};
			const unregister = register({ show, hide, isOpen });
			const opened = usesOutbox ? idbOutbox(project) : null;
			const unwatch = opened?.watch(() => void refresh());
			store = opened;
			live = true;
			addEventListener('online', online);
			document.addEventListener('visibilitychange', visible);
			chain = chain.then(async () => {
				if (opened && local) await adoptLegacy(local, legacyKey, opened);
				await refresh();
			});
			void retry();
			return () => {
				live = false;
				store = null;
				outbox = [];
				unwatch?.();
				opened?.close();
				clearTimeout(timer);
				removeEventListener('online', online);
				document.removeEventListener('visibilitychange', visible);
				unregister();
			};
		});
	});

	$effect(() => {
		// While a stored report is being sent, a reload must not bring it back as a draft too.
		if (ready) saveDraft(session, draftKey, sending ? emptyDraft() : ($state.snapshot(draft) as Draft));
	});

	onMount(() => {
		session = storageOf(() => sessionStorage);
		local = storageOf(() => localStorage);
		draft = loadDraft(session, draftKey);
		ready = true;

		const schedulePins = () => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(placePins);
		};
		addEventListener('scroll', schedulePins, { capture: true, passive: true });
		addEventListener('resize', schedulePins);
		return () => {
			cancelAnimationFrame(frame);
			removeEventListener('scroll', schedulePins, { capture: true });
			removeEventListener('resize', schedulePins);
		};
	});
</script>

{#snippet pointerGlyph()}
	<svg class="glyph" viewBox="0 0 24 24" aria-hidden="true">
		<path d="M4.04 3.4a.5.5 0 0 1 .64-.64l15.55 6.13a.5.5 0 0 1-.04.95l-6.04 1.83a2 2 0 0 0-1.34 1.34l-1.83 6.04a.5.5 0 0 1-.95.04z" />
	</svg>
{/snippet}

{#snippet cameraGlyph()}
	<svg class="glyph" viewBox="0 0 24 24" aria-hidden="true">
		<path d="M13.997 4a2 2 0 0 1 1.76 1.05l.486.9A2 2 0 0 0 18.003 7H20a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2h1.997a2 2 0 0 0 1.759-1.048l.489-.904A2 2 0 0 1 10.004 4z" />
		<circle cx="12" cy="13" r="3" />
	</svg>
{/snippet}

{#snippet itemHead(item: Item, n: number)}
	<Badge tone="accent" size="sm" numeric>{n}</Badge>
	<Text tone="muted" size="sm" truncate grow data-id="item-label">{titleOf(item)}</Text>
{/snippet}

{#if enabled}
	<div
		bind:this={host}
		data-hmm
		class="hmm"
		role="presentation"
		onkeydown={onKey}
	>
		{#if placed}
			<Launcher
				launcher={placed}
				label={L.launcher}
				title={outbox.length ? `${L.title} (${waiting})` : L.title}
				count={outbox.length}
				hint={L.moveHint}
				hidden={picking || (open && placed.form === 'floating')}
				active={open}
				content={launcherContent}
				onopen={() => (open ? hide() : show())}
				onmove={relocate}
				onreset={() => relocate(null)}
				bind:element={launcherEl}
			/>
		{/if}

		{#if open && !picking}
			<div
				class="panel"
				class:placed={spot !== null}
				class:dropping
				bind:this={panelEl}
				role="presentation"
				tabindex="-1"
				ondragover={onDragOver}
				ondragleave={onDragLeave}
				onpointermove={() => (holding = true)}
				onpointerleave={() => (holding = panelEl?.contains(document.activeElement) ?? false)}
				onfocusin={() => (holding = true)}
				onfocusout={(event) => {
					if (!panelEl?.contains(event.relatedTarget as Node | null)) holding = false;
				}}
				ondrop={onDrop}
				style:left={spot ? `${spot.left}px` : undefined}
				style:top={spot ? `${spot.top}px` : undefined}
			>
				<Card
					as="section"
					padding="none"
					surface="raised"
					role="dialog"
					aria-labelledby={ids.title}
					data-id="panel"
					style="display: flex; flex-direction: column; flex: 1; min-height: 0"
				>
					<header class="head">
						<Stack gap="var(--sp-1)">
							<Cluster gap="var(--sp-2)" align="baseline">
								<Heading level={2} size="lg" id={ids.title}>{L.title}</Heading>
								<Text tone="muted" size="xs" mono data-id="version">hmm {VERSION}</Text>
							</Cluster>
							{#if view !== 'done'}
								<Text as="p" tone="muted" data-id="subtitle">
									{view === 'review'
										? L.reviewIntro
										: view === 'activity'
											? L.activityIntro
											: L.subtitle}
								</Text>
							{/if}
						</Stack>
						<Cluster gap="var(--sp-1)" wrap={false}>
							{#if userSpot}
								<IconButton
									icon="retry"
									label={L.resetPosition}
									data-id="reset-launcher"
									onclick={() => relocate(null)}
								/>
							{/if}
							<IconButton icon="x" label={L.close} data-id="close" onclick={hide} />
						</Cluster>
					</header>

					{#if view === 'review' && pending}
						<div class="body" data-id="review-body">
							{#if pending.comment}
								<Stack gap="var(--sp-2)">
									<Text weight="medium">{L.yourFeedback}</Text>
									<div class="said" data-id="said">
										<Text as="p" wrap="anywhere">{pending.comment}</Text>
									</div>
								</Stack>
							{/if}
							{#each pending.items as item, i (item.id)}
								{@const image = imageOf(pending.attachments, item)}
								<Card padding="sm" gap="var(--sp-2)">
									<Cluster wrap={false}>{@render itemHead(item, i + 1)}</Cluster>
									{#if item.comment}<Text as="p" wrap="anywhere">{item.comment}</Text>{/if}
									{#if image}<img class="shot" src={image} alt={titleOf(item)} />{/if}
								</Card>
							{/each}
							<KeyValue {rows} />
							<Disclosure size="compact" data-id="raw">
								{#snippet header()}{L.technical}{/snippet}
								<CodeBlock code={readable(pending)} lang="json" wrap copy={false} maxHeight="12rem" />
							</Disclosure>
							{#if error}<Callout tone="danger" data-id="error">{error}</Callout>{/if}
						</div>
						<footer class="foot end">
							<Button
								variant="ghost"
								data-id="back"
								disabled={!!busy}
								onclick={() => {
									view = 'edit';
									error = '';
								}}
							>
								{L.back}
							</Button>
							<Button variant="primary" data-id="send" aria-keyshortcuts={MOD_ENTER} title={modEnterHint} loading={busy === 'send'} onclick={send}>
								{L.send}
							</Button>
						</footer>
					{:else if view === 'done'}
						<div class="body" data-id="result">
							<EmptyState
								icon={delivered ? 'check-circle' : 'alert-circle'}
								tone={delivered ? 'ok' : 'warn'}
								title={{ sent: L.sentTitle, saved: L.queuedTitle, refused: L.refusedTitle }[result]}
							>
								{#snippet description()}<span data-id="message">{message}</span>{/snippet}
							</EmptyState>
							{#if !delivered && failure}
								<div class="reason">
									<Text as="p" tone="muted" size="sm" wrap="anywhere" data-id="reason">
										{failureText(failure)}
									</Text>
								</div>
							{/if}
						</div>
						<footer class="foot end">
							{#if !delivered}
								<Button variant="ghost" data-id="show-activity" onclick={() => (view = 'activity')}>
									{L.activity}
								</Button>
							{/if}
							<Button variant="primary" data-id="done" aria-keyshortcuts={MOD_ENTER} title={modEnterHint} onclick={hide}>{L.done}</Button>
						</footer>
					{:else if view === 'activity'}
						<div class="body" data-id="activity">
							{#if outbox.length}
								<Stack gap="var(--sp-2)">
									<Text weight="medium">{L.pendingTitle}</Text>
									{#each outbox as entry (entry.envelope.id)}
										<Card padding="sm" gap="var(--sp-2)" data-id="pending">
											<Cluster wrap={false}>
												{#if entry.refused}
													<Badge tone="danger" size="sm" data-id="refused">{L.stateRejected}</Badge>
												{/if}
												<Text truncate grow data-id="pending-excerpt">
													{excerptOf(entry.envelope) || L.noComment}
												</Text>
												<IconButton
													icon="retry"
													box="sm"
													label={L.retry}
													data-id="retry"
													disabled={!!retrying}
													onclick={() => retryNow(entry.envelope.id)}
												/>
												<IconButton
													icon="trash"
													box="sm"
													label={L.discardReport}
													data-id="discard-pending"
													disabled={!!retrying}
													onclick={() => drop(entry)}
												/>
											</Cluster>
											<Text tone="muted" size="sm" data-id="pending-meta">{metaOf(entry)}</Text>
											{#if entry.error}
												<Text as="p" tone="danger" size="sm" wrap="anywhere" data-id="pending-error">
													{failureText(entry.error)}
												</Text>
											{/if}
										</Card>
									{/each}
								</Stack>
							{/if}
							{#if settled.length}
								<Stack gap="var(--sp-2)">
									<Text weight="medium">{L.historyTitle}</Text>
									{#each settled as record (record.id)}
										{@const look = STATES[record.state]}
										<div class="logged" data-id="history" data-state={record.state}>
											<Cluster wrap={false}>
												<Badge tone={look.tone} size="sm">{L[look.label]}</Badge>
												<Text truncate grow>{record.excerpt || L.noComment}</Text>
												<Text tone="muted" size="sm" numeric>{when(record.at)}</Text>
											</Cluster>
											{#if record.error}
												<Text as="p" tone="muted" size="sm" wrap="anywhere" data-id="history-error">
													{failureText(record.error)}
												</Text>
											{/if}
										</div>
									{/each}
								</Stack>
							{/if}
						</div>
						<footer class="foot end">
							<Button variant="ghost" data-id="back" disabled={!!retrying} onclick={() => (view = 'edit')}>
								{L.back}
							</Button>
							{#if outbox.length}
								<Button
									variant="primary"
									data-id="retry-all"
									loading={retrying === '*'}
									disabled={!!retrying}
									onclick={() => retryNow()}
								>
									{L.retryAll}
								</Button>
							{/if}
						</footer>
					{:else}
						<div class="body">
							<Field label={L.details} for={ids.comment}>
								<Textarea
									block
									rows={4}
									maxlength={4000}
									id={ids.comment}
									data-id="comment"
									placeholder={L.commentPlaceholder}
									bind:value={draft.comment}
								/>
							</Field>
							{#each draft.items as item, i (item.id)}
								{@const image = imageOf(draft.attachments, item)}
								<Card padding="sm" gap="var(--sp-2)" data-id="item">
									<Cluster wrap={false}>
										{@render itemHead(item, i + 1)}
										<IconButton
											icon="x"
											box="sm"
											label={L.remove}
											data-id="remove"
											onclick={() => removeItem(item)}
										/>
									</Cluster>
									{#if image}
										<Cluster wrap={false} align="start">
											<img class="shot" src={image} alt={titleOf(item)} />
											{#if item.type === 'element'}
												<IconButton
													icon="trash"
													box="sm"
													label={L.removeImage}
													data-id="remove-image"
													onclick={() => removeImage(item)}
												/>
											{/if}
										</Cluster>
									{/if}
									<Textarea
										block
										rows={2}
										maxlength={4000}
										data-id="item-comment"
										data-item={item.id}
										aria-label="{L.comment} {i + 1}"
										placeholder={L.itemPlaceholder}
										bind:value={item.comment}
									/>
								</Card>
							{/each}
							<Stack gap="var(--sp-2)" role="group" aria-labelledby={ids.attach}>
								<Text tone="muted" size="sm" id={ids.attach}>{L.attach}</Text>
								<Text tone="muted" size="xs" data-id="drop-hint">{L.dropHint}</Text>
								<div class="attach">
									<Button data-id="pick" glyph={pointerGlyph} disabled={!!busy} onclick={beginPick}>
										{L.pick}
									</Button>
									<Button
										data-id="shot"
										glyph={cameraGlyph}
										loading={busy === 'capture'}
										onclick={addShot}
									>
										{L.shot}
									</Button>
									<span class="upload" data-id="upload">
										<FileButton
											icon="image"
											label={L.upload}
											accept="image/*"
											multiple
											disabled={!!busy}
											onfiles={addFiles}
										/>
									</span>
								</div>
							</Stack>
							{#if busy === 'capture'}
								<Text as="p" tone="muted" size="sm" role="status">{L.capturing}</Text>
							{/if}
							{#if error}<Callout tone="danger" data-id="error">{error}</Callout>{/if}
							{#if outbox.length}
								<Callout tone="warn" data-id="pending-note">
									{waiting}
									{#snippet actions()}
										<Button size="sm" data-id="show-activity" onclick={() => (view = 'activity')}>
											{L.activity}
										</Button>
									{/snippet}
								</Callout>
							{:else if settled.length}
								<Cluster>
									<Button
										variant="link"
										size="sm"
										data-id="show-activity"
										onclick={() => (view = 'activity')}
									>
										{L.activity}
									</Button>
								</Cluster>
							{/if}
						</div>
						<footer class="foot">
							<Text tone="muted" size="sm" grow>{L.reviewHint}</Text>
							<Button
								variant="ghost"
								data-id="discard"
								disabled={!!busy || empty}
								onclick={() => {
									draft = emptyDraft();
									error = '';
								}}
							>
								{L.discard}
							</Button>
							<Button variant="primary" data-id="review" aria-keyshortcuts={MOD_ENTER} title={modEnterHint} disabled={!!busy || empty} onclick={review}>
								{L.review}
							</Button>
						</footer>
					{/if}
				</Card>
			</div>
		{/if}

		<div class="status" aria-live="polite" aria-atomic="true" data-id="launcher-status">{status}</div>

		<div aria-hidden="true">
			{#each pins as pin (pin.n)}
				<div class="pin" style:transform="translate({pin.x}px, {pin.y}px)">
					<Badge tone="accent" size="sm" numeric>{pin.n}</Badge>
				</div>
			{/each}
		</div>

		{#if picking}
			<div
				class="glass"
				role="presentation"
				tabindex="-1"
				data-id="glass"
				onmousemove={onMove}
				onclick={onPick}
			></div>
			{#if outline}
				<div
					class="outline"
					data-id="outline"
					style:transform="translate({outline.left}px, {outline.top}px)"
					style:width="{outline.width}px"
					style:height="{outline.height}px"
				></div>
			{/if}
			<div class="hint" role="status">
				<Card padding="sm" surface="raised">{L.pickHint}</Card>
			</div>
		{/if}
	</div>
{/if}

<style>
	.hmm {
		display: contents;
		--z: var(--hmm-z-index, var(--z-toast, 300));
		--z-top: var(--hmm-z-index-raised, 2147483000);
	}
	.panel:focus,
	.glass:focus {
		outline: none;
	}
	.panel {
		position: fixed;
		top: 0;
		left: 0;
		z-index: var(--z-top);
		visibility: hidden;
		display: flex;
		flex-direction: column;
		width: 30rem;
		max-width: calc(100vw - 2 * var(--sp-4));
		--inset-bottom: max(env(safe-area-inset-bottom, 0px), var(--hmm-inset-bottom, 0px));
		max-height: min(42rem, calc(var(--room, 100dvh) - 2 * var(--sp-4) - var(--inset-bottom)));
		scroll-margin-bottom: var(--inset-bottom);
		border-radius: var(--r-lg);
		box-shadow: var(--shadow-lg);
	}
	.panel.placed {
		visibility: visible;
	}
	.head,
	.foot {
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: var(--sp-2);
		padding: var(--sp-4);
	}
	.head {
		align-items: flex-start;
		padding-bottom: 0;
	}
	.foot {
		border-top: var(--edge-width) solid var(--surface-edge);
		background: color-mix(in srgb, var(--text) 4%, transparent);
		border-radius: 0 0 var(--r-lg) var(--r-lg);
	}
	.foot.end {
		justify-content: flex-end;
	}
	.body {
		display: flex;
		flex-direction: column;
		gap: var(--sp-4);
		min-height: 0;
		padding: var(--sp-4);
		overflow-y: auto;
	}
	.reason {
		text-align: center;
	}
	.logged {
		display: flex;
		flex-direction: column;
		gap: var(--sp-1);
	}
	.said {
		padding: var(--sp-3) var(--sp-4);
		border-radius: var(--r-md);
		background: var(--control-fill);
	}
	.glyph {
		width: 1.1em;
		height: 1.1em;
		fill: none;
		stroke: currentColor;
		stroke-width: 2;
		stroke-linecap: round;
		stroke-linejoin: round;
	}
	.attach {
		display: grid;
		grid-template-columns: repeat(auto-fill, minmax(min(100%, 10rem), 1fr));
		gap: var(--sp-2);
	}
	.upload {
		display: contents;
	}
	.dropping :global([data-id='panel']) {
		outline: 2px dashed var(--accent);
		outline-offset: -2px;
	}
	.shot {
		display: block;
		align-self: flex-start;
		min-width: 0;
		max-width: 100%;
		max-height: 10rem;
		border: var(--edge-width) solid var(--surface-edge);
		border-radius: var(--r-sm);
	}
	.pin {
		position: fixed;
		top: 0;
		left: 0;
		z-index: calc(var(--z-top) - 1);
		border-radius: var(--r-pill);
		background: var(--surface);
		box-shadow: var(--shadow-md);
		pointer-events: none;
	}
	.status {
		position: fixed;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip-path: inset(50%);
		white-space: nowrap;
	}
	.glass {
		position: fixed;
		inset: 0;
		z-index: var(--z-top);
		cursor: crosshair;
	}
	.outline {
		position: fixed;
		top: 0;
		left: 0;
		z-index: var(--z-top);
		border: 2px solid var(--accent);
		border-radius: var(--r-xs);
		background: color-mix(in srgb, var(--accent) 15%, transparent);
		pointer-events: none;
	}
	.hint {
		position: fixed;
		top: var(--sp-4);
		left: 50%;
		z-index: var(--z-top);
		transform: translateX(-50%);
		border-radius: var(--r-lg);
		box-shadow: var(--shadow-lg);
		pointer-events: none;
	}
</style>
