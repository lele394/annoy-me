// Builds the two "Sticker & Ink" vector map styles from the open OpenFreeMap Liberty style
// (OpenMapTiles schema, data © OpenStreetMap contributors) and writes them to
// src/lib/client/map/style-light.json and style-dark.json.
//
// Run with `npm run map:style` when you want to refresh the base layers from upstream.
// The generated files are checked in; the app never fetches a third-party style at runtime —
// it only loads vector tiles + glyphs from OpenFreeMap (see design_docs/07 §6.2).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE_STYLE_URL = 'https://tiles.openfreemap.org/styles/liberty';
const TILE_SOURCE_URL = 'https://tiles.openfreemap.org/planet';
const GLYPHS_URL = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';
const OUT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/lib/client/map');

/** Layers from Liberty that need a sprite sheet (icons/patterns) or raster tiles — dropped for the app's clean style. */
const DROPPED = new Set([
	'natural_earth',
	'landcover_wetland',
	'road_area_pattern',
	'road_one_way_arrow',
	'road_one_way_arrow_opposite',
	'road_major_rail_hatching',
	'road_transit_rail_hatching',
	'tunnel_major_rail_hatching',
	'tunnel_transit_rail_hatching',
	'bridge_major_rail_hatching',
	'bridge_transit_rail_hatching',
	'poi_r20',
	'poi_r7',
	'poi_r1',
	'poi_transit',
	'highway-shield-non-us',
	'highway-shield-us-interstate',
	'road_shield_us',
	'airport',
	'building-3d'
]);

/**
 * Colours mirror the app's CSS custom properties (src/app.css):
 * paper/card/sunken, ink/ink-soft/hairline, coral, sky, butter, mint (+ their dark variants).
 */
const PALETTES = {
	light: {
		land: '#f8f1e2',
		water: '#c9dcff',
		waterway: '#8db4f7',
		waterLabel: '#3f66ad',
		wood: '#cdeedb',
		grass: '#e2f5e3',
		ice: '#eef4ff',
		sand: '#fff0c2',
		park: '#d9f4e3',
		parkOutline: '#7fd0ac',
		residential: '#f3ebdb',
		pitch: '#c9edd8',
		track: '#ffe0d6',
		cemetery: '#e3f1e0',
		hospital: '#ffe3dd',
		school: '#fff3c9',
		aerowayFill: '#ece4f4',
		aerowayLine: '#ffffff',
		building: '#ece0c9',
		buildingOutline: '#d9c7a8',
		boundary: '#b8accb',
		boundary3: '#d4cadd',
		disputed: '#ff6b5c',
		casingMajor: '#1f1b2d',
		casingMinor: '#d6c7ad',
		casingService: '#e2d6bf',
		roadMotorway: '#ff8b7e',
		roadTrunkPrimary: '#ffd447',
		roadSecondary: '#ffffff',
		roadMinor: '#ffffff',
		roadService: '#ffffff',
		roadLink: '#ffffff',
		roadPath: '#b9a98e',
		rail: '#8b839e',
		roadLabel: '#6a6478',
		placeLabel: '#1f1b2d',
		otherLabel: '#6a6478',
		halo: '#fbf6ec'
	},
	dark: {
		land: '#131118',
		water: '#1c2a4a',
		waterway: '#3d62a8',
		waterLabel: '#82a9ff',
		wood: '#173229',
		grass: '#152c26',
		ice: '#1e2638',
		sand: '#3b3320',
		park: '#17352c',
		parkOutline: '#2e7a5f',
		residential: '#191722',
		pitch: '#1a3a30',
		track: '#3b2530',
		cemetery: '#1a2e27',
		hospital: '#3b2530',
		school: '#3b3320',
		aerowayFill: '#221f2e',
		aerowayLine: '#4a4560',
		building: '#262332',
		buildingOutline: '#353143',
		boundary: '#4a4560',
		boundary3: '#353143',
		disputed: '#ff8375',
		casingMajor: '#07060b',
		casingMinor: '#0b0a11',
		casingService: '#0b0a11',
		roadMotorway: '#ff8375',
		roadTrunkPrimary: '#ffd86b',
		roadSecondary: '#3a3648',
		roadMinor: '#2e2b3b',
		roadService: '#262332',
		roadLink: '#3a3648',
		roadPath: '#6a6478',
		rail: '#6f6885',
		roadLabel: '#aba5bc',
		placeLabel: '#f7f2e8',
		otherLabel: '#aba5bc',
		halo: '#131118'
	}
};

/** Sticker-style ink outline for primary/trunk/motorway roads: bold enough to read at street level. */
const MAJOR_CASING_WIDTH = ['interpolate', ['exponential', 1.2], ['zoom'], 5, 0.7, 6, 1.3, 7, 2.5, 20, 24];

const LANDCOVER = { wood: 'wood', grass: 'grass', ice: 'ice', sand: 'sand' };
const LANDUSE = {
	landuse_residential: 'residential',
	landuse_pitch: 'pitch',
	landuse_track: 'track',
	landuse_cemetery: 'cemetery',
	landuse_hospital: 'hospital',
	landuse_school: 'school'
};

function roadKind(id) {
	if (id.includes('path_pedestrian')) return 'path';
	if (id.includes('service_track')) return 'service';
	if (id.includes('motorway')) return 'motorway';
	if (id.includes('trunk_primary')) return 'trunk';
	if (id.includes('secondary_tertiary')) return 'secondary';
	if (id.includes('minor') || id.includes('street')) return 'minor';
	if (id.includes('link')) return 'link';
	if (id.includes('rail')) return 'rail';
	return null;
}

function styleLayer(src, p) {
	const layer = structuredClone(src);
	const paint = layer.paint ?? {};
	const layout = layer.layout ?? {};

	if (layer.id === 'background') {
		layer.paint = { 'background-color': p.land };
		return layer;
	}

	if (layer.id === 'park') {
		layer.paint = { 'fill-color': p.park, 'fill-opacity': 0.9 };
		return layer;
	}
	if (layer.id === 'park_outline') {
		paint['line-color'] = p.parkOutline;
		paint['line-opacity'] = 0.85;
		layer.paint = paint;
		return layer;
	}
	if (layer.id.startsWith('landcover_')) {
		const key = LANDCOVER[layer.id.replace('landcover_', '')];
		if (!key) throw new Error(`Unhandled landcover layer: ${layer.id}`);
		paint['fill-color'] = p[key];
		if (layer.id === 'landcover_wood') paint['fill-opacity'] = 0.55;
		if (layer.id === 'landcover_grass') paint['fill-opacity'] = 0.5;
		layer.paint = paint;
		return layer;
	}
	if (LANDUSE[layer.id]) {
		layer.paint = { 'fill-color': p[LANDUSE[layer.id]] };
		return layer;
	}
	if (layer.id === 'water') {
		layer.paint = { 'fill-color': p.water };
		return layer;
	}
	if (layer.id.startsWith('waterway_') && layer.type === 'line') {
		paint['line-color'] = p.waterway;
		if (layer.id === 'waterway_tunnel') paint['line-opacity'] = 0.5;
		layer.paint = paint;
		return layer;
	}
	if (layer.id.startsWith('aeroway_')) {
		if (layer.type === 'fill') layer.paint = { 'fill-color': p.aerowayFill, 'fill-opacity': 1 };
		else {
			paint['line-color'] = p.aerowayLine;
			layer.paint = paint;
		}
		return layer;
	}
	if (layer.id === 'building') {
		paint['fill-color'] = p.building;
		paint['fill-outline-color'] = p.buildingOutline;
		delete layer.maxzoom; // Liberty switches to building-3d at z14; our flat sticker buildings stay.
		layer.paint = paint;
		return layer;
	}
	if (layer.id === 'boundary_2') {
		paint['line-color'] = p.boundary;
		layer.paint = paint;
		return layer;
	}
	if (layer.id === 'boundary_3') {
		paint['line-color'] = p.boundary3;
		layer.paint = paint;
		return layer;
	}
	if (layer.id === 'boundary_disputed') {
		paint['line-color'] = p.disputed;
		layer.paint = paint;
		return layer;
	}

	// Roads, rail, tunnels and bridges (everything on the transportation source layer).
	if (layer['source-layer'] === 'transportation' && layer.type === 'line') {
		const kind = roadKind(layer.id);
		if (!kind) throw new Error(`Unhandled transportation layer: ${layer.id}`);
		if (kind === 'rail') {
			paint['line-color'] = p.rail;
			layer.paint = paint;
			return layer;
		}
		const isCasing = layer.id.includes('casing');
		const isTunnel = layer.id.startsWith('tunnel_');
		const isPath = layer.id.includes('path_pedestrian');
		if (isPath) {
			paint['line-color'] = kind === 'path' ? p.roadPath : p.roadPath;
			layer.paint = paint;
			return layer;
		}
		if (isCasing) {
			const major = kind === 'motorway' || kind === 'trunk';
			paint['line-color'] = major ? p.casingMajor : kind === 'service' ? p.casingService : p.casingMinor;
			if (major) paint['line-width'] = MAJOR_CASING_WIDTH;
			if (isTunnel) paint['line-opacity'] = 0.6;
			layer.paint = paint;
			return layer;
		}
		const fillKey = {
			motorway: 'roadMotorway',
			trunk: 'roadTrunkPrimary',
			secondary: 'roadSecondary',
			minor: 'roadMinor',
			service: 'roadService',
			link: 'roadLink',
			path: 'roadPath'
		}[kind];
		paint['line-color'] = p[fillKey];
		if (isTunnel) paint['line-opacity'] = 0.72;
		layer.paint = paint;
		return layer;
	}

	if (layer.type === 'symbol') {
		if (layer.id.startsWith('highway-shield')) throw new Error(`Sprite layer kept: ${layer.id}`);
		for (const key of Object.keys(layout)) {
			if (key.startsWith('icon-')) delete layout[key];
		}
		layer.layout = layout;
		let color;
		let haloWidth = 1.6;
		if (layer.id.startsWith('water')) color = p.waterLabel;
		else if (layer.id.startsWith('highway-name')) {
			color = p.roadLabel;
			haloWidth = 1.3;
		} else if (layer.id === 'label_state' || layer.id === 'label_other') color = p.otherLabel;
		else if (layer.id.startsWith('label_')) color = p.placeLabel;
		else throw new Error(`Unhandled symbol layer: ${layer.id}`);
		layer.paint = {
			'text-color': color,
			'text-halo-color': p.halo,
			'text-halo-width': haloWidth
		};
		return layer;
	}

	throw new Error(`Unhandled layer: ${layer.id} (${layer.type})`);
}

function build(style, p, name) {
	const layers = style.layers.filter((l) => !DROPPED.has(l.id)).map((l) => styleLayer(l, p));
	return {
		version: 8,
		name,
		glyphs: GLYPHS_URL,
		sources: {
			openmaptiles: { type: 'vector', url: TILE_SOURCE_URL }
		},
		layers
	};
}

const res = await fetch(SOURCE_STYLE_URL);
if (!res.ok) throw new Error(`Could not fetch ${SOURCE_STYLE_URL}: ${res.status}`);
const base = await res.json();

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const [theme, palette] of Object.entries(PALETTES)) {
	const style = build(base, palette, `Sticker & Ink (${theme})`);
	const file = path.join(OUT_DIR, `style-${theme}.json`);
	fs.writeFileSync(file, JSON.stringify(style, null, '\t') + '\n', 'utf8');
	console.log(`${path.relative(process.cwd(), file)}: ${style.layers.length} layers, ${(fs.statSync(file).size / 1024).toFixed(1)} KB`);
}
