/**
 * Update prompt state. A new service worker calls skipWaiting() + clients.claim() on activation,
 * so when a new build is deployed the open page gets `controllerchange` while still running the
 * old bundle. The root layout flips `ready` (only when a previous controller was already in
 * charge — the first install of a worker is not an update) and the banner offers a reload.
 */
class UpdateState {
	ready = $state(false);
	private reloading = false;

	markReady(): void {
		if (!this.ready) this.ready = true;
	}

	dismiss(): void {
		this.ready = false;
	}

	reload(): void {
		if (this.reloading) return;
		this.reloading = true;
		window.location.reload();
	}

	/** Testing helper. */
	reset(): void {
		this.ready = false;
		this.reloading = false;
	}
}

export const update = new UpdateState();
