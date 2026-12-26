interface InstallPromptEvent extends Event {
	prompt: () => Promise<void>;
	userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

class InstallState {
	promptEvent = $state<InstallPromptEvent | null>(null);

	get available(): boolean {
		return this.promptEvent !== null;
	}

	attach(event: Event): void {
		event.preventDefault();
		this.promptEvent = event as InstallPromptEvent;
	}

	clear(): void {
		this.promptEvent = null;
	}

	async prompt(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
		const event = this.promptEvent;
		if (!event) return 'unavailable';
		this.promptEvent = null;
		try {
			await event.prompt();
			const choice = await event.userChoice.catch(() => null);
			return choice?.outcome ?? 'dismissed';
		} catch {
			return 'dismissed';
		}
	}
}

export const install = new InstallState();
