/* eslint-disable no-undef */
/**
 * Generates the high-contrast jewelry environment map (SS-10473).
 *
 *   node scripts/other/generate-jewelry-environment.mjs [--out jewelry_high_contrast.hdr]
 *                                                       [--width 1024] [--scene scene.json]
 *
 * The map is a synthetic photo studio, drawn by this script, so the file can
 * be redistributed:
 * - a light grey room that is darker towards the horizon,
 * - straight tube lights on the ceiling and the floor: long, very bright
 *   lines that polished metal mirrors as sharp light bands,
 * - dark panels on the walls that metal mirrors as dark bands,
 * - small, very bright spots that make the sparkle of gem stones,
 * - soft boxes on the walls for a broad fill.
 * The floor mirrors the ceiling, so that the underside of a ring and stones
 * seen from above get the same light. The numbers were tuned on the ring of
 * `examples/jewelry-ring` with the `jewelry` settings preset.
 *
 * The output is an equirectangular Radiance `.hdr` (RGBE, run-length
 * encoded). The first row is straight up, the centre column is azimuth 0.
 * Upload the file as `jewelry_high_contrast.hdr` to
 * `https://viewer.shapediver.com/v3/envmaps/custom/` after changing it.
 */
import {readFileSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";

const args = process.argv.slice(2);
const option = (name, fallback) => {
	const index = args.indexOf(`--${name}`);
	return index === -1 ? fallback : args[index + 1];
};
const out = resolve(option("out", "jewelry_high_contrast.hdr"));
const width = Number(option("width", "1024"));
const height = width / 2;

const grey = (value) => [value, value, value];

/**
 * The room without lights, as linear radiance by elevation (degrees, 90 is
 * straight up). Values between the stops are interpolated.
 */
const ROOM = [
	{elevation: -90, color: grey(0.3)},
	{elevation: -30, color: grey(0.34)},
	{elevation: 0, color: grey(0.2)},
	{elevation: 30, color: grey(0.34)},
	{elevation: 90, color: grey(0.3)},
];

// four corners of a square around the zenith, at the given elevation
const square = (elevation, rotation) =>
	[0, 1, 2, 3].map((i) => [rotation + i * 90, elevation]);
// two tubes along each side of the square, with a gap of `gap` (a share of
// the side) in the middle
const tubes = (elevation, rotation, gap, thickness, intensity) =>
	square(elevation, rotation).flatMap((corner, i, corners) => {
		const next = corners[(i + 1) % 4];
		return [
			[corner, next],
			[next, corner],
		].map(([from, toward]) => ({
			arc: {from, toward, fraction: (1 - gap) / 2},
			thickness,
			soft: thickness / 2,
			color: grey(intensity),
		}));
	});

/**
 * The lights, drawn over the room in order. Angles in degrees.
 * - `arc`: a straight tube between the directions `from` and `toward` (only
 *   `fraction` of the way), `thickness` its full angular width.
 * - `radius`: a round light around `azimuth` / `elevation`.
 * - `width` / `height`: a rectangle around `azimuth` / `elevation`.
 * `soft` is the width of the edge falloff, `color` linear radiance.
 * Lights with `mirror: false` are not mirrored to the floor.
 */
const LIGHTS = [
	// dark panels on the walls: dark bands on polished metal
	...[-115, -25, 65, 155].map((azimuth, i) => ({
		azimuth,
		elevation: 0,
		width: i % 2 ? 18 : 28,
		height: 64,
		soft: 3,
		color: grey(0.02),
		mirror: false,
	})),
	// soft boxes on the walls between the dark panels: a broad fill
	...[-70, 20, 110, -160].map((azimuth, i) => ({
		azimuth,
		elevation: 22,
		width: i % 2 ? 14 : 20,
		height: 26,
		soft: 6,
		color: grey(1.2),
	})),
	// an outer square of tube lights, low on the ceiling
	...tubes(42, 0, 0.08, 1.5, 13),
	// an inner square, turned by 45 degrees, close to the zenith
	...tubes(66, 45, 0.12, 1.5, 20),
	// a ring of small, very bright spots around the zenith: gem sparkle
	...[0, 1, 2, 3, 4, 5, 6, 7].map((i) => ({
		azimuth: i * 45 + 10,
		elevation: i % 2 ? 68 : 74,
		radius: 0.7,
		soft: 0.4,
		color: grey(200),
	})),
	// smaller spots on the walls, between the tubes and the soft boxes
	...[0, 1, 2, 3, 4, 5].map((i) => ({
		azimuth: i * 60 - 35,
		elevation: i % 2 ? 30 : 36,
		radius: 0.6,
		soft: 0.3,
		color: grey(90),
	})),
];

// `--scene <file.json>` draws another `{room, lights}` without editing this file
const scene = option("scene")
	? JSON.parse(readFileSync(resolve(option("scene")), "utf8"))
	: {};
const roomStops = scene.room ?? ROOM;
const lights = scene.lights ?? LIGHTS;

const RADIANS = Math.PI / 180;
const smoothstep = (edge0, edge1, x) => {
	const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
	return t * t * (3 - 2 * t);
};
// 1 inside, 0 outside, with a falloff of `soft` centred on the edge
const edge = (distance, size, soft) =>
	1 - smoothstep(size - soft / 2, size + soft / 2, distance);
const direction = (azimuth, elevation) => [
	Math.cos(elevation * RADIANS) * Math.sin(azimuth * RADIANS),
	Math.sin(elevation * RADIANS),
	Math.cos(elevation * RADIANS) * Math.cos(azimuth * RADIANS),
];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [
	a[1] * b[2] - a[2] * b[1],
	a[2] * b[0] - a[0] * b[2],
	a[0] * b[1] - a[1] * b[0],
];
const normalize = (a) => {
	const l = Math.hypot(...a);
	return a.map((c) => c / l);
};
const angle = (a, b) =>
	Math.acos(Math.min(1, Math.max(-1, dot(a, b)))) / RADIANS;

const room = (elevation) => {
	for (let i = 1; i < roomStops.length; i++) {
		if (elevation > roomStops[i].elevation) continue;
		const a = roomStops[i - 1];
		const b = roomStops[i];
		const t = smoothstep(a.elevation, b.elevation, elevation);
		return a.color.map((c, k) => c + (b.color[k] - c) * t);
	}
	return roomStops[roomStops.length - 1].color.slice();
};

// a tube is the part of the great circle from `from` toward `toward`: the
// picture of a straight line in the room
const prepare = (light) => {
	if (!light.arc) return light;
	const a = direction(...light.arc.from);
	const b = direction(...light.arc.toward);
	const normal = normalize(cross(a, b));
	const length = angle(a, b) * (light.arc.fraction ?? 1);
	return {...light, tube: {a, normal, length, binormal: cross(normal, a)}};
};

const lightWeight = (light, d, azimuth, elevation) => {
	if (light.tube) {
		const {a, normal, length, binormal} = light.tube;
		// distance to the great circle, and the position along it
		const off = Math.asin(Math.min(1, Math.abs(dot(d, normal)))) / RADIANS;
		if (off > (light.thickness + light.soft) / 2) return 0;
		const along = Math.atan2(dot(d, binormal), dot(d, a)) / RADIANS;
		const outside = along < 0 ? -along : Math.max(0, along - length);
		return (
			edge(off, light.thickness / 2, light.soft) *
			// full inside the tube, fading out within `soft` past its ends
			edge(outside, light.soft / 2, light.soft)
		);
	}
	if (light.radius !== undefined)
		return edge(
			angle(d, direction(light.azimuth, light.elevation)),
			light.radius,
			light.soft,
		);
	let dAzimuth = Math.abs(azimuth - light.azimuth) % 360;
	if (dAzimuth > 180) dAzimuth = 360 - dAzimuth;
	const dElevation = Math.abs(elevation - light.elevation);
	return (
		edge(dAzimuth, light.width / 2, light.soft) *
		edge(dElevation, light.height / 2, light.soft)
	);
};

const prepared = lights.map(prepare);
const pixels = new Float32Array(width * height * 3);
let energy = 0;
let solidAngle = 0;
for (let y = 0; y < height; y++) {
	const rowElevation = 90 - ((y + 0.5) / height) * 180;
	// the floor mirrors the ceiling
	const elevation = Math.abs(rowElevation);
	const base = room(rowElevation);
	for (let x = 0; x < width; x++) {
		const azimuth = ((x + 0.5) / width) * 360 - 180;
		const color = base.slice();
		for (const light of prepared) {
			const mirrored = light.mirror !== false;
			const e = mirrored ? elevation : rowElevation;
			const weight = lightWeight(
				light,
				direction(azimuth, e),
				azimuth,
				e,
			);
			if (weight === 0) continue;
			// a light covers the room behind it
			for (let k = 0; k < 3; k++)
				color[k] += (light.color[k] - color[k]) * weight;
		}
		pixels.set(color, (y * width + x) * 3);
		const w = Math.cos(rowElevation * RADIANS);
		energy +=
			(0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2]) * w;
		solidAngle += w;
	}
}

// Radiance RGBE: three mantissas and a shared exponent per pixel
const toRgbe = (r, g, b, target, offset) => {
	const max = Math.max(r, g, b);
	if (max < 1e-32) {
		target.fill(0, offset, offset + 4);
		return;
	}
	const exponent = Math.ceil(Math.log2(max));
	// max / 2^exponent is in (0.5, 1], so the largest mantissa is at most 255
	const scale = 255.9999 / Math.pow(2, exponent);
	target[offset] = Math.min(255, Math.floor(r * scale));
	target[offset + 1] = Math.min(255, Math.floor(g * scale));
	target[offset + 2] = Math.min(255, Math.floor(b * scale));
	target[offset + 3] = exponent + 128;
};

// run-length encoding of one channel of a scanline
const encodeChannel = (data, output) => {
	let i = 0;
	while (i < data.length) {
		let run = 1;
		while (i + run < data.length && run < 127 && data[i + run] === data[i])
			run++;
		if (run >= 3) {
			output.push(128 + run, data[i]);
			i += run;
			continue;
		}
		// literal bytes up to the next run of at least three
		const start = i;
		while (i < data.length && i - start < 128) {
			if (
				i + 2 < data.length &&
				data[i] === data[i + 1] &&
				data[i] === data[i + 2]
			)
				break;
			i++;
		}
		output.push(i - start);
		for (let k = start; k < i; k++) output.push(data[k]);
	}
};

const header = `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${height} +X ${width}\n`;
const body = [];
const scanline = new Uint8Array(width * 4);
const channel = new Uint8Array(width);
for (let y = 0; y < height; y++) {
	for (let x = 0; x < width; x++) {
		const p = (y * width + x) * 3;
		toRgbe(pixels[p], pixels[p + 1], pixels[p + 2], scanline, x * 4);
	}
	body.push(2, 2, width >> 8, width & 255);
	for (let k = 0; k < 4; k++) {
		for (let x = 0; x < width; x++) channel[x] = scanline[x * 4 + k];
		encodeChannel(channel, body);
	}
}

writeFileSync(
	out,
	Buffer.concat([Buffer.from(header, "ascii"), Buffer.from(body)]),
);
console.log(
	`saved ${out} (${width} x ${height}, mean radiance ${(energy / solidAngle).toFixed(3)})`,
);
