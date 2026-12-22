import styles from 'hmm:styles';
import { init as mountPanel, type Options } from '../src/index.ts';

export { hmm, LABELS, LABELS_FR, VERSION } from '../src/index.ts';

/** Readable only while this script runs. */
const scriptNonce = document.currentScript?.nonce;

function style(css: string, nonce: string | undefined) {
	const element = document.createElement('style');
	element.dataset.hmmStyles = '';
	if (nonce) element.nonce = nonce;
	element.textContent = css;
	return element;
}

function addStyles(nonce: string | undefined) {
	const linked = getComputedStyle(document.documentElement).getPropertyValue('--hmm-styles');
	if (linked || document.querySelector('style[data-hmm-styles]')) return;
	// The tokens go first so that the page can override them, the components last.
	document.head.prepend(style(styles.scoped, nonce));
	document.head.append(style(styles.components, nonce));
}

/** `nonce` is for pages whose `style-src` asks for one; by default it is the nonce of the script tag. */
export function init({ nonce = scriptNonce, ...options }: Options & { nonce?: string }) {
	addStyles(nonce);
	return mountPanel(options);
}
