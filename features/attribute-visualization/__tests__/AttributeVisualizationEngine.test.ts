import {
	MaterialGemData,
	MaterialStandardData,
	MaterialUnlitData,
} from "@shapediver/viewer.shared.node-tree";
import {
	ATTRIBUTE_VISUALIZATION,
	type IMaterialAbstractData,
	type ISDTFItemData,
	type ISDTFOverview,
	SDTF_TYPEHINT,
} from "@shapediver/viewer.shared.types";

import {AttributeVisualizationEngine} from "../src/implementation/AttributeVisualizationEngine";
import type {
	INumberAttribute,
	IStringAttribute,
} from "../src/interfaces/IAttribute";

/** The session listeners of the engine, e.g. for a customization. */
const mockListeners: (() => void)[] = [];

// the viewer bundle (three.js) is not needed: the engine reads an empty tree
jest.mock("@shapediver/viewer", () => ({
	addListener: (_type: string, cb: () => void) => {
		mockListeners.push(cb);
		return "token";
	},
	sceneTree: {root: {data: [], children: [], traverse: () => {}}},
}));

const ZONE: IStringAttribute = {
	key: "zone",
	type: SDTF_TYPEHINT.STRING,
	values: ["a", "b", "c"],
	countForValue: [1, 1, 1],
	visualization: ATTRIBUTE_VISUALIZATION.GREEN_WHITE_RED,
};
const LOAD: INumberAttribute = {
	key: "load",
	type: SDTF_TYPEHINT.DOUBLE,
	min: 0,
	max: 10,
	visualization: ATTRIBUTE_VISUALIZATION.GREEN_WHITE_RED,
};

type Visualize = (
	overview: ISDTFOverview,
	itemData?: ISDTFItemData,
) => {material: IMaterialAbstractData};

const OVERVIEW: ISDTFOverview = {
	zone: [
		{
			typeHint: SDTF_TYPEHINT.STRING,
			count: 3,
			values: ["a", "b", "c"],
		},
	],
	load: [{typeHint: SDTF_TYPEHINT.DOUBLE, count: 3, min: 0, max: 10}],
} as unknown as ISDTFOverview;

/** A customization: the engine reads the (empty) scene tree again. */
const customize = () => {
	for (const cb of mockListeners) cb();
};

const createEngine = (overview: ISDTFOverview = OVERVIEW) => {
	mockListeners.length = 0;
	const refresh = jest.fn();
	const viewport: {visualizeAttributes?: Visualize} & Record<string, any> = {
		createSDTFOverview: () => overview,
		updateNode: () => {},
		updateAttributeVisualization: refresh,
	};
	const engine = new AttributeVisualizationEngine(viewport as any);
	const visualize = (attributes?: ISDTFItemData["attributes"]) =>
		viewport.visualizeAttributes!(
			OVERVIEW,
			attributes ? ({attributes} as ISDTFItemData) : undefined,
		).material;
	return {engine, visualize, refresh, viewport};
};

/** Lets the engine apply the settings it scheduled. */
const settle = () => Promise.resolve();

describe("AttributeVisualizationEngine materials (SS-10774)", () => {
	test("items that look the same share one material", async () => {
		const {engine, visualize} = createEngine();
		engine.updateAttributes([ZONE]);
		await settle();

		const a1 = visualize({zone: {typeHint: "string", value: "a"}});
		const a2 = visualize({zone: {typeHint: "string", value: "a"}});
		const c = visualize({zone: {typeHint: "string", value: "c"}});

		expect(a2).toBe(a1);
		expect(c).not.toBe(a1);
		expect(c.color).not.toEqual(a1.color);
	});

	test("a number attribute gives one material per value", async () => {
		const {engine, visualize} = createEngine();
		engine.updateAttributes([LOAD]);
		await settle();

		const low = visualize({load: {typeHint: "double", value: 1}});
		expect(visualize({load: {typeHint: "double", value: 1}})).toBe(low);
		expect(visualize({load: {typeHint: "double", value: 9}})).not.toBe(low);
	});

	test("items without the attribute share the default material copy", async () => {
		const {engine, visualize} = createEngine();
		engine.updateAttributes([ZONE]);
		await settle();

		const first = visualize({other: {typeHint: "string", value: "x"}});
		expect(visualize({other: {typeHint: "string", value: "y"}})).toBe(
			first,
		);
		// a copy, not the default material itself
		expect(first).not.toBe(engine.defaultMaterial);
	});

	test("changed settings make new materials", async () => {
		const {engine, visualize} = createEngine();
		await settle();
		const before = visualize();
		expect(visualize()).toBe(before);

		engine.updateDefaultLayer({
			color: "#ff0000",
			opacity: 1,
			enabled: true,
		});
		await settle();
		const after = visualize();
		expect(after).not.toBe(before);
		expect(after.color).not.toEqual(before.color);

		// the same default material changed in place and set again
		const material = new MaterialUnlitData({color: "#00ff00", opacity: 1});
		engine.updateDefaultMaterial(material);
		engine.updateAttributes([ZONE]);
		await settle();
		const green = visualize({other: {typeHint: "string", value: "x"}});
		material.color = "#0000ff";
		engine.updateDefaultMaterial(material);
		await settle();
		const blue = visualize({other: {typeHint: "string", value: "x"}});
		expect(blue).not.toBe(green);
		expect(blue.color).not.toEqual(green.color);
	});

	test("layers with the same color but another opacity do not share", async () => {
		const {engine, visualize} = createEngine();
		engine.updateLayers({
			x: {color: "#ff0000", opacity: 1, enabled: true},
			y: {color: "#ff0000", opacity: 0.5, enabled: true},
			z: {color: "#ff0000", opacity: 1, enabled: false},
		});
		await settle();

		const layer = (value: string) =>
			visualize({layer: {typeHint: "string", value}});
		const x = layer("x");
		expect(layer("x")).toBe(x);
		expect(layer("y")).not.toBe(x);
		expect(layer("y").opacity).toBe(0.5);
		// a disabled layer is a hidden copy of the default material
		const hidden = layer("z");
		expect(hidden).not.toBe(x);
		expect(hidden.opacity).toBe(0);
		expect(visualize()).not.toBe(hidden);
	});

	test("copies of a gem default material are not shared", async () => {
		// the viewer writes the bounds of each geometry into a gem material
		const {engine, visualize} = createEngine();
		engine.updateDefaultMaterial(new MaterialGemData({color: "#ffffff"}));
		engine.updateAttributes([ZONE]);
		await settle();

		const first = visualize({other: {typeHint: "string", value: "x"}});
		expect(first).toBeInstanceOf(MaterialGemData);
		expect(visualize({other: {typeHint: "string", value: "x"}})).not.toBe(
			first,
		);
	});

	test("a customization keeps the materials unless the overview changed", async () => {
		// explicit `values`: the overview does not matter, the materials are
		// kept by design (the scene tree of the mock is empty, so its
		// overview is empty too)
		const same = createEngine({});
		same.engine.updateAttributes([ZONE]);
		await settle();
		const a = same.visualize({zone: {typeHint: "string", value: "a"}});
		customize();
		expect(same.visualize({zone: {typeHint: "string", value: "a"}})).toBe(
			a,
		);

		// the values of a shown attribute changed: the colours are made anew
		const changed = createEngine();
		// the values come from the overview
		changed.engine.updateAttributes([
			{...ZONE, values: undefined} as unknown as IStringAttribute,
		]);
		await settle();
		const b = changed.visualize({zone: {typeHint: "string", value: "a"}});
		customize();
		const after = changed.visualize({
			zone: {typeHint: "string", value: "a"},
		});
		expect(after).not.toBe(b);
		expect(after.color).not.toEqual(b.color);
	});

	test("standard materials are shared as well", async () => {
		const {engine, visualize} = createEngine();
		engine.updateVisualizedMaterialType("standard");
		engine.updateAttributes([ZONE]);
		await settle();

		const a1 = visualize({zone: {typeHint: "string", value: "a"}});
		expect(a1).toBeInstanceOf(MaterialStandardData);
		expect(visualize({zone: {typeHint: "string", value: "a"}})).toBe(a1);
	});
});

describe("AttributeVisualizationEngine ghosts (SS-10880)", () => {
	const other = {other: {typeHint: "string", value: "x"}};

	test("a ghost below opacity 1 does not write depth", async () => {
		const {engine, visualize} = createEngine();
		engine.updateDefaultMaterial(
			new MaterialUnlitData({color: "#ff0000", opacity: 0.1}),
		);
		engine.updateAttributes([ZONE]);
		await settle();

		const ghost = visualize(other);
		expect(ghost.depthWrite).toBe(false);
		expect(ghost.opacity).toBe(0.1);
	});

	test("the fallback without item data does not write depth", async () => {
		const {engine, visualize} = createEngine();
		engine.updateDefaultMaterial(
			new MaterialUnlitData({color: "#ff0000", opacity: 0.1}),
		);
		engine.updateAttributes([ZONE]);
		await settle();

		const ghost = visualize();
		expect(ghost.depthWrite).toBe(false);
		expect(ghost.opacity).toBe(0.1);
	});

	test("a disabled layer ghost (opacity 0) is left as it was", async () => {
		const {engine, visualize} = createEngine();
		engine.updateDefaultMaterial(
			new MaterialUnlitData({color: "#ff0000", opacity: 0.1}),
		);
		engine.updateLayers({
			z: {color: "#ff0000", opacity: 1, enabled: false},
		});
		engine.updateAttributes([ZONE]);
		await settle();

		const hidden = visualize({layer: {typeHint: "string", value: "z"}});
		expect(hidden.opacity).toBe(0);
		expect(hidden.depthWrite).toBeUndefined();
	});

	test("a depthWrite of the default material is kept", async () => {
		const {engine, visualize} = createEngine();
		engine.updateDefaultMaterial(
			new MaterialUnlitData({
				color: "#ff0000",
				opacity: 0.1,
				depthWrite: true,
			}),
		);
		engine.updateAttributes([ZONE]);
		await settle();

		expect(visualize(other).depthWrite).toBe(true);
		expect(visualize().depthWrite).toBe(true);
	});

	test("an opaque default material (transparent false) keeps depthWrite unset", async () => {
		const {engine, visualize} = createEngine();
		engine.updateDefaultMaterial(
			new MaterialUnlitData({
				color: "#ff0000",
				opacity: 0.1,
				transparent: false,
			}),
		);
		engine.updateAttributes([ZONE]);
		await settle();

		const ghost = visualize(other);
		expect(ghost.transparent).toBe(false);
		expect(ghost.depthWrite).toBeUndefined();
	});

	test("shown values keep depthWrite unset", async () => {
		const {engine, visualize} = createEngine();
		engine.updateDefaultMaterial(
			new MaterialUnlitData({color: "#ff0000", opacity: 0.1}),
		);
		engine.updateLayers({
			x: {color: "#00ff00", opacity: 0.5, enabled: true},
		});
		engine.updateAttributes([ZONE, LOAD]);
		await settle();

		// see-through values (layer opacity 0.5) are not ghosts
		const layer = {layer: {typeHint: "string", value: "x"}};
		const zone = visualize({
			...layer,
			zone: {typeHint: "string", value: "a"},
		});
		const load = visualize({
			...layer,
			load: {typeHint: "double", value: 3},
		});
		for (const material of [zone, load]) {
			expect(material.opacity).toBeLessThan(1);
			expect(material.depthWrite).toBeUndefined();
		}

		// an opacity visualization: the factor is the opacity
		engine.updateAttributes([
			<INumberAttribute>{
				...LOAD,
				visualization: ATTRIBUTE_VISUALIZATION.OPACITY,
			},
		]);
		await settle();
		const faded = visualize({load: {typeHint: "double", value: 3}});
		expect(faded.opacity).toBeLessThan(1);
		expect(faded.depthWrite).toBeUndefined();
	});

	test("a default opacity of 1 leaves ghosts with depthWrite unset", async () => {
		const {engine, visualize} = createEngine();
		engine.updateAttributes([ZONE]);
		await settle();

		expect(visualize(other).depthWrite).toBeUndefined();
		expect(visualize().depthWrite).toBeUndefined();
	});

	test.each([["ghost first"], ["shown first"]])(
		"a ghost and a shown value with the same look do not share (%s)",
		async (order) => {
			const {engine, visualize} = createEngine();
			engine.updateDefaultMaterial(
				new MaterialUnlitData({color: "#ff0000", opacity: 0.1}),
			);
			engine.updateLayers({
				x: {color: "#00ff00", opacity: 0.1, enabled: true},
			});
			engine.updateAttributes([
				{
					key: "tag",
					type: SDTF_TYPEHINT.BOOLEAN,
					color: "#ff0000",
				} as any,
			]);
			await settle();

			// shown: the default attribute colour at the layer opacity 0.1
			const showValue = () =>
				visualize({
					layer: {typeHint: "string", value: "x"},
					tag: {typeHint: SDTF_TYPEHINT.BOOLEAN, value: true},
				});
			// the ghost: the fallback without item data (unlit, default
			// colour, default layer opacity 1 * default material opacity 0.1)
			const early = order === "shown first" ? showValue() : undefined;
			const ghost = visualize();
			const shown = early ?? showValue();
			expect(shown.color).toEqual(ghost.color);
			expect(shown.opacity).toBe(ghost.opacity);
			expect(shown.depthWrite).toBeUndefined();
			expect(ghost.depthWrite).toBe(false);
			expect(shown).not.toBe(ghost);
		},
	);
});

describe("AttributeVisualizationEngine unchanged updates (SS-10792)", () => {
	const zoneA = {zone: {typeHint: "string", value: "a"}};

	test("an unchanged updateAttributes schedules no pass", async () => {
		const {engine, refresh} = createEngine();
		engine.updateAttributes([ZONE]);
		await settle();
		expect(refresh).toHaveBeenCalledTimes(1);

		// a new array with the same content
		engine.updateAttributes([{...ZONE}]);
		await settle();
		expect(refresh).toHaveBeenCalledTimes(1);

		// the first call after the constructor, with the same (empty) content
		const fresh = createEngine();
		await settle();
		fresh.engine.updateAttributes([]);
		await settle();
		expect(fresh.refresh).toHaveBeenCalledTimes(1);
	});

	test("a changed updateAttributes runs a pass", async () => {
		const {engine, refresh} = createEngine();
		engine.updateAttributes([ZONE]);
		await settle();
		engine.updateAttributes([LOAD]);
		await settle();
		expect(refresh).toHaveBeenCalledTimes(2);
	});

	test("the same array changed in place runs a pass", async () => {
		const {engine, refresh} = createEngine();
		const attributes: IStringAttribute[] = [{...ZONE}];
		engine.updateAttributes(attributes);
		await settle();
		attributes[0].visualization = ATTRIBUTE_VISUALIZATION.VIRIDIS;
		engine.updateAttributes(attributes);
		await settle();
		expect(refresh).toHaveBeenCalledTimes(2);
		// and now it is applied
		engine.updateAttributes(attributes);
		await settle();
		expect(refresh).toHaveBeenCalledTimes(2);
	});

	test("updateAttributes after another setter runs a pass", async () => {
		const {engine, refresh} = createEngine();
		engine.updateAttributes([ZONE]);
		await settle();
		engine.updateDefaultLayer({
			color: "#ff0000",
			opacity: 1,
			enabled: true,
		});
		engine.updateAttributes([ZONE]);
		await settle();
		expect(refresh).toHaveBeenCalledTimes(2);

		engine.updateDefaultMaterial(
			new MaterialUnlitData({color: "#00ff00", opacity: 1}),
		);
		await settle();
		expect(refresh).toHaveBeenCalledTimes(3);
		engine.updateAttributes([ZONE]);
		await settle();
		expect(refresh).toHaveBeenCalledTimes(3);
	});

	test("items with the same layer and value get the same material", async () => {
		const {engine, visualize} = createEngine();
		engine.updateAttributes([LOAD]);
		await settle();
		const one = visualize({load: {typeHint: "double", value: 1}});
		expect(visualize({load: {typeHint: "double", value: 1}})).toBe(one);
		// another layer is another look
		engine.updateLayers({
			x: {color: "#ff0000", opacity: 0.5, enabled: true},
		});
		await settle();
		const inLayer = visualize({
			layer: {typeHint: "string", value: "x"},
			load: {typeHint: "double", value: 1},
		});
		expect(inLayer.opacity).toBe(0.5);
		expect(inLayer).not.toBe(one);
		expect(
			visualize({
				layer: {typeHint: "string", value: "x"},
				load: {typeHint: "double", value: 1},
			}),
		).toBe(inLayer);
	});

	test("the gradient colours did not change", async () => {
		const {engine, visualize} = createEngine();
		engine.updateAttributes([LOAD]);
		await settle();
		const load = (value: number) =>
			visualize({load: {typeHint: "double", value}}).color;
		expect(load(0)).toBe("rgb(0, 255, 0)");
		expect(load(1)).toBe("#33ff33ff");
		expect(load(2.5)).toBe("#80ff80ff");
		expect(load(3.7)).toBe("#bdffbdff");
		expect(load(5)).toBe("#ffffffff");
		expect(load(8)).toBe("#ff6666ff");
		expect(load(9.5)).toBe("#ff1a1aff");
		expect(load(10)).toBe("#ff0000ff");

		engine.updateAttributes([
			<INumberAttribute>{
				...LOAD,
				visualization: ATTRIBUTE_VISUALIZATION.VIRIDIS,
			},
		]);
		await settle();
		expect(load(0)).toBe("rgb(68, 1, 84)");
		expect(load(1)).toBe("#412c7bff");
		expect(load(2.5)).toBe("#2d658cff");
		expect(load(3.7)).toBe("#21898aff");
		expect(load(5)).toBe("#25ab79ff");
		expect(load(8)).toBe("#dbe723ff");
		expect(load(9.5)).toBe("#fdf36bff");
		expect(load(10)).toBe("#fdffb3ff");
	});

	test("a material whose look stays the same is kept by a pass", async () => {
		const {engine, visualize} = createEngine();
		engine.updateAttributes([ZONE]);
		await settle();
		const a = visualize({zone: {typeHint: "string", value: "a"}});

		// another attribute that is not on the item: the same colour
		engine.updateAttributes([ZONE, LOAD]);
		await settle();
		expect(visualize(zoneA)).toBe(a);

		// another gradient: another look
		engine.updateAttributes([
			<IStringAttribute>{
				...ZONE,
				visualization: ATTRIBUTE_VISUALIZATION.VIRIDIS,
			},
		]);
		await settle();
		const viridis = visualize(zoneA);
		expect(viridis).not.toBe(a);
		expect(viridis.color).not.toEqual(a.color);
	});

	test("a pending pass makes the next call read the attributes again", async () => {
		// the overview of the values is read when the attributes are set
		const {engine, visualize} = createEngine();
		const zone = {
			...ZONE,
			values: undefined,
		} as unknown as IStringAttribute;
		engine.updateAttributes([zone]);
		await settle();

		// the same tick: another attribute, then the applied one again; the
		// second call must not return early (a pass is pending), or the
		// overview lookup would stay the one of the first
		engine.updateAttributes([LOAD]);
		engine.updateAttributes([zone]);
		await settle();

		// "a" is the first of the zone values: the gradient start. Without
		// the overview it would be the middle (white).
		expect(visualize(zoneA).color).toBe("rgb(0, 255, 0)");
	});

	test("a callback replaced on the viewport is set again by the next call", async () => {
		const {engine, viewport, refresh} = createEngine();
		engine.updateAttributes([ZONE]);
		await settle();
		expect(refresh).toHaveBeenCalledTimes(1);

		// something else took over the callback
		const replacement = () => ({
			material: new MaterialUnlitData({color: "#123456", opacity: 1}),
		});
		viewport.visualizeAttributes = replacement;
		engine.updateAttributes([ZONE]);
		await settle();
		// a pass ran and set the engine's own callback (a new one per pass)
		expect(refresh).toHaveBeenCalledTimes(2);
		expect(typeof viewport.visualizeAttributes).toBe("function");
		expect(viewport.visualizeAttributes).not.toBe(replacement);
	});

	test("a layer-only look is kept by a pass", async () => {
		const {engine, visualize} = createEngine();
		await settle();
		const before = visualize();
		// the default layer changes in a way that does not show
		engine.updateDefaultLayer({
			color: "#000000",
			opacity: 1,
			enabled: true,
		});
		await settle();
		expect(visualize()).toBe(before);

		engine.updateDefaultLayer({
			color: "#123456",
			opacity: 1,
			enabled: true,
		});
		await settle();
		expect(visualize()).not.toBe(before);
	});

	test("a throwing update listener does not stop the others", () => {
		const reportError = jest.fn();
		const globalWithReport = globalThis as {reportError?: unknown};
		globalWithReport.reportError = reportError;
		const {engine} = createEngine();
		const error = new Error("boom");
		const second = jest.fn();
		engine.addListener(() => {
			throw error;
		});
		engine.addListener(second);

		try {
			expect(() => customize()).not.toThrow();
		} finally {
			delete globalWithReport.reportError;
		}

		// customize() runs both session listeners of the engine
		expect(second).toHaveBeenCalled();
		expect(reportError).toHaveBeenCalledWith(error);
	});
});
