// Main dock sections, in dock order. Shared by the BottomNav (rendering + active highlight) and
// the horizontal section swipe navigation so both always agree on order and path matching.

export interface DockSection {
	href: string;
	label: string;
	icon: string;
	match: (path: string) => boolean;
}

export const DOCK_SECTIONS: DockSection[] = [
	{
		href: '/',
		label: 'Home',
		icon: 'inbox',
		// Settings is reached from the Home header, so Home stays highlighted while it is open.
		match: (p) =>
			p === '/' ||
			p.startsWith('/inbox') ||
			p.startsWith('/sent') ||
			p.startsWith('/map') ||
			p.startsWith('/settings')
	},
	{
		href: '/chat',
		label: 'Chat',
		icon: 'chat',
		match: (p) => p.startsWith('/chat')
	},
	{
		href: '/send',
		label: 'Send',
		icon: 'send',
		match: (p) => p.startsWith('/send')
	},
	{
		href: '/history',
		label: 'History',
		icon: 'clock',
		match: (p) => p.startsWith('/history') || p.startsWith('/trips')
	},
	{
		href: '/spicy',
		label: 'Spicy',
		icon: 'flame',
		match: (p) => p.startsWith('/spicy')
	}
];

/** Index of the dock section for a pathname, or -1 when the path is not a dock section. */
export function dockSectionIndex(pathname: string): number {
	return DOCK_SECTIONS.findIndex((section) => section.match(pathname));
}
