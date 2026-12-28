/**
 * Tiny cross-page state for the Send flow. The per-kind pages are separate routes (so the
 * composer is a real page, not a popup); the Send hub reads the label of the latest successful
 * send to show its "sent" confirmation card until the app is reloaded.
 */
class SendState {
	lastSentLabel = $state('');
}

export const sendState = new SendState();

/** Remember the latest successful send ("Doodle sent", "Picture sent", …) for the Send hub. */
export function noteSent(label: string): void {
	sendState.lastSentLabel = label;
}
