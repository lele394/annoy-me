<script lang="ts">
	// Hand-drawn 24px icon set: 2px round strokes, no fills. Keeps the "ink line" feel consistent.
	const ICONS: Record<string, string> = {
		inbox:
			'<path d="M4 13l2.5-7h11L20 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><path d="M4 13h5l1 2h4l1-2h5"/>',
		'map-pin':
			'<path d="M12 21s7-5.5 7-11a7 7 0 1 0-14 0c0 5.5 7 11 7 11z"/><circle cx="12" cy="10" r="2.5"/>',
		settings:
			'<path d="M4 7h9M18 7h2M4 17h2M11 17h9"/><circle cx="15.5" cy="7" r="2.3"/><circle cx="8.5" cy="17" r="2.3"/>',
		heart:
			'<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
		bell: '<path d="M6 9a6 6 0 1 1 12 0c0 5 2 6 2 6H4s2-1 2-6z"/><path d="M10 20a2.2 2.2 0 0 0 4 0"/>',
		image:
			'<rect x="3" y="4" width="18" height="16" rx="3"/><circle cx="8.5" cy="9.5" r="1.5"/><path d="M21 15l-5-4-8 7"/>',
		video:
			'<rect x="3" y="5" width="13" height="14" rx="3"/><path d="M16 10l5-3v10l-5-3z"/>',
		pencil:
			'<path d="M4 20l1-4L16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1z"/><path d="M14.5 6.5l3 3"/>',
		send: '<path d="M21 3L10 14"/><path d="M21 3l-6.5 18-4-7.5L3 9.5 21 3z"/>',
		reply: '<path d="M9 15l-5-5 5-5"/><path d="M4 10h9.5a6.5 6.5 0 0 1 6.5 6.5V19"/>',
		pin: '<path d="M9 3h6"/><path d="M10 3l.8 5.2L7 12v2h10v-2l-3.8-3.8L14 3"/><path d="M12 14v7"/>',
		lock: '<rect x="5" y="11" width="14" height="10" rx="3"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
		battery: '<rect x="2" y="8" width="16" height="8" rx="3"/><path d="M22 11v2"/><path d="M5.5 11v2M8.5 11v2"/>',
		activity: '<path d="M3 12h4l2.5-6 4 12 2.5-6h5"/>',
		check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
		x: '<path d="M6 6l12 12M18 6L6 18"/>',
		plus: '<path d="M12 5v14M5 12h14"/>',
		minus: '<path d="M5 12h14"/>',
		expand: '<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/>',
		trash:
			'<path d="M4 7h16M9 7V5h6v2M6.5 7l1 12.5h9l1-12.5M10 11v5M14 11v5"/>',
		copy: '<rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
		share: '<path d="M12 15V4M8 8l4-4 4 4M5 13v5a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-5"/>',
		'chevron-right': '<path d="M9 6l6 6-6 6"/>',
		'chevron-left': '<path d="M15 6l-6 6 6 6"/>',
		search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
		'chevron-down': '<path d="M6 9l6 6 6-6"/>',
		refresh:
			'<path d="M20 11a8 8 0 0 0-14.5-4M4 4v4h4M4 13a8 8 0 0 0 14.5 4M20 20v-4h-4"/>',
		'wifi-off':
			'<path d="M3 3l18 18M8.5 14.5a5 5 0 0 1 7 0M5.5 11a9 9 0 0 1 3-2M18.5 11a9 9 0 0 0-6.5-2.6M12 19h.01"/>',
		alert: '<path d="M12 4l9 16H3L12 4z"/><path d="M12 10v4M12 17h.01"/>',
		sparkle:
			'<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8L12 3z"/><path d="M19 16l.7 1.8L21.5 18.5l-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7L19 16z"/>',
		camera:
			'<path d="M4 8h3l1.5-2h7L17 8h3a1.5 1.5 0 0 1 1.5 1.5V18a1.5 1.5 0 0 1-1.5 1.5H4A1.5 1.5 0 0 1 2.5 18V9.5A1.5 1.5 0 0 1 4 8z"/><circle cx="12" cy="13.5" r="3.5"/>',
		upload: '<path d="M12 16V5M7.5 9.5L12 5l4.5 4.5M5 19h14"/>',
		clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
		smartphone: '<rect x="7" y="2" width="10" height="20" rx="2.5"/><path d="M11 18h2"/>',
		'log-out': '<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9"/>',
		shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z"/><path d="M9 12l2 2 4-4"/>',
		database:
			'<ellipse cx="12" cy="5.5" rx="7.5" ry="2.8"/><path d="M4.5 5.5v6c0 1.6 3.4 2.8 7.5 2.8s7.5-1.2 7.5-2.8v-6"/><path d="M4.5 11.5v6c0 1.6 3.4 2.8 7.5 2.8s7.5-1.2 7.5-2.8v-6"/>',
		eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
		'eye-off':
			'<path d="M3 3l18 18M10.6 6A9.7 9.7 0 0 1 12 5.8c6 0 9.5 6.2 9.5 6.2a16 16 0 0 1-3 3.8M6.3 8.1A16.5 16.5 0 0 0 2.5 12S6 18.2 12 18.2c1.2 0 2.3-.2 3.3-.6M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
		download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 20h14"/>',
		info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
		pause: '<rect x="6" y="5" width="4" height="14" rx="1.5"/><rect x="14" y="5" width="4" height="14" rx="1.5"/>',
		play: '<path d="M8 5l11 7-11 7V5z"/>',
		eraser:
			'<path d="M7 21l-4.3-4.3a2.4 2.4 0 0 1 0-3.4l9.6-9.6a2.4 2.4 0 0 1 3.4 0l5.6 5.6a2.4 2.4 0 0 1 0 3.4L13 21"/><path d="M22 21H7"/><path d="M5.5 11.5l9 9"/>',
		home: '<path d="M4 11l8-7 8 7v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8z"/><path d="M10 21v-6h4v6"/>',
		link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
		suitcase:
			'<rect x="3" y="8" width="18" height="12" rx="3"/><path d="M9 8V5.5A1.5 1.5 0 0 1 10.5 4h3A1.5 1.5 0 0 1 15 5.5V8"/><path d="M3 13h18M9 13v2M15 13v2"/>',
		user: '<circle cx="12" cy="8" r="3.6"/><path d="M5 20a7 7 0 0 1 14 0"/>',
		users:
			'<circle cx="9" cy="8.5" r="3.2"/><path d="M2.5 19.5a6.5 6.5 0 0 1 13 0"/><path d="M15.8 5.6a3.2 3.2 0 0 1 0 5.9M17.5 14.2a5.8 5.8 0 0 1 4 5.3"/>',
		fill: '<path d="M5.5 11.5l7-7 7 7-6.6 6.6a2 2 0 0 1-2.8 0l-5.5-5.5a2 2 0 0 1 0-2.8z"/><path d="M4.5 7.5L9 3"/><path d="M4 20h9"/><path d="M20 14.5s2.2 2.7 2.2 4.2a2.2 2.2 0 0 1-4.4 0c0-1.5 2.2-4.2 2.2-4.2z"/>',
		droplet: '<path d="M12 3.5s6 6.3 6 10.3a6 6 0 0 1-12 0c0-4 6-10.3 6-10.3z"/>',
		eyedropper:
			'<path d="m2 22 1-1h3l9-9"/><path d="M3 21v-3l9-9"/><path d="m15 6 3.4-3.4a2.1 2.1 0 1 1 3 3L18 9l.4.4a2.1 2.1 0 1 1-3 3l-3.8-3.8a2.1 2.1 0 1 1 3-3l.4.4Z"/>',
		hourglass:
			'<path d="M7 3h10M7 21h10"/><path d="M8 3v3.2c0 2 1.6 3.4 4 5.8 2.4-2.4 4-3.8 4-5.8V3"/><path d="M8 21v-3.2c0-2 1.6-3.4 4-5.8 2.4 2.4 4 3.8 4 5.8V21"/>',
		route:
			'<circle cx="6" cy="19" r="2.5"/><circle cx="18" cy="5" r="2.5"/><path d="M8.5 19H15a3.5 3.5 0 0 0 0-7H9a3.5 3.5 0 0 1 0-7h6.5"/>',
		plane:
			'<path d="M12 2.5c.9 0 1.6 1.2 1.6 2.8v5.1l6.2 3.7c.4.2.6.5.6.9v1.2L13.6 14v4.4l1.9 1.4c.3.2.5.5.5.9v1.1L12 20.7l-4 1.1v-1.1c0-.4.2-.7.5-.9l1.9-1.4V14L3.6 16.2V15c0-.4.2-.7.6-.9l6.2-3.7V5.3c0-1.6.7-2.8 1.6-2.8z"/>',
		flame:
			'<path d="M8.5 14.5A2.5 2.5 0 0 0 11 12c0-1.4-.5-2-1-3-1.1-2.1-.2-4.1 2-6 .5 2.5 2 4.9 4 6.5 2 1.6 3 3.5 3 5.5a7 7 0 1 1-14 0c0-1.2.4-2.3 1-3a2.5 2.5 0 0 0 2.5 2.5z"/>',
		key: '<circle cx="8" cy="15" r="4"/><path d="M11 12L20 3M16 7l3 3M13.5 9.5l2.5 2.5"/>',
		note: '<path d="M6 3h9l5 5v13H6z"/><path d="M15 3v5h5"/><path d="M9 12h6M9 16h5"/>',
		mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0"/><path d="M12 17.5V21M9 21h6"/>',
		stop: '<rect x="6" y="6" width="12" height="12" rx="2.5"/>',
		chat: '<path d="M4 5h16a1.5 1.5 0 0 1 1.5 1.5v9A1.5 1.5 0 0 1 20 17H10l-4.5 3.5V17H4a1.5 1.5 0 0 1-1.5-1.5v-9A1.5 1.5 0 0 1 4 5z"/><path d="M8 9.5h8M8 13h5"/>',
		smile:
			'<circle cx="12" cy="12" r="9"/><path d="M8.5 14.5s1.2 1.7 3.5 1.7 3.5-1.7 3.5-1.7"/><path d="M9 9.5h.01M15 9.5h.01"/>',
		gamepad:
			'<rect x="3" y="7" width="18" height="11" rx="4"/><path d="M8 10v4M6 12h4"/><circle cx="15" cy="11" r=".8"/><circle cx="17.5" cy="13.5" r=".8"/>',
		grid: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18M15 3v18M3 9h18M3 15h18"/>',
		four: '<rect x="3" y="3" width="18" height="18" rx="4"/><circle cx="8.5" cy="8.5" r="2"/><circle cx="15.5" cy="8.5" r="2"/><circle cx="8.5" cy="15.5" r="2"/><circle cx="15.5" cy="15.5" r="2"/>',
		crown:
			'<path d="M4 17l-1-9 5 4 4-7 4 7 5-4-1 9z"/><path d="M4 20h16"/>',
		anchor:
			'<circle cx="12" cy="5" r="2.2"/><path d="M12 7.2V21M5 14a7 7 0 0 0 14 0M8 10h8"/>',
		rotate:
			'<path d="M4 12a8 8 0 0 1 13.7-5.7L20 8M20 4v4h-4M20 12a8 8 0 0 1-13.7 5.7L4 16M4 20v-4h4"/>',
		undo: '<path d="M9 14L4 9l5-5"/><path d="M4 9h10a6 6 0 0 1 0 12h-3"/>'
	};

	interface Props {
		name: string;
		size?: number;
		stroke?: number;
		class?: string;
	}

	let { name, size = 24, stroke = 2, class: className = '' }: Props = $props();
	let paths = $derived(ICONS[name] ?? ICONS.info);
</script>

<svg
	xmlns="http://www.w3.org/2000/svg"
	width={size}
	height={size}
	viewBox="0 0 24 24"
	fill="none"
	stroke="currentColor"
	stroke-width={stroke}
	stroke-linecap="round"
	stroke-linejoin="round"
	aria-hidden="true"
	class={className}
>
	{@html paths}
</svg>
