const STOPS = [
	'a[href]',
	'button',
	'input',
	'select',
	'textarea',
	'summary',
	'[tabindex]',
	'[role]',
	'[data-testid]',
	'h1, h2, h3, h4, h5, h6',
	'main, nav, header, footer, aside, section, article, form, table',
	'img, svg, video, canvas',
].join(', ');

function visible(el: Element) {
	const r = el.getBoundingClientRect();
	return r.width > 0 && r.height > 0 && el.checkVisibility({ visibilityProperty: true });
}

const inView = (el: Element) => {
	const r = el.getBoundingClientRect();
	return r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth;
};

export type Step = 'next' | 'previous' | 'parent' | 'child';

/** The element a keyboard step leads to. `scope` is the open modal dialog, else the body. */
export function stepFrom(
	from: Element | null,
	step: Step,
	scope: Element,
	host: Element,
): Element | null {
	const allowed = (el: Element) => !host.contains(el) && !el.closest('[inert]') && visible(el);
	if (from && step === 'parent') {
		const up = from.parentElement;
		return up && up !== scope && scope.contains(up) ? up : from;
	}
	if (from && step === 'child') return [...from.children].find(allowed) ?? from;
	const stops = [...scope.querySelectorAll(STOPS)].filter(allowed);
	if (!from) return stops.find(inView) ?? stops[0] ?? null;
	const wanted =
		step === 'previous' ? Node.DOCUMENT_POSITION_PRECEDING : Node.DOCUMENT_POSITION_FOLLOWING;
	const rest = stops.filter((el) => from.compareDocumentPosition(el) & wanted);
	const wrapped = step === 'previous' ? stops.at(-1) : stops[0];
	return (step === 'previous' ? rest.at(-1) : rest[0]) ?? wrapped ?? from;
}

/** The page element under a point, ignoring the widget itself. */
export const elementAt = (doc: Document, host: Element, x: number, y: number) =>
	doc
		.elementsFromPoint(x, y)
		.find(
			(el) => el !== host && !host.contains(el) && el !== doc.documentElement && el !== doc.body,
		) ?? null;
