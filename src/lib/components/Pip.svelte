<script lang="ts">
	// Pip — the little blob mascot. Pure inline SVG so it inherits theme colours.
	interface Props {
		size?: number;
		pose?: 'happy' | 'wink' | 'sleepy';
		soft?: boolean;
		class?: string;
	}
	let { size = 120, pose = 'happy', soft = false, class: className = '' }: Props = $props();
</script>

<svg
	xmlns="http://www.w3.org/2000/svg"
	width={size}
	height={size}
	viewBox="0 0 240 240"
	fill="none"
	class={className}
	aria-hidden="true"
>
	<g transform="translate(0 8)">
		<path
			d="M 43 150 C 30 104 66 44 120 44 C 174 44 210 104 197 150 C 189 188 158 208 120 208 C 82 208 51 188 43 150 Z"
			fill={soft ? 'var(--card)' : 'var(--coral)'}
			stroke="var(--pop-border)"
			stroke-width="7"
			stroke-linejoin="round"
		/>
		<path
			d="M 52 150 C 42 112 72 58 120 58 C 168 58 198 112 188 150 C 181 182 155 198 120 198 C 85 198 59 182 52 150 Z"
			fill="#FFF6E9"
		/>
		<path
			d="M 56 160 C 62 186 88 204 120 204 C 152 204 178 186 184 160 C 170 178 148 186 120 186 C 92 186 70 178 56 160 Z"
			fill="#FFF6E9"
			opacity="0"
		/>
		<circle cx="76" cy="150" r="9" fill="#FFC4BB" />
		<circle cx="164" cy="150" r="9" fill="#FFC4BB" />
		{#if pose === 'happy'}
			<ellipse cx="99" cy="128" rx="7" ry="9" fill="#1F1B2D" />
			<ellipse cx="141" cy="128" rx="7" ry="9" fill="#1F1B2D" />
			<path d="M 108 150 Q 120 162 132 150" stroke="#1F1B2D" stroke-width="6" stroke-linecap="round" />
		{:else if pose === 'wink'}
			<ellipse cx="99" cy="128" rx="7" ry="9" fill="#1F1B2D" />
			<path d="M 131 128 Q 141 120 151 128" stroke="#1F1B2D" stroke-width="6" stroke-linecap="round" />
			<path d="M 108 150 Q 120 164 134 148" stroke="#1F1B2D" stroke-width="6" stroke-linecap="round" />
		{:else}
			<path d="M 90 130 Q 99 137 108 130" stroke="#1F1B2D" stroke-width="6" stroke-linecap="round" />
			<path d="M 132 130 Q 141 137 150 130" stroke="#1F1B2D" stroke-width="6" stroke-linecap="round" />
			<path d="M 112 152 Q 120 158 128 152" stroke="#1F1B2D" stroke-width="6" stroke-linecap="round" />
		{/if}
		<!-- sparkles -->
		<path
			d="M 196 36 Q 198 50 210 52 Q 198 54 196 68 Q 194 54 182 52 Q 194 50 196 36 Z"
			fill="var(--butter)"
			stroke="var(--pop-border)"
			stroke-width="4.5"
			stroke-linejoin="round"
		/>
		<path
			d="M 44 62 Q 45.5 70 53 71.5 Q 45.5 73 44 81 Q 42.5 73 35 71.5 Q 42.5 70 44 62 Z"
			fill="#FFF6E9"
			stroke="var(--pop-border)"
			stroke-width="4"
			stroke-linejoin="round"
		/>
	</g>
</svg>
