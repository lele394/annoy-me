#!/usr/bin/env node
// Generates the PWA icon set from inline SVG (Pip the blob). Run once; outputs are committed.
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { ROOT } from './_lib.mjs';

const outDir = path.join(ROOT, 'static', 'icons');
fs.mkdirSync(outDir, { recursive: true });

const INK = '#1F1B2D';
const CREAM = '#FFF6E9';
const CORAL = '#FF6B5C';
const BUTTER = '#FFD447';
const CHEEK = '#FFC4BB';

/** Pip the blob. `bleed` = full-square background for maskable/apple icons. */
function pipSvg({ bleed = false, background = true } = {}) {
	const bg = bleed
		? `<rect width="512" height="512" fill="${CORAL}"/>`
		: `<rect x="16" y="16" width="480" height="480" rx="118" fill="${CORAL}"/>`;
	const sparkle = (cx, cy, r, fill) => `
		<path d="M ${cx} ${cy - r} Q ${cx + r * 0.18} ${cy - r * 0.18} ${cx + r} ${cy} Q ${cx + r * 0.18} ${cy + r * 0.18} ${cx} ${cy + r} Q ${cx - r * 0.18} ${cy + r * 0.18} ${cx - r} ${cy} Q ${cx - r * 0.18} ${cy - r * 0.18} ${cx} ${cy - r} Z"
			fill="${fill}" stroke="${INK}" stroke-width="10" stroke-linejoin="round"/>`;
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
		${background ? bg : ''}
		<g>
			<path d="M 148 300 C 128 232 178 150 256 150 C 334 150 384 232 364 300 C 352 356 308 386 256 386 C 204 386 160 356 148 300 Z"
				fill="${CREAM}" stroke="${INK}" stroke-width="18" stroke-linejoin="round"/>
			<circle cx="170" cy="312" r="17" fill="${CHEEK}"/>
			<circle cx="342" cy="312" r="17" fill="${CHEEK}"/>
			<ellipse cx="214" cy="272" rx="15" ry="19" fill="${INK}"/>
			<ellipse cx="298" cy="272" rx="15" ry="19" fill="${INK}"/>
			<path d="M 230 322 Q 256 346 282 322" fill="none" stroke="${INK}" stroke-width="14" stroke-linecap="round"/>
			${sparkle(398, 112, 34, BUTTER)}
			${sparkle(118, 148, 19, CREAM)}
		</g>
	</svg>`;
}

async function render(svg, size, file, { flatten = false } = {}) {
	let img = sharp(Buffer.from(svg), { density: 384 }).resize(size, size);
	if (flatten) img = img.flatten({ background: CORAL });
	await img.png().toFile(path.join(outDir, file));
	console.log('wrote', path.relative(ROOT, path.join(outDir, file)));
}

const rounded = pipSvg();
const bleed = pipSvg({ bleed: true });
await render(rounded, 192, 'icon-192.png');
await render(rounded, 512, 'icon-512.png');
await render(bleed, 512, 'icon-512-maskable.png');
await render(bleed, 180, 'apple-touch-icon.png');
// Small badge: just Pip's face, cream on transparent (Android tints it).
const badgeSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">
	<path d="M 110 300 C 84 220 150 120 256 120 C 362 120 428 220 402 300 C 386 366 328 400 256 400 C 184 400 126 366 110 300 Z" fill="#FFFFFF"/>
	<circle cx="206" cy="262" r="26" fill="${INK}"/><circle cx="306" cy="262" r="26" fill="${INK}"/>
	<path d="M 224 326 Q 256 356 288 326" fill="none" stroke="${INK}" stroke-width="22" stroke-linecap="round"/>
</svg>`;
await render(badgeSvg, 72, 'badge-72.png');
fs.writeFileSync(path.join(outDir, 'favicon.svg'), pipSvg(), 'utf8');
console.log('wrote static/icons/favicon.svg');
