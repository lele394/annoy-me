interface BadgeApi {
	setAppBadge?: (count?: number) => Promise<void>;
	clearAppBadge?: () => Promise<void>;
}

class UnreadState {
	count = $state(0);

	set(next: number): void {
		this.count = Math.max(0, next);
		if (typeof navigator === 'undefined') return;
		const nav = navigator as unknown as BadgeApi;
		try {
			if (this.count > 0) void nav.setAppBadge?.(this.count)?.catch(() => {});
			else void nav.clearAppBadge?.()?.catch(() => {});
		} catch {
			// Badging API is optional
		}
	}
}

export const unread = new UnreadState();
