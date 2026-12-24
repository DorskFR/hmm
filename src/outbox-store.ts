import type { Pending } from './transport.ts';

/** Where reports wait for their next try. `all` and `change` hand out what was stored, unchecked. */
export type OutboxStore = {
	all(): Promise<unknown[]>;
	/** False when the entry could not be stored. */
	add(entry: Pending): Promise<boolean>;
	/** Reads and writes in one step; `null` removes the entry, a missing one is left alone. */
	change(id: string, edit: (entry: unknown) => Pending | null): Promise<void>;
	/** Called when another tab changed the outbox. */
	watch(changed: () => void): () => void;
	close(): void;
};

const DB = 'hmm';
const STORE = 'outbox';

const done = (tx: IDBTransaction) =>
	new Promise<void>((resolve, fail) => {
		tx.oncomplete = () => resolve();
		tx.onerror = tx.onabort = () => fail(tx.error ?? new Error('the transaction was aborted'));
	});

const result = <T>(request: IDBRequest<T>) =>
	new Promise<T>((resolve, fail) => {
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => fail(request.error);
	});

function openDatabase(): Promise<IDBDatabase> {
	const request = indexedDB.open(DB, 1);
	request.onupgradeneeded = () => request.result.createObjectStore(STORE);
	return result(request);
}

/** The outbox of one project in IndexedDB, one record per report: `localStorage` belongs to the host. */
export function idbOutbox(project: string): OutboxStore {
	const channel =
		typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(`hmm:outbox:${project}`);
	let opening: Promise<IDBDatabase> | null = null;
	let closed = false;

	function database() {
		opening ??= openDatabase().then(
			(db) => {
				db.onversionchange = () => db.close();
				db.onclose = () => {
					opening = null;
				};
				if (closed) db.close();
				return db;
			},
			(err) => {
				opening = null;
				throw err;
			},
		);
		return opening;
	}

	async function write(work: (store: IDBObjectStore) => void) {
		const tx = (await database()).transaction(STORE, 'readwrite', { durability: 'strict' });
		const finished = done(tx);
		work(tx.objectStore(STORE));
		await finished;
		channel?.postMessage(null);
	}

	return {
		async all() {
			const store = (await database()).transaction(STORE).objectStore(STORE);
			return result(store.getAll(IDBKeyRange.bound([project], [project, []])));
		},
		async add(entry) {
			try {
				await write((store) =>
					store.put(JSON.parse(JSON.stringify(entry)), [project, entry.envelope.id]),
				);
				return true;
			} catch {
				return false;
			}
		},
		change(id, edit) {
			return write((store) => {
				const key = [project, id];
				const read = store.get(key);
				read.onsuccess = () => {
					if (read.result === undefined) return;
					const next = edit(read.result);
					if (next) store.put(next, key);
					else store.delete(key);
				};
			});
		},
		watch(changed) {
			channel?.addEventListener('message', changed);
			return () => channel?.removeEventListener('message', changed);
		},
		close() {
			closed = true;
			channel?.close();
			void opening?.then(
				(db) => db.close(),
				() => {},
			);
		},
	};
}
