/* eslint-disable no-undef */
/**
 * Builds the high-contrast jewelry environment map (SS-10473).
 *
 *   node scripts/other/generate-jewelry-environment.mjs [--out jewelry_high_contrast.hdr]
 *                                                       [--source <file or url>]
 *
 * The source is the "christmas_photo_studio" map that the viewer already
 * hosts (`ENVIRONMENT_MAP.CHRISTMAS_PHOTO_STUDIO`, "Christmas Photo Studio 04"
 * by Poly Haven, CC0), so the result can be redistributed. The script turns it
 * into a jewelry studio:
 * - the floor is replaced by the mirrored ceiling, so that the underside of a
 *   ring and stones seen from above get the tube lights too,
 * - the ceiling is lifted towards the zenith (as if the camera stood lower in
 *   the room), so that the tube lights and the chandelier sit above the
 *   jewelry, where polished metal and the crown of a stone mirror them,
 * - most of the colour is removed and the white balance is a little cool, so
 *   that metal keeps its own colour and stones look white,
 * - the brightness is scaled.
 * The numbers were tuned on the ring of `examples/jewelry-ring` with the
 * `jewelry` settings preset.
 *
 * The output is an equirectangular Radiance `.hdr` (RGBE, run-length
 * encoded), 1024 x 512. The first row is straight up, the centre column is
 * azimuth 0. Upload the file as `jewelry_high_contrast.hdr` to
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
const source = option(
	"source",
	"https://viewer.shapediver.com/v3/envmaps/1k/christmas_photo_studio_1k.hdr",
);

// Degrees added to the source azimuth of every column. The map is tuned with
// the "threejs" orientation, which turns a custom .hdr by a quarter. A map
// hosted under /v3/envmaps/custom/ is a built-in map and is not turned, so the
// file carries that quarter turn itself.
const AZIMUTH = Number(option("azimuth", "-90"));
const WIDTH = 1024;
const HEIGHT = 512;
// the ceiling at elevation e (degrees) is taken from 90 * (e / 90)^LIFT of the source
const LIFT = 1.7;
// the share of the source's colour that is kept
const SATURATION = 0.25;
// brightness factor
const SCALE = 1.06;
// linear factors per channel: a slightly cool white balance
const WHITE_BALANCE = [0.92, 0.97, 1.03];

/** Reads a Radiance .hdr (flat or run-length encoded RGBE) as linear RGB. */
const readHdr = (bytes) => {
	let p = 0;
	const line = () => {
		let s = "";
		while (bytes[p] !== 10) s += String.fromCharCode(bytes[p++]);
		p++;
		return s;
	};
	while (line() !== "");
	const size = line().split(" ");
	const height = Number(size[1]);
	const width = Number(size[3]);
	const pixels = new Float32Array(width * height * 3);
	const scanline = new Uint8Array(width * 4);
	for (let y = 0; y < height; y++) {
		if (bytes[p] === 2 && bytes[p + 1] === 2) {
			p += 4;
			for (let c = 0; c < 4; c++) {
				let x = 0;
				while (x < width) {
					let count = bytes[p++];
					if (count > 128) {
						count -= 128;
						const value = bytes[p++];
						while (count--) scanline[x++ * 4 + c] = value;
					} else {
						while (count--) scanline[x++ * 4 + c] = bytes[p++];
					}
				}
			}
		} else {
			for (let i = 0; i < width * 4; i++) scanline[i] = bytes[p++];
		}
		for (let x = 0; x < width; x++) {
			const e = scanline[x * 4 + 3];
			const f = e ? Math.pow(2, e - 136) : 0;
			for (let c = 0; c < 3; c++)
				pixels[(y * width + x) * 3 + c] = scanline[x * 4 + c] * f;
		}
	}
	return {width, height, pixels};
};

const input = source.startsWith("http")
	? new Uint8Array(await (await fetch(source)).arrayBuffer())
	: readFileSync(resolve(source));
const map = readHdr(input);

// bilinear sample of the source, azimuth -180..180, elevation -90..90
const sample = (azimuth, elevation, channel) => {
	const fx =
		(((((azimuth + 180) / 360) * map.width - 0.5) % map.width) +
			map.width) %
		map.width;
	const fy = Math.min(
		map.height - 1,
		Math.max(0, ((90 - elevation) / 180) * map.height - 0.5),
	);
	const x0 = Math.floor(fx);
	const y0 = Math.floor(fy);
	const x1 = (x0 + 1) % map.width;
	const y1 = Math.min(map.height - 1, y0 + 1);
	const tx = fx - x0;
	const ty = fy - y0;
	const at = (x, y) => map.pixels[(y * map.width + x) * 3 + channel];
	return (
		(at(x0, y0) * (1 - tx) + at(x1, y0) * tx) * (1 - ty) +
		(at(x0, y1) * (1 - tx) + at(x1, y1) * tx) * ty
	);
};

const pixels = new Float32Array(WIDTH * HEIGHT * 3);
for (let y = 0; y < HEIGHT; y++) {
	// the floor mirrors the ceiling
	let elevation = Math.abs(90 - ((y + 0.5) / HEIGHT) * 180);
	elevation = 90 * Math.pow(elevation / 90, LIFT);
	for (let x = 0; x < WIDTH; x++) {
		const azimuth = ((x + 0.5) / WIDTH) * 360 - 180 + AZIMUTH;
		const color = [0, 1, 2].map(
			(c) => sample(azimuth, elevation, c) * SCALE,
		);
		const luma = 0.2126 * color[0] + 0.7152 * color[1] + 0.0722 * color[2];
		for (let c = 0; c < 3; c++)
			pixels[(y * WIDTH + x) * 3 + c] =
				(luma + (color[c] - luma) * SATURATION) * WHITE_BALANCE[c];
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

const header = `#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y ${HEIGHT} +X ${WIDTH}\n`;
const body = [];
const scanline = new Uint8Array(WIDTH * 4);
const channel = new Uint8Array(WIDTH);
let energy = 0;
let solidAngle = 0;
for (let y = 0; y < HEIGHT; y++) {
	const weight = Math.cos(
		(90 - ((y + 0.5) / HEIGHT) * 180) * (Math.PI / 180),
	);
	for (let x = 0; x < WIDTH; x++) {
		const p = (y * WIDTH + x) * 3;
		toRgbe(pixels[p], pixels[p + 1], pixels[p + 2], scanline, x * 4);
		energy +=
			(0.2126 * pixels[p] +
				0.7152 * pixels[p + 1] +
				0.0722 * pixels[p + 2]) *
			weight;
		solidAngle += weight;
	}
	body.push(2, 2, WIDTH >> 8, WIDTH & 255);
	for (let k = 0; k < 4; k++) {
		for (let x = 0; x < WIDTH; x++) channel[x] = scanline[x * 4 + k];
		encodeChannel(channel, body);
	}
}

writeFileSync(
	out,
	Buffer.concat([Buffer.from(header, "ascii"), Buffer.from(body)]),
);
console.log(
	`saved ${out} (${WIDTH} x ${HEIGHT}, mean radiance ${(energy / solidAngle).toFixed(3)})`,
);
