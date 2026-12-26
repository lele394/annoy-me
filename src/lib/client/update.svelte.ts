/**
 * Update prompt state. Two things can flip it on:
 *  - a new service worker calls skipWaiting() + clients.claim() on activation, so an open page
 *    gets `controllerchange` while still running the old bundle (root layout);
 *  - the open app polls `/api/v1/health` and sees a different `buildId` than the bundle it is
 *    running (a newer build was deployed on the server) — `(app)` layout.
 * The banner offers a reload; dismissing it keeps it hidden for that same server build.
 */
class UpdateState {
	ready = $state(false);
	private buildKey: string | null = null;
	private dismissedKey: string | null = null;
	private reloading = false;

	/**
	 * Show the banner. With a `key` (the server build id), dismissing it keeps it hidden until a
	 * different build shows up; without one it always shows.
	 */
	markReady(key?: string): void {
		const id = key ?? null;
		if (this.ready) return;
		if (id && id === this.dismissedKey) return;
		this.buildKey = id;
		this.ready = true;
	}

	dismiss(): void {
		this.ready = false;
		this.dismissedKey = this.buildKey;
	}

	reload(): void {
		if (this.reloading) return;
		this.reloading = true;
		window.location.reload();
	}

	/** Testing helper. */
	reset(): void {
		this.ready = false;
		this.buildKey = null;
		this.dismissedKey = null;
		this.reloading = false;
	}
}

export const update = new UpdateState();
