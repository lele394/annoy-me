/**
 * Tiny cross-page state for the Send flow. The per-kind pages are separate routes (so the
 * composer is a real page, not a popup); the Send hub reads the label of the latest successful
 * (or queued) send to show its confirmation card until the app is reloaded.
 */
class SendState {
	lastSentLabel = $state('');
	/** True when the latest send was queued offline instead of delivered immediately. */
	lastSentQueued = $state(false);
}

export const sendState = new SendState();

/** Remember the latest send ("Doodle sent" / "Doodle queued", …) for the Send hub. */
export function noteSent(label: string, queued = false): void {
	sendState.lastSentLabel = label;
	sendState.lastSentQueued = queued;
}
