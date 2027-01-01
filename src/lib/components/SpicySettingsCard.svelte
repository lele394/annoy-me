<script lang="ts">
	import { api, errorMessage } from '#lib/client/api.ts';
	import { confirmAction } from '#lib/client/confirm.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import Icon from './Icon.svelte';
	import Switch from './Switch.svelte';

	interface Props {
		otherName: string;
	}

	let { otherName }: Props = $props();

	let busy = $state<'reset' | null>(null);
	let me = $derived(session.me);

	// ---- Spicy push notifications ("Something spicy happened 🔥") on/off
	let savingNotify = $state(false);
	let notifyEnabled = $derived(me?.config.spicyNotifications !== false);

	async function resetSpicy(): Promise<void> {
		if (busy) return;
		if (
			!(await confirmAction({
				title: 'Erase all Spicy content?',
				message:
					'Erase every Spicy photo, video and note for both of you? Your shared master password, E2E key and Chat are not touched. This cannot be undone.',
				confirmLabel: 'Erase everything',
				tone: 'danger'
			}))
		) {
			return;
		}
		busy = 'reset';
		try {
			await api.del('/api/v1/spicy');
			toasts.show('Spicy was erased', 'success');
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't erase Spicy."), 'error');
		} finally {
			busy = null;
		}
	}

	async function saveSpicyNotifications(next: boolean): Promise<void> {
		if (savingNotify || !me) return;
		savingNotify = true;
		try {
			const res = await api.patch<{ user: typeof me.user; config: typeof me.config }>(
				'/api/v1/me',
				{ spicyNotifications: next }
			);
			session.setMe({ ...me, user: res.user, config: res.config });
			toasts.show(next ? 'Spicy notifications on' : 'Spicy notifications off', 'success');
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't save that setting."), 'error');
		} finally {
			savingNotify = false;
		}
	}
</script>

<section class="card mt-4 overflow-hidden" id="spicy-settings" aria-labelledby="spicy-settings-heading">
	<div class="flex items-center justify-between gap-3 border-b-2 border-dashed border-[var(--hairline)] px-4 py-3.5">
		<h2 id="spicy-settings-heading" class="font-display text-[19px]">Spicy</h2>
		<span
			class="flex h-8 w-8 items-center justify-center rounded-[11px] border-2 border-[var(--pop-border)] bg-[var(--coral)] text-[var(--on-accent)] shadow-[2px_2px_0_0_var(--pop-shadow)]"
			aria-hidden="true"
		>
			<Icon name="flame" size={16} />
		</span>
	</div>
	<div class="px-4 pb-4 pt-3">
		<p class="text-sm leading-relaxed text-[var(--ink-soft)]">
			An extra-private, end-to-end encrypted space for photos, videos and shared notes. It uses the shared E2E key
			from <a class="link-quiet" href="#e2e-settings">E2E Encryption</a> above — set your master password and device
			code there; the server only stores ciphertext.
		</p>

		<!-- Spicy-specific notifications (new Spicy photo, video or note) -->
		<div class="mt-4 flex items-start justify-between gap-3 rounded-[18px] border-2 border-dashed border-[var(--hairline)] px-3.5 py-3">
			<div class="min-w-0">
				<p class="font-display text-[15px] leading-tight">Spicy notifications</p>
				<p class="mt-0.5 text-xs leading-snug text-[var(--ink-soft)]">
					Notify me when {otherName} adds a Spicy photo, video or note — "Something spicy happened 🔥".
				</p>
			</div>
			<Switch
				checked={notifyEnabled}
				onchange={(next) => void saveSpicyNotifications(next)}
				label="Spicy notifications"
				tone="coral"
				disabled={savingNotify || !me}
			/>
		</div>

		<div class="mt-3 flex items-start justify-between gap-3 border-t-2 border-dashed border-[var(--hairline)] pt-3">
			<p class="text-xs leading-snug text-[var(--ink-soft)]">
				Erasing removes every Spicy photo, video and note for both of you. Your shared master password, E2E key and
				Chat are not touched. It cannot be undone.
			</p>
			<button
				type="button"
				class="btn btn-danger btn-sm shrink-0"
				disabled={busy !== null}
				onclick={resetSpicy}
			>
				<Icon name="trash" size={15} /> {busy === 'reset' ? 'Erasing…' : 'Reset Spicy…'}
			</button>
		</div>
	</div>
</section>
