<script lang="ts">
	interface Props {
		checked: boolean;
		onchange: (next: boolean) => void;
		label: string;
		tone?: 'sky' | 'coral' | 'mint';
		disabled?: boolean;
	}

	let { checked, onchange, label, tone = 'sky', disabled = false }: Props = $props();

	const TONES: Record<string, string> = {
		sky: 'var(--sky)',
		coral: 'var(--coral)',
		mint: 'var(--mint)'
	};
</script>

<button
	type="button"
	role="switch"
	aria-checked={checked}
	aria-label={label}
	{disabled}
	onclick={() => onchange(!checked)}
	class="relative inline-flex h-9 w-16 shrink-0 items-center rounded-full border-2 border-[var(--pop-border)] p-[3px] transition-colors disabled:opacity-50"
	style="background: {checked ? TONES[tone] : 'var(--sunken)'}; box-shadow: 2px 2px 0 0 var(--pop-shadow);"
>
	<span
		class="block h-[26px] w-[26px] rounded-full border-2 border-[var(--pop-border)] bg-[var(--card)] transition-transform duration-150"
		style="transform: translateX({checked ? '28px' : '0px'}); background: {checked ? 'var(--card)' : 'var(--card)'};"
	></span>
</button>
