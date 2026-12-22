import { LIMITS } from './envelope.ts';
import { MASK, SECRET_FIELD } from './inspect.ts';

export type Shot = { data: string; width: number; height: number };

/** The picture does not fit in what is left of the report. */
export class TooLarge extends Error {}

const MAX_SIDE = 1600;
const MASK_COLOR = '#8a8a8a';
const HIDDEN = `${SECRET_FIELD}, ${MASK}`;
const PREFIX = 'data:image/png;base64,';

const CLEAR = new Set(['', 'transparent', 'rgba(0, 0, 0, 0)']);

const renderer = () => import('modern-screenshot');

export function preload() {
	void renderer().catch(() => {});
}

function paintOf(win: Window, el: Element): string | null {
	const color = win.getComputedStyle(el).backgroundColor;
	return CLEAR.has(color) ? null : color;
}

/** The renderer paints `backgroundColor` on the captured node itself, so an element that has its own background must not get one. */
function backdropOf(win: Window, target: Element): { backgroundColor?: string } {
	if (paintOf(win, target)) return {};
	for (let node = target.parentElement; node; node = node.parentElement) {
		const color = paintOf(win, node);
		if (color) return { backgroundColor: color };
	}
	return { backgroundColor: '#ffffff' };
}

/**
 * Off-screen elements stay as empty boxes: the renderer pins each clone's computed size, so
 * nothing visible moves. Inline and `contents` boxes have no size to pin, and SVG keeps its
 * children for `<use>` references.
 */
function onScreen(win: Window, exclude: Element): (node: Node) => boolean {
	const doc = win.document;
	const width = win.innerWidth;
	const height = win.innerHeight;
	const all = new Set<Element>();
	const open = new Set<Element>();
	for (const el of doc.querySelectorAll('*')) {
		all.add(el);
		const r = el.getBoundingClientRect();
		if (r.bottom <= 0 || r.right <= 0 || r.top >= height || r.left >= width) continue;
		for (let up: Element | null = el; up && !open.has(up); up = up.parentElement) open.add(up);
	}
	const emptiable = new Map<Element, boolean>();
	const canEmpty = (el: Element) => {
		let known = emptiable.get(el);
		if (known === undefined) {
			const display = win.getComputedStyle(el).display;
			known = !(el instanceof SVGElement) && display !== 'inline' && display !== 'contents';
			emptiable.set(el, known);
		}
		return known;
	};
	return (node) => {
		if (node === exclude) return false;
		const parent = node.parentElement;
		return !parent || !all.has(parent) || open.has(parent) || !canEmpty(parent);
	};
}

const outsideMask = (node: Node) => !node.parentElement?.closest(MASK);

/** The renderer writes live field values into its clone. */
function blank(cloned: Node) {
	if (!(cloned instanceof Element) || !cloned.matches(HIDDEN)) return;
	for (const name of ['value', 'placeholder', 'src', 'srcset']) cloned.removeAttribute(name);
	cloned.replaceChildren();
}

type Box = { x: number; y: number; width: number; height: number };

/** Where the picture must show a plain block, relative to its top left corner. */
function hiddenBoxes(doc: Document, target: Element | null): Box[] {
	const origin = target?.getBoundingClientRect() ?? { left: 0, top: 0 };
	const around = target?.closest(MASK);
	return [...doc.querySelectorAll(HIDDEN), ...(around ? [around] : [])].map((el) => {
		const r = el.getBoundingClientRect();
		return { x: r.left - origin.left, y: r.top - origin.top, width: r.width, height: r.height };
	});
}

/** Covers what cannot be blanked in the clone, such as a canvas, which is copied as an image. */
function cover(canvas: HTMLCanvasElement, boxes: Box[], scale: number) {
	if (!boxes.length) return;
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('the picture could not be masked');
	ctx.setTransform(scale, 0, 0, scale, 0, 0);
	ctx.fillStyle = MASK_COLOR;
	for (const b of boxes) ctx.fillRect(b.x, b.y, b.width, b.height);
}

/**
 * Rasterises the DOM, so cross-origin images without CORS, video and tainted canvases come out
 * blank. `target` null captures the visible viewport.
 */
export async function capture(
	win: Window,
	target: Element | null,
	exclude: Element,
	room: number = LIMITS.attachmentChars,
): Promise<Shot> {
	const { domToCanvas } = await renderer();
	const doc = win.document;
	const size = target
		? target.getBoundingClientRect()
		: { width: win.innerWidth, height: win.innerHeight };
	if (size.width < 1 || size.height < 1) throw new Error('nothing to capture');

	const boxes = hiddenBoxes(doc, target);
	const visible = target ? (node: Node) => node !== exclude : onScreen(win, exclude);
	const shared = {
		filter: (node: Node) => outsideMask(node) && visible(node),
		onCloneEachNode: blank,
	};
	const options = target
		? { ...shared, ...backdropOf(win, target) }
		: {
				...shared,
				backgroundColor: paintOf(win, doc.body) ?? '#ffffff',
				width: size.width,
				height: size.height,
				style: { marginLeft: `${-win.scrollX}px`, marginTop: `${-win.scrollY}px` },
			};

	let rendered: HTMLCanvasElement | null = null;
	return fit(size.width, size.height, room, async (scale) => {
		if (!rendered) {
			const canvas = await domToCanvas(target ?? doc.documentElement, { ...options, scale });
			cover(canvas, boxes, scale);
			rendered = canvas;
		}
		return encode(rendered, size.width * scale, size.height * scale);
	});
}

/** Re-encodes an image the user picked as a PNG that fits the attachment limits. */
export async function fromFile(file: Blob, room: number = LIMITS.attachmentChars): Promise<Shot> {
	const bitmap = await createImageBitmap(file);
	try {
		return await fit(bitmap.width, bitmap.height, room, async (scale) =>
			encode(bitmap, bitmap.width * scale, bitmap.height * scale),
		);
	} finally {
		bitmap.close();
	}
}

function encode(
	source: CanvasImageSource & { width: number; height: number },
	width: number,
	height: number,
) {
	const w = Math.max(1, Math.round(width));
	const h = Math.max(1, Math.round(height));
	if (source instanceof HTMLCanvasElement && source.width === w && source.height === h) {
		return source.toDataURL('image/png');
	}
	const canvas = document.createElement('canvas');
	canvas.width = w;
	canvas.height = h;
	canvas.getContext('2d')?.drawImage(source, 0, 0, w, h);
	return canvas.toDataURL('image/png');
}

async function fit(
	width: number,
	height: number,
	room: number,
	render: (scale: number) => Promise<string>,
): Promise<Shot> {
	const max = Math.min(LIMITS.attachmentChars, room);
	let scale = Math.min(1, MAX_SIDE / Math.max(width, height));
	for (let attempt = 0; attempt < 3; attempt++, scale /= 2) {
		const url = await render(scale);
		if (!url.startsWith(PREFIX)) break;
		const data = url.slice(PREFIX.length);
		if (data.length <= max) {
			return {
				data,
				width: Math.max(1, Math.round(width * scale)),
				height: Math.max(1, Math.round(height * scale)),
			};
		}
	}
	throw new TooLarge('the image is too large');
}
