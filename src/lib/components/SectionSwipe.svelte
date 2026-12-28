<script lang="ts">
	import { onMount } from 'svelte';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { DOCK_SECTIONS, dockSectionIndex } from '#lib/client/sections.ts';

	// Horizontal side-scrolling between the main dock sections (Home · Chat · Send · History · Spicy):
	//  - touch/pen: swipe left → next section, swipe right → previous section;
	//  - desktop trackpad / horizontal wheel: scroll left/right → next/previous section.
	// Never starts on controls, inputs, open sheets, maps, horizontally scrollable rails, the dock /
	// composer, or Chat message rows (whose rightward swipe is reserved for swipe-to-reply).

	const SWIPE_NAV_THRESHOLD = 64;
	const SWIPE_NAV_MAX_MS = 900;
	const EDGE_IGNORE_PX = 20;
	const WHEEL_THRESHOLD = 70;
	const WHEEL_IDLE_MS = 240;
	const WHEEL_UNLOCK_MS = 320;
	const NAV_COOLDOWN_MS = 350;

	// Targets that own their own gestures/scroll or shouldn't start a section swipe.
	const IGNORE_SELECTOR = [
		'input',
		'textarea',
		'select',
		'option',
		'button',
		'a',
		'label',
		'audio',
		'video',
		'canvas',
		'[contenteditable=""]',
		'[contenteditable="true"]',
		'[role="slider"]',
		'[role="application"]',
		'[role="dialog"]',
		'[data-no-section-swipe]',
		// Chat message rows: swipe right = reply (handled by ChatPanel).
		'[data-chat-id]',
		'.chat-composer',
		'.nav-dock'
	].join(', ');

	let pathname = $derived(page.url.pathname);
	let navBusy = false;

	function modalOpen(): boolean {
		return Boolean(document.querySelector('[role="dialog"][aria-modal="true"]'));
	}

	/** True for controls, maps, the dock/composer, chat bubbles or horizontal scroll rails. */
	function isBlockedTarget(target: EventTarget | null): boolean {
		if (!(target instanceof Element)) return false;
		if (target.closest(IGNORE_SELECTOR)) return true;
		// Let horizontal scroll containers (photo rail, etc.) scroll themselves.
		let node: Element | null = target;
		while (node && node !== document.documentElement) {
			const style = getComputedStyle(node);
			if (
				(style.overflowX === 'auto' || style.overflowX === 'scroll') &&
				node.scrollWidth > node.clientWidth + 4
			) {
				return true;
			}
			node = node.parentElement;
		}
		return false;
	}

	/** step +1 = next dock section (swipe left), -1 = previous section (swipe right). */
	function navigateByStep(step: number): void {
		if (navBusy || modalOpen()) return;
		const index = dockSectionIndex(pathname);
		if (index < 0) return;
		const next = index + step;
		if (next < 0 || next >= DOCK_SECTIONS.length) return;
		navBusy = true;
		void goto(DOCK_SECTIONS[next].href)
			.catch(() => {})
			.finally(() => {
				window.setTimeout(() => {
					navBusy = false;
				}, NAV_COOLDOWN_MS);
			});
	}

	// ---- touch / pen swipe ----------------------------------------------------------------
	interface SwipeTrack {
		pointerId: number;
		startX: number;
		startY: number;
		startT: number;
	}
	let track: SwipeTrack | null = null;

	function onPointerDown(event: PointerEvent): void {
		if (event.pointerType === 'mouse') return; // mouse drags select text / drag things
		if (!event.isPrimary) {
			track = null; // second finger: pinch etc., never a section swipe
			return;
		}
		track = null;
		if (modalOpen()) return;
		// Chat composer keyboard is open: don't switch sections while typing.
		if (document.documentElement.classList.contains('chat-keyboard-open')) return;
		// Ignore swipes starting at the screen edges (browser back/forward + system gestures).
		if (
			event.clientX <= EDGE_IGNORE_PX ||
			event.clientX >= window.innerWidth - EDGE_IGNORE_PX
		) {
			return;
		}
		if (isBlockedTarget(event.target)) return;
		track = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startY: event.clientY,
			startT: performance.now()
		};
	}

	function onPointerMove(event: PointerEvent): void {
		const g = track;
		if (!g || g.pointerId !== event.pointerId) return;
		const dx = event.clientX - g.startX;
		const dy = event.clientY - g.startY;
		// Vertical scrolling took over: abandon this gesture so normal scrolling is untouched.
		if (Math.abs(dy) > 14 && Math.abs(dy) >= Math.abs(dx)) {
			track = null;
		}
	}

	function onPointerUp(event: PointerEvent): void {
		const g = track;
		if (!g || g.pointerId !== event.pointerId) return;
		track = null;
		if (modalOpen()) return;
		const dx = event.clientX - g.startX;
		const dy = event.clientY - g.startY;
		const elapsed = performance.now() - g.startT;
		if (elapsed > SWIPE_NAV_MAX_MS) return;
		if (Math.abs(dx) < SWIPE_NAV_THRESHOLD) return;
		if (Math.abs(dx) < Math.abs(dy) * 1.5) return;
		navigateByStep(dx < 0 ? 1 : -1);
	}

	function onPointerCancel(event: PointerEvent): void {
		if (track && track.pointerId === event.pointerId) track = null;
	}

	// ---- desktop trackpad / horizontal wheel ----------------------------------------------
	let wheelAccum = 0;
	let wheelLocked = false;
	let wheelResetTimer: number | undefined;
	let wheelUnlockTimer: number | undefined;

	function unlockWheelLater(): void {
		clearTimeout(wheelUnlockTimer);
		wheelUnlockTimer = window.setTimeout(() => {
			wheelLocked = false;
		}, WHEEL_UNLOCK_MS);
	}

	function onWheel(event: WheelEvent): void {
		if (event.ctrlKey || event.metaKey) return; // pinch zoom, not navigation
		if (modalOpen()) return;
		if (document.documentElement.classList.contains('chat-keyboard-open')) return;
		if (isBlockedTarget(event.target)) return;
		const scale = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerWidth : 1;
		const dx = event.deltaX * scale;
		const dy = event.deltaY * scale;
		// Only clearly horizontal scrolls count; vertical page scrolling is untouched.
		if (Math.abs(dx) < 1 || Math.abs(dx) <= Math.abs(dy) * 1.2) return;
		if (wheelLocked) {
			// Trackpad momentum after a section jump: swallow it so one swipe moves one section.
			unlockWheelLater();
			return;
		}
		wheelAccum += dx;
		clearTimeout(wheelResetTimer);
		wheelResetTimer = window.setTimeout(() => {
			wheelAccum = 0;
		}, WHEEL_IDLE_MS);
		if (Math.abs(wheelAccum) >= WHEEL_THRESHOLD) {
			// Scrolling right (deltaX > 0) advances to the next section, like swiping left.
			const step = wheelAccum > 0 ? 1 : -1;
			wheelAccum = 0;
			wheelLocked = true;
			unlockWheelLater();
			navigateByStep(step);
		}
	}

	onMount(() => {
		window.addEventListener('pointerdown', onPointerDown, { passive: true });
		window.addEventListener('pointermove', onPointerMove, { passive: true });
		window.addEventListener('pointerup', onPointerUp, { passive: true });
		window.addEventListener('pointercancel', onPointerCancel, { passive: true });
		window.addEventListener('wheel', onWheel, { passive: true });
		return () => {
			window.removeEventListener('pointerdown', onPointerDown);
			window.removeEventListener('pointermove', onPointerMove);
			window.removeEventListener('pointerup', onPointerUp);
			window.removeEventListener('pointercancel', onPointerCancel);
			window.removeEventListener('wheel', onWheel);
			clearTimeout(wheelResetTimer);
			clearTimeout(wheelUnlockTimer);
		};
	});
</script>
