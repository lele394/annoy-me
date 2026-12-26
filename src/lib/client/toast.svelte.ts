export type ToastTone = 'default' | 'success' | 'error';

export interface ToastItem {
	id: number;
	text: string;
	tone: ToastTone;
}

class ToastState {
	items = $state<ToastItem[]>([]);
	private seq = 0;

	show(text: string, tone: ToastTone = 'default'): void {
		const id = ++this.seq;
		this.items = [...this.items.slice(-2), { id, text, tone }];
		setTimeout(() => this.dismiss(id), tone === 'error' ? 4200 : 2600);
	}

	dismiss(id: number): void {
		this.items = this.items.filter((item) => item.id !== id);
	}
}

export const toasts = new ToastState();
