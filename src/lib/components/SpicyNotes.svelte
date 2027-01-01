<script lang="ts">
	import { onDestroy, onMount } from 'svelte';
	import { api, errorMessage } from '#lib/client/api.ts';
	import { confirmAction } from '#lib/client/confirm.ts';
	import { dayLabel, formatClock } from '#lib/client/format.ts';
	import { readLiveEvent } from '#lib/client/live-events.ts';
	import { LIVE_EVENT_NAME } from '#lib/shared/live-events.ts';
	import { session } from '#lib/client/session.svelte.ts';
	import { spicy } from '#lib/client/spicy.svelte.ts';
	import { toasts } from '#lib/client/toast.svelte.ts';
	import { DEFAULT_ACCENTS, resolveAccentColor } from '#lib/shared/accents.ts';
	import { LIMITS } from '#lib/shared/constants.ts';
	import { decryptStringFromBase64, encryptStringToBase64 } from '#lib/shared/spicy-crypto.ts';
	import type { Role, SpicyNote, SpicyNoteResponse, SpicyNotesResponse } from '#lib/shared/types.ts';
	import Icon from './Icon.svelte';
	import Pip from './Pip.svelte';
	import Sheet from './Sheet.svelte';

	// Shared Spicy notes: the server only stores ciphertext (`body` = base64(iv || ciphertext));
	// every note is decrypted in memory here and disappears from memory on lock / unmount.

	let me = $derived(session.me);
	let myRole = $derived<Role>(me?.user.role ?? 'owner');
	let otherRole = $derived<Role>(myRole === 'owner' ? 'partner' : 'owner');
	let otherName = $derived(me?.partner && me.partner.claimed ? me.partner.displayName : 'your person');
	let myColor = $derived(resolveAccentColor(myRole, me?.user.accentColor));
	let otherColor = $derived(me?.partner?.accentColor ?? DEFAULT_ACCENTS[otherRole]);
	function colorFor(role: Role): string {
		return role === myRole ? myColor : otherColor;
	}

	let nowMs = $state(Date.now());
	let notes = $state<SpicyNote[]>([]);
	let texts = $state<Record<string, string>>({});
	let failed = $state<Record<string, boolean>>({});
	let loaded = $state(false);
	let loading = $state(false);
	let loadError = $state<string | null>(null);
	let disposed = false;

	// ---- editor sheet
	let editorOpen = $state(false);
	let editingId = $state<string | null>(null);
	let draft = $state('');
	let saving = $state(false);
	let formError = $state<string | null>(null);
	let deletingId = $state<string | null>(null);

	function when(iso: string): string {
		return `${dayLabel(iso, nowMs)} · ${formatClock(iso)}`;
	}

	function isEdited(note: SpicyNote): boolean {
		return Date.parse(note.updatedAt) - Date.parse(note.createdAt) > 1000;
	}

	async function decodeNotes(list: SpicyNote[]): Promise<void> {
		const key = spicy.key;
		if (!key) return;
		for (const note of list) {
			if (disposed) return;
			try {
				const text = await decryptStringFromBase64(key, note.body);
				if (disposed) return;
				texts = { ...texts, [note.id]: text };
			} catch {
				if (!disposed) failed = { ...failed, [note.id]: true };
			}
		}
	}

	async function loadNotes(): Promise<void> {
		if (loading) return;
		loading = true;
		loadError = null;
		try {
			const res = await api.get<SpicyNotesResponse>('/api/v1/spicy/notes');
			if (disposed) return;
			notes = res.notes;
			texts = {};
			failed = {};
			loaded = true;
			await decodeNotes(res.notes);
		} catch (err) {
			loadError = errorMessage(err, "Couldn't load Spicy notes.");
			loaded = true;
		} finally {
			loading = false;
		}
	}

	function openNew(): void {
		editingId = null;
		draft = '';
		formError = null;
		editorOpen = true;
	}

	function openEdit(note: SpicyNote): void {
		if (texts[note.id] === undefined) {
			toasts.show("Couldn't decrypt that note to edit it.", 'error');
			return;
		}
		editingId = note.id;
		draft = texts[note.id];
		formError = null;
		editorOpen = true;
	}

	function closeEditor(): void {
		if (saving) return;
		editorOpen = false;
		formError = null;
		draft = '';
		editingId = null;
	}

	async function saveNote(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (saving) return;
		const text = draft.trim();
		if (!text) {
			formError = 'Write something first.';
			return;
		}
		saving = true;
		formError = null;
		try {
			const key = spicy.key;
			if (!key) throw new Error('Spicy is locked.');
			const body = await encryptStringToBase64(key, text);
			if (editingId) {
				const res = await api.patch<SpicyNoteResponse>(`/api/v1/spicy/notes/${editingId}`, { body });
				notes = notes.map((note) => (note.id === res.note.id ? res.note : note));
				texts = { ...texts, [res.note.id]: text };
				toasts.show('Note saved', 'success');
			} else {
				const res = await api.post<SpicyNoteResponse>('/api/v1/spicy/notes', { body });
				notes = [res.note, ...notes];
				texts = { ...texts, [res.note.id]: text };
				toasts.show('Note added 🔒', 'success');
			}
			editorOpen = false;
			draft = '';
			editingId = null;
		} catch (err) {
			formError = errorMessage(err, "Couldn't save that note.");
		} finally {
			saving = false;
		}
	}

	async function deleteNote(note: SpicyNote): Promise<void> {
		if (deletingId) return;
		if (
			!(await confirmAction({
				title: 'Delete note?',
				message: 'Delete this Spicy note for both of you? This cannot be undone.',
				confirmLabel: 'Delete',
				tone: 'danger'
			}))
		) {
			return;
		}
		deletingId = note.id;
		try {
			await api.del(`/api/v1/spicy/notes/${note.id}`);
			notes = notes.filter((entry) => entry.id !== note.id);
			const nextTexts = { ...texts };
			delete nextTexts[note.id];
			texts = nextTexts;
			const nextFailed = { ...failed };
			delete nextFailed[note.id];
			failed = nextFailed;
			toasts.show('Deleted');
		} catch (err) {
			toasts.show(errorMessage(err, "Couldn't delete that note."), 'error');
		} finally {
			deletingId = null;
		}
	}

	let ticker: number | undefined;

	/** Content-free SSE doorbell: new Spicy content/note was committed by the other person. */
	function onLiveEvent(event: Event): void {
		if (disposed || saving || deletingId) return;
		if (readLiveEvent(event)?.type === 'spicy') void loadNotes();
	}

	onMount(() => {
		window.addEventListener(LIVE_EVENT_NAME, onLiveEvent);
		void loadNotes();
		ticker = window.setInterval(() => (nowMs = Date.now()), 60_000);
	});

	onDestroy(() => {
		disposed = true;
		window.removeEventListener(LIVE_EVENT_NAME, onLiveEvent);
		if (ticker) clearInterval(ticker);
		notes = [];
		texts = {};
		failed = {};
	});
</script>

<div class="mt-4">
	<div class="flex items-center justify-between gap-3">
		<p class="text-sm text-[var(--ink-soft)]">
			{#if loaded}
				<span class="font-display font-semibold text-[var(--ink)]">{notes.length}</span>
				{notes.length === 1 ? 'note' : 'notes'}
			{:else}
				Decrypting…
			{/if}
		</p>
		<button type="button" class="btn btn-sm btn-coral shrink-0" onclick={openNew}>
			<Icon name="plus" size={16} /> New note
		</button>
	</div>

	{#if !loaded && loading}
		<div class="mt-4 space-y-2.5" aria-hidden="true">
			{#each [0, 1] as index (index)}
				<div class="skeleton h-24 w-full !rounded-[20px]"></div>
			{/each}
		</div>
	{:else if loadError && notes.length === 0}
		<div class="card-pop mt-4 p-5">
			<div class="flex items-center gap-3">
				<Pip size={64} pose="sleepy" soft />
				<div>
					<p class="font-display text-[17px] leading-tight">Couldn't load Spicy notes</p>
					<p class="text-sm text-[var(--ink-soft)]">{loadError}</p>
				</div>
			</div>
			<button type="button" class="btn btn-sm mt-4" onclick={() => void loadNotes()}>
				<Icon name="refresh" size={16} /> Try again
			</button>
		</div>
	{:else if notes.length === 0}
		<div class="card-pop mt-4 flex flex-col items-center px-6 py-8 text-center">
			<Pip size={104} pose="happy" soft />
			<h2 class="mt-2 text-[22px] leading-tight">No notes yet</h2>
			<button type="button" class="btn btn-primary mt-4" onclick={openNew}>
				<Icon name="note" size={18} /> New note
			</button>
		</div>
	{:else}
		<div class="mt-3 space-y-3">
			{#each notes as note (note.id)}
				<article class="card-pop-sm p-4">
					<div class="flex items-center justify-between gap-2">
						<p class="flex min-w-0 items-center gap-1.5 text-xs text-[var(--ink-soft)]">
							<span
								class="h-2.5 w-2.5 shrink-0 rounded-full border border-[var(--pop-border)]"
								style="background: {colorFor(note.addedBy)};"
								aria-hidden="true"
							></span>
							<span class="truncate">
								{note.addedBy === myRole ? 'You' : otherName} · {when(note.createdAt)}{isEdited(note) ? ' · edited' : ''}
							</span>
						</p>
						<div class="flex shrink-0 items-center gap-0.5">
							<button
								type="button"
								class="icon-btn !h-9 !w-9"
								aria-label="Edit note"
								title="Edit note"
								disabled={deletingId === note.id}
								onclick={() => openEdit(note)}
							>
								<Icon name="pencil" size={16} />
							</button>
							<button
								type="button"
								class="icon-btn !h-9 !w-9 !text-[var(--ink-soft)] hover:!text-[var(--ink)]"
								aria-label="Delete note"
								title="Delete note"
								disabled={deletingId === note.id}
								onclick={() => void deleteNote(note)}
							>
								<Icon name="trash" size={16} />
							</button>
						</div>
					</div>
					{#if failed[note.id]}
						<p class="mt-2 flex items-center gap-2 text-sm text-[var(--ink-soft)]">
							<Icon name="alert" size={16} /> This note couldn't be decrypted on this device.
						</p>
					{:else if texts[note.id] !== undefined}
						<p class="mt-2 whitespace-pre-wrap break-words text-[15px] leading-relaxed">{texts[note.id]}</p>
					{:else}
						<div class="mt-3 space-y-2" aria-hidden="true">
							<div class="skeleton h-3.5 w-4/5"></div>
							<div class="skeleton h-3.5 w-3/5"></div>
						</div>
					{/if}
				</article>
			{/each}
		</div>
	{/if}
</div>

<!-- Note editor -->
<Sheet open={editorOpen} title={editingId ? 'Edit Spicy note' : 'New Spicy note'} onclose={closeEditor}>
	<form onsubmit={saveNote}>
		<label class="field-label" for="spicy-note-text">Note</label>
		<textarea
			id="spicy-note-text"
			class="input textarea !min-h-[170px]"
			maxlength={LIMITS.spicyNotePlainMax}
			placeholder="write something just for the two of you…"
			value={draft}
			oninput={(event) => {
				draft = event.currentTarget.value;
				formError = null;
			}}
			disabled={saving}
		></textarea>
		<p class="mt-1.5 text-right text-xs tabular-nums text-[var(--ink-soft)]">
			{draft.length}/{LIMITS.spicyNotePlainMax}
		</p>
		{#if formError}
			<p
				class="mt-3 rounded-[16px] border-2 border-[var(--cherry)] bg-[var(--cherry-soft)] px-3.5 py-2.5 text-sm font-medium"
				role="alert"
			>
				{formError}
			</p>
		{/if}
		<button type="submit" class="btn btn-primary btn-lg btn-block mt-4" disabled={saving}>
			{#if saving}
				<span
					class="inline-block h-4 w-4 animate-spin rounded-full border-[3px] border-current border-t-transparent"
					aria-hidden="true"
				></span>
				Encrypting &amp; saving…
			{:else}
				<Icon name="lock" size={19} />
				{editingId ? 'Save changes' : 'Save note'}
			{/if}
		</button>
		<button type="button" class="btn btn-quiet btn-block mt-2" disabled={saving} onclick={closeEditor}>
			Cancel
		</button>
	</form>
</Sheet>
