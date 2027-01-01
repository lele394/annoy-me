<script lang="ts">
	// Searchable airport picker backed by the bundled OurAirports dataset (server route
	// /api/v1/flights/airports). Used for manual origin/destination overrides when a flight number
	// lookup is wrong or absent.
	import { api } from '#lib/client/api.ts';
	import type { FlightAirport, FlightAirportSearchResponse } from '#lib/shared/flights.ts';
	import Icon from '../Icon.svelte';

	interface Props {
		label: string;
		field: 'origin' | 'destination';
		value: FlightAirport | null;
		onchange: (airport: FlightAirport | null) => void;
		disabled?: boolean;
		placeholder?: string;
	}

	let {
		label,
		field,
		value,
		onchange,
		disabled = false,
		placeholder = 'City, airport name or code'
	}: Props = $props();

	let query = $state('');
	let results = $state<FlightAirport[]>([]);
	let open = $state(false);
	let busy = $state(false);
	let error = $state<string | null>(null);
	let lastLabel = '';
	let searchTimer: number | undefined;
	let requestSeq = 0;

	function labelFor(airport: FlightAirport): string {
		return `${airport.iata} · ${airport.name}${airport.city ? `, ${airport.city}` : ''}`;
	}

	$effect(() => {
		const display = value ? labelFor(value) : '';
		if (display !== lastLabel) {
			lastLabel = display;
			query = display;
			open = false;
			results = [];
			busy = false;
			error = null;
		}
	});

	async function search(q: string): Promise<void> {
		const seq = ++requestSeq;
		busy = true;
		error = null;
		try {
			const res = await api.get<FlightAirportSearchResponse>(
				`/api/v1/flights/airports?q=${encodeURIComponent(q)}`
			);
			if (seq !== requestSeq) return;
			results = res.airports;
			open = true;
			// Typing/selecting an exact IATA or ICAO code ("ARN", "ESSA") selects it immediately —
			// no extra click needed.
			const upper = q.trim().toUpperCase();
			const exact = res.airports.find((a) => a.iata === upper || a.icao === upper);
			if (exact) {
				choose(exact);
				return;
			}
		} catch {
			if (seq !== requestSeq) return;
			results = [];
			error = 'Couldn’t search airports.';
			open = true;
		} finally {
			if (seq === requestSeq) busy = false;
		}
	}

	function onInput(event: Event): void {
		const next = (event.currentTarget as HTMLInputElement).value;
		query = next;
		if (value) {
			lastLabel = '';
			onchange(null);
		}
		error = null;
		if (searchTimer !== undefined) window.clearTimeout(searchTimer);
		const q = next.trim();
		if (q.length < 2) {
			requestSeq += 1;
			results = [];
			open = false;
			busy = false;
			return;
		}
		open = true;
		busy = true;
		searchTimer = window.setTimeout(() => void search(q), 180);
	}

	function choose(airport: FlightAirport): void {
		if (searchTimer !== undefined) window.clearTimeout(searchTimer);
		requestSeq += 1;
		lastLabel = labelFor(airport);
		query = lastLabel;
		results = [];
		open = false;
		busy = false;
		error = null;
		onchange(airport);
	}

	function clear(): void {
		if (searchTimer !== undefined) window.clearTimeout(searchTimer);
		requestSeq += 1;
		lastLabel = '';
		query = '';
		results = [];
		open = false;
		busy = false;
		error = null;
		onchange(null);
	}

	function onFocus(): void {
		if (!disabled && query.trim().length >= 2 && results.length > 0) open = true;
	}

	function onKeyDown(event: KeyboardEvent): void {
		if (event.key !== 'Enter' || disabled) return;
		if (value) return;
		const q = query.trim().toUpperCase();
		const pick = results.find((a) => a.iata === q || a.icao === q) ?? results[0];
		if (pick) {
			event.preventDefault();
			choose(pick);
		} else if (q.length >= 2) {
			event.preventDefault();
			if (searchTimer !== undefined) window.clearTimeout(searchTimer);
			void search(q);
		}
	}

	function onFocusOut(event: FocusEvent): void {
		const next = event.relatedTarget as Node | null;
		if (next && (event.currentTarget as HTMLElement).contains(next)) return;
		if (!value) {
			const q = query.trim().toUpperCase();
			const exact = results.find((a) => a.iata === q || a.icao === q);
			if (exact) {
				choose(exact);
				return;
			}
			if (results.length === 1) {
				choose(results[0]);
				return;
			}
		}
		open = false;
	}
</script>

<div class="relative" onfocusout={onFocusOut}>
	<span class="field-label">{label}</span>
	<div class="relative">
		<input
			class="input pr-9"
			type="text"
			autocomplete="off"
			autocapitalize="characters"
			spellcheck="false"
			{placeholder}
			{disabled}
			bind:value={query}
			oninput={onInput}
			onfocus={onFocus}
			onkeydown={onKeyDown}
			data-flight-airport-input={field}
			role="combobox"
			aria-expanded={open}
			aria-controls="flight-airport-list-{field}"
			aria-autocomplete="list"
		/>
		{#if query && !disabled}
			<button
				type="button"
				class="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-full text-[var(--ink-soft)]"
				aria-label="Clear {label}"
				data-flight-airport-clear={field}
				onclick={clear}
			>
				<Icon name="x" size={14} />
			</button>
		{/if}
	</div>
	{#if open && !disabled}
		<div
			id="flight-airport-list-{field}"
			class="absolute left-0 right-0 top-full z-30 mt-1 max-h-64 overflow-y-auto rounded-[16px] border-2 border-[var(--pop-border)] bg-[var(--card)] p-1 shadow-[3px_3px_0_0_var(--pop-shadow)]"
			role="listbox"
			data-flight-airport-results={field}
		>
			{#if error}
				<p class="px-2.5 py-2 text-xs text-[var(--ink-soft)]">{error}</p>
			{:else if busy && results.length === 0}
				<p class="px-2.5 py-2 text-xs text-[var(--ink-soft)]">Searching airports…</p>
			{:else if results.length === 0}
				<p class="px-2.5 py-2 text-xs text-[var(--ink-soft)]">No matching airports.</p>
			{:else}
				{#each results as airport (airport.icao + '|' + airport.iata)}
					<button
						type="button"
						class="flex w-full items-start gap-2 rounded-[12px] px-2.5 py-2 text-left hover:bg-[var(--sunken)]"
						role="option"
						aria-selected="false"
						data-flight-airport-option
						data-airport-field={field}
						data-airport-code={airport.iata}
						onmousedown={(event) => event.preventDefault()}
						onclick={() => choose(airport)}
					>
						<span class="mt-0.5 inline-flex min-w-[42px] shrink-0 justify-center rounded-full border-2 border-[var(--pop-border)] bg-[var(--butter-soft)] px-1.5 py-0.5 font-display text-[11px] font-bold leading-none">
							{airport.iata}
						</span>
						<span class="min-w-0 flex-1">
							<span class="block truncate text-xs font-semibold text-[var(--ink)]">
								{airport.name}
							</span>
							<span class="block truncate text-[11px] text-[var(--ink-soft)]">
								{airport.icao}{#if airport.city} · {airport.city}{/if}{#if airport.country} · {airport.country}{/if}
							</span>
						</span>
					</button>
				{/each}
			{/if}
		</div>
	{/if}
</div>
