import {
	MapData,
	MaterialLambertData,
	MaterialPhongData,
	MaterialSpecularGlossinessData,
	MaterialStandardData,
} from "@shapediver/viewer.shared.node-tree";
import {Logger} from "@shapediver/viewer.shared.services";
import {
	type IMaterialAbstractDataPropertiesDefinition,
	MATERIAL_ALPHA,
	MATERIAL_SIDE,
	TEXTURE_WRAPPING,
} from "@shapediver/viewer.shared.types";
import {vec2} from "gl-matrix";

import {mergeMaterialData} from "../src/implementation/utils/mergeMaterialData";
import {type IMaterialMergeEffect} from "../src/interfaces/utils/IInteractionEffectUtils";

const image = (): ArrayBuffer => new ArrayBuffer(4);

const textured = (): MaterialStandardData =>
	new MaterialStandardData({
		color: "#00ff00",
		alphaMode: MATERIAL_ALPHA.BLEND,
		roughness: 0.3,
		map: new MapData(image(), {
			flipY: false,
			offset: vec2.fromValues(0.1, 0.2),
			repeat: vec2.fromValues(2, 3),
			rotation: 1.5,
			center: vec2.fromValues(0.5, 0.5),
			wrapS: TEXTURE_WRAPPING.CLAMP_TO_EDGE,
			wrapT: TEXTURE_WRAPPING.MIRRORED_REPEAT,
		}),
	});

const effect = (
	definition: IMaterialAbstractDataPropertiesDefinition,
	maps: IMaterialMergeEffect["maps"] = {},
): IMaterialMergeEffect => ({
	type: "materialMerge",
	definition: {merge: true, ...definition},
	maps,
});

describe("mergeMaterialData", () => {
	it("color only keeps map, alphaMode and roughness", () => {
		const original = textured();
		const result = mergeMaterialData(
			original,
			effect({type: "standard" as never, color: "#ff0000"}),
		) as MaterialStandardData;

		expect(result).not.toBe(original);
		expect(result.id).not.toBe(original.id);
		expect(result.color).toBe("#ff0000");
		expect(result.map).toBe(original.map);
		expect(result.alphaMode).toBe(MATERIAL_ALPHA.BLEND);
		expect(result.roughness).toBe(0.3);
		expect(original.color).toBe("#00ff00");
	});

	it("alphaMode only changes the alpha mode of a textured BLEND material", () => {
		const original = textured();
		const result = mergeMaterialData(
			original,
			effect({alphaMode: MATERIAL_ALPHA.OPAQUE}),
		);

		expect(result.alphaMode).toBe(MATERIAL_ALPHA.OPAQUE);
		expect(result.map).toBe(original.map);
		expect(result.map!.flipY).toBe(false);
		expect(result.color).toBe("#00ff00");
	});

	it("a map with only an image inherits the texture settings", () => {
		const original = textured();
		const newMap = new MapData(image());
		const result = mergeMaterialData(
			original,
			effect({map: {image: newMap.image}}, {map: newMap}),
		);

		const map = result.map!;
		expect(map).not.toBe(original.map);
		expect(map.image).toBe(newMap.image);
		expect(map.flipY).toBe(false);
		expect(map.offset).toEqual(original.map!.offset);
		expect(map.repeat).toEqual(original.map!.repeat);
		expect(map.rotation).toBe(1.5);
		expect(map.center).toEqual(original.map!.center);
		expect(map.wrapS).toBe(TEXTURE_WRAPPING.CLAMP_TO_EDGE);
		expect(map.wrapT).toBe(TEXTURE_WRAPPING.MIRRORED_REPEAT);
		// the loaded map of the effect is not changed
		expect(newMap.flipY).toBe(true);
	});

	it("an own rotation of the map wins, the rest is inherited", () => {
		const original = textured();
		const newMap = new MapData(image(), {rotation: 0.5});
		const result = mergeMaterialData(
			original,
			effect({map: {rotation: 0.5}}, {map: newMap}),
		);

		expect(result.map!.rotation).toBe(0.5);
		expect(result.map!.flipY).toBe(false);
		expect(result.map!.repeat).toEqual(original.map!.repeat);
	});

	it("a map given as a string inherits all texture settings", () => {
		const original = textured();
		const newMap = new MapData(image());
		const result = mergeMaterialData(
			original,
			effect({map: "https://example.com/a.png"}, {map: newMap}),
		);

		expect(result.map).not.toBe(original.map);
		expect(result.map!.image).toBe(newMap.image);
		expect(result.map!.flipY).toBe(false);
		expect(result.map!.offset).toEqual(original.map!.offset);
		expect(result.map!.repeat).toEqual(original.map!.repeat);
		expect(result.map!.rotation).toBe(1.5);
	});

	it("keeps color and map of a Lambert original", () => {
		const map = new MapData(image(), {flipY: false});
		const normalMap = new MapData(image());
		const original = new MaterialLambertData({
			color: "#00ff00",
			map,
			opacity: 0.4,
			side: MATERIAL_SIDE.FRONT,
			transparent: true,
			normalMap,
			depthWrite: false,
			emissiveness: "#112233",
		});
		const result = mergeMaterialData(
			original,
			effect({alphaMode: MATERIAL_ALPHA.OPAQUE}),
		);

		expect(result.side).toBe(MATERIAL_SIDE.FRONT);
		expect(result.transparent).toBe(true);
		expect(result.normalMap).toBe(normalMap);
		expect(result.depthWrite).toBe(false);
		expect(result.emissiveness).toBe("#112233");
		expect(result).toBeInstanceOf(MaterialLambertData);
		expect(result.color).toBe("#00ff00");
		expect(result.map).toBe(map);
		expect(result.opacity).toBe(0.4);
		expect(result.alphaMode).toBe(MATERIAL_ALPHA.OPAQUE);
	});

	it("keeps color and map of a Phong original", () => {
		const map = new MapData(image(), {flipY: false});
		const normalMap = new MapData(image());
		const original = new MaterialPhongData({
			color: "#00ff00",
			map,
			opacity: 0.4,
			side: MATERIAL_SIDE.FRONT,
			transparent: true,
			normalMap,
			depthWrite: false,
			emissiveness: "#112233",
		});
		const result = mergeMaterialData(
			original,
			effect({alphaMode: MATERIAL_ALPHA.OPAQUE}),
		);

		expect(result.side).toBe(MATERIAL_SIDE.FRONT);
		expect(result.transparent).toBe(true);
		expect(result.normalMap).toBe(normalMap);
		expect(result.depthWrite).toBe(false);
		expect(result.emissiveness).toBe("#112233");
		expect(result).toBeInstanceOf(MaterialPhongData);
		expect(result.color).toBe("#00ff00");
		expect(result.map).toBe(map);
		expect(result.opacity).toBe(0.4);
		expect(result.alphaMode).toBe(MATERIAL_ALPHA.OPAQUE);
	});

	it("applies the texture settings given in the map definition", () => {
		const original = textured();
		original.map!.flipY = true;
		const result = mergeMaterialData(
			original,
			effect(
				{map: {flipY: false, rotation: 0.25}},
				{map: new MapData(image())},
			),
		);

		expect(result.map!.flipY).toBe(false);
		expect(result.map!.rotation).toBe(0.25);
		// not given: inherited
		expect(result.map!.repeat).toEqual(original.map!.repeat);
	});

	it("keeps the settings the engine applied for a string image, but applies flipY", () => {
		const original = textured();
		original.map!.flipY = true;
		// what the engine loads for the definition below
		const loaded = new MapData(image(), {
			offset: vec2.fromValues(0.3, 0.4),
			rotation: 0.25,
		});
		const result = mergeMaterialData(
			original,
			effect(
				{
					map: {
						image: "https://example.com/a.png",
						flipY: false,
						offset: [0.3, 0.4],
						rotation: 0.25,
					},
				},
				{map: loaded},
			),
		);

		expect(result.map!.flipY).toBe(false);
		expect(result.map!.rotation).toBe(0.25);
		expect(result.map!.offset).toBeInstanceOf(Float32Array);
		expect(Array.from(result.map!.offset)).toEqual([
			expect.closeTo(0.3),
			expect.closeTo(0.4),
		]);
		// not given: inherited
		expect(result.map!.repeat).toEqual(original.map!.repeat);
	});

	it("a map that did not load keeps the original's map", () => {
		const original = textured();
		const result = mergeMaterialData(
			original,
			effect({map: "https://example.com/missing.png", color: "#ff0000"}),
		);

		expect(result.map).toBe(original.map);
		expect(result.color).toBe("#ff0000");
	});

	it("an original without that map keeps the defaults", () => {
		const original = new MaterialStandardData({color: "#00ff00"});
		const result = mergeMaterialData(
			original,
			effect({normalMap: {}}, {normalMap: new MapData(image())}),
		);

		expect(result.normalMap!.flipY).toBe(true);
		expect(result.normalMap!.rotation).toBe(0);
	});

	it("keeps the type of a specular-glossiness original and ignores unknown properties once", () => {
		const warn = jest
			.spyOn(Logger.instance, "warn")
			.mockImplementation(() => {});
		try {
			const original = new MaterialSpecularGlossinessData({
				color: "#00ff00",
			});
			const e = effect({color: "#ff0000", metalness: 0.9} as never);

			const result = mergeMaterialData(original, e);
			// a different original with the same effect: not cached
			const other = new MaterialSpecularGlossinessData({});
			mergeMaterialData(other, e);

			expect(result).toBeInstanceOf(MaterialSpecularGlossinessData);
			expect(result.color).toBe("#ff0000");
			expect(
				(result as unknown as {metalness?: number}).metalness,
			).toBeUndefined();
			expect(warn).toHaveBeenCalledTimes(1);
		} finally {
			warn.mockRestore();
		}
	});

	it("without an original, a standard material with the given properties", () => {
		const result = mergeMaterialData(
			null,
			effect({color: "#123456", opacity: 0.5}),
		);

		expect(result).toBeInstanceOf(MaterialStandardData);
		expect(result.color).toBe("#123456");
		expect(result.opacity).toBe(0.5);
	});

	it("ignores a type that differs from the original", () => {
		const warn = jest
			.spyOn(Logger.instance, "warn")
			.mockImplementation(() => {});
		try {
			const original = new MaterialStandardData({});
			const result = mergeMaterialData(
				original,
				effect({type: "unlit" as never, color: "#fe0001"}),
			);

			expect(result).toBeInstanceOf(MaterialStandardData);
			expect(result.color).toBe("#fe0001");
			expect(warn).not.toHaveBeenCalled();
		} finally {
			warn.mockRestore();
		}
	});

	it("a __proto__ key of a parsed definition is ignored", () => {
		const definition = JSON.parse(
			'{"type":"standard","merge":true,"__proto__":{"x":1},"color":"#ff0001"}',
		) as IMaterialAbstractDataPropertiesDefinition;
		const result = mergeMaterialData(new MaterialStandardData({}), {
			type: "materialMerge",
			definition,
			maps: {},
		});

		expect(result).toBeInstanceOf(MaterialStandardData);
		expect(result.color).toBe("#ff0001");
		expect((result as unknown as {x?: number}).x).toBeUndefined();
	});

	it("does not assign setters of the tree node data, with one warning", () => {
		const warn = jest
			.spyOn(Logger.instance, "warn")
			.mockImplementation(() => {});
		try {
			const result = mergeMaterialData(
				new MaterialStandardData({}),
				effect({
					updateCallback: "x",
					convertedObject: 1,
					color: "#ff0002",
				} as never),
			);

			expect(result.color).toBe("#ff0002");
			expect(result.convertedObject).not.toBe(1);
			expect(warn).toHaveBeenCalledTimes(1);
		} finally {
			warn.mockRestore();
		}
	});

	it("skips null values", () => {
		const original = new MaterialStandardData({
			color: "#00ff00",
			opacity: 0.4,
		});
		const result = mergeMaterialData(
			original,
			effect({color: null, opacity: null, roughness: 0.3} as never),
		) as MaterialStandardData;

		expect(result.color).toBe("#00ff00");
		expect(result.opacity).toBe(0.4);
		expect(result.roughness).toBe(0.3);
	});

	it("interprets wrapS and wrapT of a map definition like the MaterialEngine", () => {
		const result = mergeMaterialData(
			textured(),
			effect(
				{map: {wrapS: 1, wrapT: 2} as never},
				{map: new MapData(image())},
			),
		);
		expect(result.map!.wrapS).toBe(TEXTURE_WRAPPING.CLAMP_TO_EDGE);
		expect(result.map!.wrapT).toBe(TEXTURE_WRAPPING.MIRRORED_REPEAT);

		const other = mergeMaterialData(
			textured(),
			effect(
				{map: {wrapS: 0, wrapT: 7} as never},
				{map: new MapData(image())},
			),
		);
		expect(other.map!.wrapS).toBe(TEXTURE_WRAPPING.REPEAT);
		expect(other.map!.wrapT).toBe(TEXTURE_WRAPPING.REPEAT);
	});

	it("ignores keys without a setter with one warning and does not throw", () => {
		const warn = jest
			.spyOn(Logger.instance, "warn")
			.mockImplementation(() => {});
		try {
			const original = new MaterialStandardData({});
			const copy = original.copy;
			const e = effect({
				id: "x",
				copy: 1,
				color: "#ff0000",
			} as never);

			let result: ReturnType<typeof mergeMaterialData> | undefined;
			expect(
				() => (result = mergeMaterialData(original, e)),
			).not.toThrow();

			expect(result!.color).toBe("#ff0000");
			expect(result!.id).not.toBe("x");
			expect(result!.copy).toBe(copy);
			expect(warn).toHaveBeenCalledTimes(1);
		} finally {
			warn.mockRestore();
		}
	});

	it("returns the same object for the same effect and original", () => {
		const original = textured();
		const e = effect({color: "#ff0000"});

		const first = mergeMaterialData(original, e);
		expect(mergeMaterialData(original, e)).toBe(first);

		// another original or a new version of it gives a new result
		expect(mergeMaterialData(textured(), e)).not.toBe(first);
		original.updateVersion();
		expect(mergeMaterialData(original, e)).not.toBe(first);

		// a null original is cached as well
		expect(mergeMaterialData(null, e)).toBe(mergeMaterialData(null, e));
	});
});
