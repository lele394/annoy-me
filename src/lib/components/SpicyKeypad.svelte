<script lang="ts">
	import { onMount } from 'svelte';

	// Classic 4×3 numeric keypad for the Spicy 6-digit code: 1-2-3 / 4-5-6 / 7-8-9 / C-0-Del.
	// No <input> is rendered, so mobile browsers never pop up the system keyboard (and password
	// managers have nothing to detect). The code is submitted automatically as soon as the 6th
	// digit is tapped — there is no Enter button. Physical keyboards work too on desktop: digits
	// type, Backspace deletes, Escape clears.

	const LENGTH = 6;
	const SLOTS = [0, 1, 2, 3, 4, 5];
	const DIGIT_ROWS = ['1', '2', '3', '4', '5', '6', '7', '8', '9'];

	interface Props {
		/** Disable all keys (e.g. while an unlock attempt is running or during the cool-down). */
		disabled?: boolean;
		/** Increment to clear the entered digits (after a failed attempt or moving to the next step). */
		clearSignal?: number;
		/** Called once with the full 6-digit code the moment the 6th digit is entered. */
		oncomplete: (code: string) => void | Promise<void>;
	}

	let { disabled = false, clearSignal = 0, oncomplete }: Props = $props();

	let digits = $state('');
	/** True between the 6th digit and the next `clearSignal` (prevents a second submit). */
	let sent = $state(false);
	let lastClear: number | null = null;

	$effect(() => {
		const signal = clearSignal;
		if (lastClear !== null && signal !== lastClear) {
			digits = '';
			sent = false;
		}
		lastClear = signal;
	});

	function press(digit: string): void {
		if (disabled || sent || digits.length >= LENGTH) return;
		digits += digit;
		if (digits.length === LENGTH) {
			sent = true;
			void oncomplete(digits);
		}
	}

	function clearAll(): void {
		if (disabled || sent) return;
		digits = '';
	}

	function del(): void {
		if (disabled || sent) return;
		digits = digits.slice(0, -1);
	}

	function onKeydown(event: KeyboardEvent): void {
		if (disabled || sent) return;
		if (event.ctrlKey || event.metaKey || event.altKey) return;
		const target = event.target as HTMLElement | null;
		if (
			target &&
			(target.tagName === 'INPUT' ||
				target.tagName === 'TEXTAREA' ||
				target.tagName === 'SELECT' ||
				target.isContentEditable)
		) {
			return;
		}
		if (/^[0-9]$/.test(event.key)) {
			event.preventDefault();
			press(event.key);
		} else if (event.key === 'Backspace') {
			event.preventDefault();
			del();
		} else if (event.key === 'Escape') {
			event.preventDefault();
			clearAll();
		}
	}

	onMount(() => {
		window.addEventListener('keydown', onKeydown);
		return () => window.removeEventListener('keydown', onKeydown);
	});
</script>

<div class="mt-4 w-full">
	<div
		class="flex items-center justify-center gap-2.5"
		role="status"
		aria-live="polite"
		aria-label="{digits.length} of {LENGTH} digits entered"
	>
		{#each SLOTS as slot (slot)}
			<span
				class="h-3.5 w-3.5 rounded-full border-2 border-[var(--pop-border)] transition-colors {slot < digits.length
					? 'bg-[var(--ink)]'
					: 'bg-[var(--sunken)]'}"
				aria-hidden="true"
			></span>
		{/each}
	</div>
	<div
		class="mx-auto mt-5 grid w-full max-w-[264px] grid-cols-3 gap-3"
		role="group"
		aria-label="6-digit code keypad"
	>
		{#each DIGIT_ROWS as key (key)}
			<button
				type="button"
				class="keypad-key"
				aria-label={key}
				disabled={disabled || sent}
				onclick={() => press(key)}
			>
				{key}
			</button>
		{/each}
		<button
			type="button"
			class="keypad-key keypad-key-soft"
			aria-label="Clear all digits"
			disabled={disabled || sent || digits.length === 0}
			onclick={clearAll}
		>
			C
		</button>
		<button
			type="button"
			class="keypad-key"
			aria-label="0"
			disabled={disabled || sent}
			onclick={() => press('0')}
		>
			0
		</button>
		<button
			type="button"
			class="keypad-key keypad-key-soft"
			aria-label="Delete last digit"
			disabled={disabled || sent || digits.length === 0}
			onclick={del}
		>
			Del
		</button>
	</div>
</div>
