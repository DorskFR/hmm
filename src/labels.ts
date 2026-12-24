export const LABELS = {
	launcher: 'hmm?',
	title: 'Send feedback',
	subtitle: "Tell us what's on your mind.",
	close: 'Close',
	details: 'Details',
	commentPlaceholder: 'What did you notice, or what would you like to see?',
	attach: 'Attach context (optional)',
	pick: 'Point at something',
	shot: 'Screenshot',
	upload: 'Add image',
	dropHint: 'Or drop images anywhere on this panel.',
	pickHint: 'Click what you mean, or press Tab and then Enter. Press Esc to cancel.',
	capturing: 'Capturing…',
	itemPlaceholder: 'What about this?',
	screenshot: 'Screenshot',
	remove: 'Remove',
	removeImage: 'Remove image',
	reviewHint: 'You can review before sending.',
	discard: 'Discard',
	review: 'Review',
	back: 'Back',
	send: 'Send',
	reviewIntro: 'This is everything that will be sent.',
	yourFeedback: 'Your feedback',
	page: 'Page',
	comment: 'Comment',
	technical: 'Technical details',
	sentTitle: 'Thanks!',
	sent: 'Your feedback was sent.',
	queuedTitle: 'Saved for later',
	queued:
		'Your feedback could not be sent yet. It is saved on this device and will be sent automatically while this app is open.',
	refusedTitle: 'Not sent',
	kept: 'Your feedback stays on this device and is tried again from time to time.',
	failed: 'Sending failed. Please try again.',
	notSaved:
		'Sending failed, and your feedback could not be saved on this device. Keep this page open and try again.',
	rejected: "This app can't send feedback right now.",
	blocked: 'This feedback cannot be sent from this page.',
	shotFailed: 'The screenshot could not be taken.',
	uploadFailed: 'This image could not be read.',
	full: 'You have reached the maximum for one report.',
	tooLarge: 'The report is too large. Remove an image.',
	done: 'Done',
	activity: 'Recent reports',
	activityIntro: 'Reports waiting to be sent, and what this page sent.',
	pendingCount: '{n} waiting to send',
	pendingTitle: 'Waiting to send',
	historyTitle: 'Sent from this page',
	retry: 'Retry',
	retryAll: 'Retry all',
	discardReport: 'Discard this report',
	noComment: 'No comment',
	attachments: 'Attachments: {n}',
	attempts: 'Attempts: {n}',
	queuedAt: 'Saved {time}',
	lastTry: 'Last try {time}',
	nextTry: 'Next try {time}',
	errorNetwork:
		"No answer came back. The server may be down, or the network, a browser extension or the page's Content-Security-Policy may be blocking the request.",
	errorStatus: 'The server answered {status}.',
	stateSent: 'Sent',
	stateRejected: 'Rejected',
	statePending: 'Waiting',
	stateDiscarded: 'Discarded',
	sentLater: 'A saved report was sent.',
	moveHint: 'Drag it, or press Alt and an arrow key, to move it. Double-click puts it back.',
	moved: 'Moved: {place}',
	moveReset: 'Back to its default place',
	resetPosition: 'Reset the button position',
	placeTop: 'top',
	placeBottom: 'bottom',
	placeLeft: 'left',
	placeRight: 'right',
	placeTopLeft: 'top left',
	placeTopRight: 'top right',
	placeBottomLeft: 'bottom left',
	placeBottomRight: 'bottom right',
};

type Key = keyof typeof LABELS;

type Values = {
	pendingCount: { n: number };
	attachments: { n: number };
	attempts: { n: number };
	queuedAt: { time: string };
	lastTry: { time: string };
	nextTry: { time: string };
	errorStatus: { status: number };
	moved: { place: string };
};

/**
 * A text, or a function called on every render, such as a Paraglide message. Labels with a
 * `{placeholder}` hand the function its value, so it can choose a plural.
 */
export type Labels = {
	[K in Key]: string | (K extends keyof Values ? (values: Values[K]) => string : () => string);
};

/** `Labels` as the panel reads them: plain labels are strings, the others take their value. */
export type Texts = { readonly [K in Exclude<Key, keyof Values>]: string } & {
	readonly [K in keyof Values]: (values: Values[K]) => string;
};

const WITH_VALUES: Record<keyof Values, true> = {
	pendingCount: true,
	attachments: true,
	attempts: true,
	queuedAt: true,
	lastTry: true,
	nextTry: true,
	errorStatus: true,
	moved: true,
};

const fill = (text: string, values: Record<string, unknown>) =>
	text.replace(/\{(\w+)\}/g, (all, name: string) => (name in values ? String(values[name]) : all));

export function textsOf(labels: Partial<Labels> = {}): Texts {
	const texts = {};
	for (const key of Object.keys(LABELS) as Key[]) {
		const label = (labels[key] ?? LABELS[key]) as string | ((values?: object) => string);
		const read =
			typeof label === 'function'
				? label
				: (values: object = {}) => fill(label, values as Record<string, unknown>);
		Object.defineProperty(
			texts,
			key,
			key in WITH_VALUES
				? { value: read, enumerable: true }
				: { get: () => (typeof label === 'function' ? label() : label), enumerable: true },
		);
	}
	return texts as Texts;
}

export const LABELS_FR: Record<Key, string> = {
	launcher: 'hmm?',
	title: 'Envoyer un retour',
	subtitle: 'Dites-nous ce que vous en pensez.',
	close: 'Fermer',
	details: 'Détails',
	commentPlaceholder: "Qu'avez-vous remarqué, ou qu'aimeriez-vous voir ?",
	attach: 'Joindre du contexte (facultatif)',
	pick: 'Désigner un élément',
	shot: "Capture d'écran",
	upload: 'Ajouter une image',
	dropHint: 'Ou déposez des images sur ce panneau.',
	pickHint: 'Cliquez sur ce dont vous parlez, ou Tab puis Entrée. Échap pour annuler.',
	capturing: 'Capture…',
	itemPlaceholder: "Qu'en est-il de ceci ?",
	screenshot: "Capture d'écran",
	remove: 'Retirer',
	removeImage: "Retirer l'image",
	reviewHint: "Vous pourrez vérifier avant l'envoi.",
	discard: 'Abandonner',
	review: 'Vérifier',
	back: 'Retour',
	send: 'Envoyer',
	reviewIntro: 'Voici tout ce qui sera envoyé.',
	yourFeedback: 'Votre retour',
	page: 'Page',
	comment: 'Commentaire',
	technical: 'Détails techniques',
	sentTitle: 'Merci !',
	sent: 'Votre retour a été envoyé.',
	queuedTitle: 'Enregistré pour plus tard',
	queued:
		"Votre retour n'a pas encore pu être envoyé. Il est enregistré sur cet appareil et sera envoyé automatiquement tant que cette application est ouverte.",
	refusedTitle: 'Non envoyé',
	kept: 'Votre retour reste sur cet appareil et sera réessayé de temps en temps.',
	failed: "L'envoi a échoué. Veuillez réessayer.",
	notSaved:
		"L'envoi a échoué, et votre retour n'a pas pu être enregistré sur cet appareil. Gardez cette page ouverte et réessayez.",
	rejected: 'Cette application ne peut pas envoyer de retour pour le moment.',
	blocked: 'Ce retour ne peut pas être envoyé depuis cette page.',
	shotFailed: "La capture d'écran n'a pas pu être prise.",
	uploadFailed: "Cette image n'a pas pu être lue.",
	full: 'Vous avez atteint le maximum pour un seul retour.',
	tooLarge: 'Le retour est trop volumineux. Retirez une image.',
	done: 'Terminé',
	activity: 'Retours récents',
	activityIntro: "Les retours en attente d'envoi, et ce que cette page a envoyé.",
	pendingCount: "{n} en attente d'envoi",
	pendingTitle: "En attente d'envoi",
	historyTitle: 'Envoyés depuis cette page',
	retry: 'Réessayer',
	retryAll: 'Tout réessayer',
	discardReport: 'Abandonner ce retour',
	noComment: 'Sans commentaire',
	attachments: 'Pièces jointes : {n}',
	attempts: 'Tentatives : {n}',
	queuedAt: 'Enregistré {time}',
	lastTry: 'Dernier essai {time}',
	nextTry: 'Prochain essai {time}',
	errorNetwork:
		'Aucune réponse. Le serveur est peut-être arrêté, ou le réseau, une extension du navigateur ou la Content-Security-Policy de la page bloque la requête.',
	errorStatus: 'Le serveur a répondu {status}.',
	stateSent: 'Envoyé',
	stateRejected: 'Refusé',
	statePending: 'En attente',
	stateDiscarded: 'Supprimé',
	sentLater: 'Un retour enregistré a été envoyé.',
	moveHint:
		'Faites-le glisser, ou appuyez sur Alt et une flèche, pour le déplacer. Un double-clic le remet en place.',
	moved: 'Déplacé : {place}',
	moveReset: 'Remis à sa place par défaut',
	resetPosition: 'Remettre le bouton à sa place',
	placeTop: 'en haut',
	placeBottom: 'en bas',
	placeLeft: 'à gauche',
	placeRight: 'à droite',
	placeTopLeft: 'en haut à gauche',
	placeTopRight: 'en haut à droite',
	placeBottomLeft: 'en bas à gauche',
	placeBottomRight: 'en bas à droite',
};
