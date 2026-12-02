import {expect, test} from "@playwright/test";
import {
	MaterialGemData,
	MaterialStandardData,
} from "@shapediver/viewer.shared.node-tree";
import {MaterialDatabaseEngine} from "../../data-engine/material-database-engine/src/MaterialDatabaseEngine";
import {MaterialEngine} from "../../data-engine/material-engine/src/MaterialEngine";

/** Replaces the engine's logger warning by a recorder for the duration of `run`. */
const recordWarnings = async (
	engine: object,
	run: () => Promise<unknown>,
): Promise<string[]> => {
	const logger = (engine as {_logger: {warn: (msg: string) => void}})._logger;
	const original = logger.warn;
	const warnings: string[] = [];
	logger.warn = (msg: string) => warnings.push(msg);
	try {
		await run();
	} finally {
		logger.warn = original;
	}
	return warnings;
};

const loadMaterialContent = async (data: object) => {
	const node = await MaterialEngine.instance.loadContent({
		name: "material",
		data,
	} as any);
	return node.data[0];
};

test.describe("material content", () => {
	test("warns for a material type other than standard and keeps the default standard material", async () => {
		let material: unknown;
		const warnings = await recordWarnings(
			MaterialEngine.instance,
			async () => {
				material = await loadMaterialContent({
					materialType: "gem",
					version: "3.0",
					color: "#ff0000",
				});
			},
		);
		expect(material).toBeInstanceOf(MaterialStandardData);
		// the content's properties are ignored, as before
		expect((material as MaterialStandardData).color).toEqual(
			new MaterialStandardData().color,
		);
		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain(`material type ${JSON.stringify("gem")}`);
		expect(warnings[0]).toContain("materialDatabase");
	});

	test("does not warn for standard material content, with or without materialType", async () => {
		const warnings = await recordWarnings(
			MaterialEngine.instance,
			async () => {
				await loadMaterialContent({
					materialType: "standard",
					version: "3.0",
					color: "#ff0000",
				});
				await loadMaterialContent({version: "3.0", color: "#00ff00"});
			},
		);
		expect(warnings).toEqual([]);
	});
});

test.describe("materialDatabase output", () => {
	test("warns for an entry that is not an object or has an unsupported type", async () => {
		const engine = MaterialDatabaseEngine.instance;
		const warnings = await recordWarnings(engine, () =>
			engine.loadContent({
				data: {
					SS10499_text: JSON.stringify({type: "gem"}),
					SS10499_array: [{type: "gem"}],
					SS10499_webgi: {type: "DiamondMaterial"},
				},
			} as any),
		);
		expect(warnings).toHaveLength(3);
		const q = (s: string) => `"${s}"`;
		expect(warnings[0]).toContain(
			`material ${q("SS10499_text")} is not an object`,
		);
		expect(warnings[1]).toContain(
			`material ${q("SS10499_array")} is not an object`,
		);
		expect(warnings[2]).toContain(
			`type ${q("DiamondMaterial")} of the material ${q("SS10499_webgi")}`,
		);
	});

	test("does not warn for supported definitions", async () => {
		const engine = MaterialDatabaseEngine.instance;
		const warnings = await recordWarnings(engine, () =>
			engine.loadContent({
				data: {
					SS10499_gold: {type: "standard", color: "#fec07a"},
					SS10499_diamond: {type: "gem", refractionIndex: 2.42},
					SS10499_untyped: {color: "#ffffff"},
				},
			} as any),
		);
		expect(warnings).toEqual([]);
	});

	test("a gem definition creates a gem material", async () => {
		const gem =
			await MaterialEngine.instance.createMaterialDataFromDefinition({
				type: "gem",
				refractionIndex: 2.42,
			} as any);
		expect(gem).toBeInstanceOf(MaterialGemData);
		expect((gem as MaterialGemData).refractionIndex).toBe(2.42);
	});
});
