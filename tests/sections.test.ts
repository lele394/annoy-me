import { describe, expect, it } from 'vitest';
import { DOCK_SECTIONS, dockSectionIndex } from '../src/lib/client/sections.ts';

describe('dock sections (side-scrolling order)', () => {
	it('lists the five main tabs in dock order with Send in the exact centre (3rd)', () => {
		expect(DOCK_SECTIONS.map((section) => section.label)).toEqual([
			'Home',
			'Chat',
			'Send',
			'History',
			'Spicy'
		]);
		expect(DOCK_SECTIONS.map((section) => section.href)).toEqual([
			'/',
			'/chat',
			'/send',
			'/history',
			'/spicy'
		]);
		expect(DOCK_SECTIONS[2]).toMatchObject({ href: '/send', label: 'Send', icon: 'send' });
		expect(DOCK_SECTIONS).toHaveLength(5);
	});

	it('maps paths (including sub-pages) to the right section', () => {
		expect(dockSectionIndex('/')).toBe(0);
		expect(dockSectionIndex('/settings')).toBe(0);
		expect(dockSectionIndex('/map')).toBe(0);
		expect(dockSectionIndex('/inbox')).toBe(0);
		expect(dockSectionIndex('/sent')).toBe(0);
		expect(dockSectionIndex('/chat')).toBe(1);
		expect(dockSectionIndex('/send')).toBe(2);
		expect(dockSectionIndex('/history')).toBe(3);
		expect(dockSectionIndex('/trips/abc')).toBe(3);
		expect(dockSectionIndex('/spicy')).toBe(4);
		expect(dockSectionIndex('/help')).toBe(-1);
	});
});
