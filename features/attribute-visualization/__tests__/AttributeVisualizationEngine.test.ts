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
	const viewport: {visualizeAttributes?: Visualize} & Record<string, any> = {
		createSDTFOverview: () => overview,
		updateNode: () => {},
		updateNodes: () => {},
	};
	const engine = new AttributeVisualizationEngine(viewport as any);
	const visualize = (attributes?: ISDTFItemData["attributes"]) =>
		viewport.visualizeAttributes!(
			OVERVIEW,
			attributes ? ({attributes} as ISDTFItemData) : undefined,
		).material;
	return {engine, visualize};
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
		// the scene tree of the mock is empty, so its overview is empty too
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
		changed.engine.updateAttributes([ZONE]);
		await settle();
		const b = changed.visualize({zone: {typeHint: "string", value: "a"}});
		customize();
		expect(
			changed.visualize({zone: {typeHint: "string", value: "a"}}),
		).not.toBe(b);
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
