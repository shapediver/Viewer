import {expect, type Page, test} from "@playwright/test";
import {installLegacyEngineValues} from "../legacyEngineValues";

// Lines and points in front of interactive objects (SS-10915), with
// occludeBySceneGeometry on every manager:
// - an invisible line (opacity 0) in the subtree of a draggable "vase" is no
//   hit of the vase: a "target" box behind the line is hovered and selected,
//   the vase is not (the snapping lines of a vase in front of an artwork),
// - a visible line which is no interactive object, e.g. a dimension line,
//   does not block the target behind it either.

type Point = [number, number, number];

// on top of the target, below the line
const TARGET: Point = [0, 0, 1];
// on top of the vase mesh
const VASE: Point = [5.5, 0, 1];

const setUpScene = async (
	page: Page,
	options: {
		lineOpacity: number;
		lineInVase: boolean;
		// the vase has a rectangle transform, which claims presses on it
		transform?: boolean;
		// hovering the vase replaces its material (and that of its line)
		hoverEffect?: boolean;
		// a custom three.js line (a ThreejsData without a geometry data) in
		// front of the target, on a node "custom" which is interactive
		threeLine?: boolean;
	},
) => {
	await page.goto("test-cdn/index.html");
	await installLegacyEngineValues(page);
	await page.evaluate(async (options) => {
		const SDV = (<any>window).SDV;
		const {
			HoverManager,
			InteractionData,
			InteractionEngine,
			SelectManager,
		} = (<any>window).SDVInteractions;

		const viewport = await SDV.createViewport({
			canvas: <HTMLCanvasElement>document.getElementById("canvas"),
			id: "myViewport",
			visibility: SDV.VISIBILITY_MODE.MANUAL,
		});
		(<any>window).__applyLegacyEngineValues(viewport, {
			grid: true,
			groundPlane: true,
		});

		const attribute = (data: Float32Array | Uint16Array, size: number) =>
			new SDV.AttributeData(
				data,
				size,
				data.BYTES_PER_ELEMENT * size,
				0,
				data instanceof Float32Array ? 4 : 2,
				false,
				data.length,
			);

		const createBox = (
			name: string,
			min: number[],
			max: number[],
			parent?: any,
		) => {
			const positions = new Float32Array(24);
			for (let i = 0; i < 8; i++) {
				positions[i * 3] = i & 1 ? max[0] : min[0];
				positions[i * 3 + 1] = i & 2 ? max[1] : min[1];
				positions[i * 3 + 2] = i & 4 ? max[2] : min[2];
			}
			const indices = new Uint16Array([
				0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 7, 3,
				2, 6, 7, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5,
			]);
			const geometryData = new SDV.GeometryData(
				new SDV.PrimitiveData(
					{POSITION: attribute(positions, 3)},
					attribute(indices, 1),
				),
				SDV.PRIMITIVE_MODE.TRIANGLES,
			);
			geometryData.material = new SDV.MaterialStandardData({
				color: "#0088ff",
				side: SDV.MATERIAL_SIDE.DOUBLE,
			});
			const node = new SDV.TreeNode(name);
			node.addData(geometryData);
			(parent ?? SDV.sceneTree.root).addChild(node);
			return node;
		};

		const createLine = (name: string, parent: any, opacity: number) => {
			const geometryData = new SDV.GeometryData(
				new SDV.PrimitiveData({
					// above the target, across the ray to its top
					POSITION: attribute(
						new Float32Array([-1, 0, 1.6, 1, 0, 1.6]),
						3,
					),
				}),
				SDV.PRIMITIVE_MODE.LINES,
			);
			geometryData.material = new SDV.MaterialBasicLineData({
				color: "#ff0000",
				opacity,
			});
			const node = new SDV.TreeNode(name);
			node.addData(geometryData);
			parent.addChild(node);
			(<any>window).linesBlockLineData = geometryData;
			return node;
		};

		const target = createBox("target", [-2, -2, 0], [2, 2, 1]);
		// the vase and its snapping line share one subtree
		const vase = new SDV.TreeNode("vase");
		SDV.sceneTree.root.addChild(vase);
		createBox("vaseMesh", [5, -1, 0], [6, 1, 1], vase);
		createLine(
			"snapLine",
			options.lineInVase ? vase : SDV.sceneTree.root,
			options.lineOpacity,
		);
		SDV.sceneTree.root.updateVersion();
		await viewport.update();
		viewport.show = true;
		await viewport.camera.set([0, -1, 20], [0, 0, 0], {duration: 0});
		viewport.render();

		let custom: any;
		if (options.threeLine) {
			// a line like the ones of the scene, but with a material of its
			// own and without a geometry data
			let proto: any;
			viewport.threeJsCoreObjects.scene.traverse((o: any) => {
				if (!proto && o.isLine && o.material?.isLineBasicMaterial)
					proto = o;
			});
			if (!proto) throw new Error("no three.js line in the scene");
			// the grid is a helper: use the class it extends
			const LineClass =
				proto.type === "Line" || proto.type === "LineSegments"
					? proto.constructor
					: Object.getPrototypeOf(proto.constructor.prototype)
							.constructor;
			const geometry = new proto.geometry.constructor();
			geometry.setFromPoints([
				{x: -1, y: 0, z: 1.6},
				{x: 1, y: 0, z: 1.6},
			]);
			const material = new proto.material.constructor({
				color: "#00aa00",
				transparent: true,
				opacity: options.lineOpacity,
			});
			(<any>window).linesBlockThreeMaterial = material;
			// the node of the line has a geometry data off the ray
			custom = createBox("custom", [5, 3, 0], [6, 4, 1]);
			custom.addData(
				new SDV.ThreejsData(new LineClass(geometry, material)),
			);
			custom.updateVersion();
			await viewport.update();
		}

		const state = {hovered: [] as string[], selected: [] as string[]};
		(<any>window).linesBlockState = state;
		(<any>window).linesBlockViewport = viewport;

		const engine = new InteractionEngine(viewport);
		const names: {[id: string]: string} = {};
		const add = (name: string, node: any) => {
			const select = new SelectManager(`${name}Select`);
			// an effect material replaces the material of the vase and of its
			// invisible line while it is hovered
			const hover = new HoverManager(
				`${name}Hover`,
				name === "vase" && options.hoverEffect
					? new SDV.MaterialStandardData({color: "#ff0000"})
					: undefined,
			);
			names[select.id] = name;
			names[hover.id] = name;
			engine.addInteractionManager(select);
			engine.addInteractionManager(hover);
			hover.occludeBySceneGeometry = true;
			select.occludeBySceneGeometry = true;
			node.addData(
				new InteractionData({select: true, hover: true}, undefined, [
					select.id,
					hover.id,
				]),
			);
			node.updateVersion();
		};
		add("target", target);
		add("vase", vase);
		if (custom) add("custom", custom);
		await viewport.update();

		if (options.transform) {
			const {RectangleTransform} = (<any>window).SDVTransformationTools;
			new RectangleTransform(viewport, [vase], {
				plane: {
					type: "plane",
					origin: [0, 0, 0],
					vector_u: [1, 0, 0],
					vector_v: [0, 1, 0],
				},
				translateOnObjects: true,
			});
		}

		SDV.addListener(SDV.EVENTTYPE.INTERACTION.HOVER_ON, (e: any) => {
			const name = names[e.manager.id];
			if (name && !state.hovered.includes(name)) state.hovered.push(name);
		});
		SDV.addListener(SDV.EVENTTYPE.INTERACTION.HOVER_OFF, (e: any) => {
			const name = names[e.manager.id];
			if (name) state.hovered = state.hovered.filter((n) => n !== name);
		});
		SDV.addListener(SDV.EVENTTYPE.INTERACTION.SELECT_ON, (e: any) => {
			const name = names[e.manager.id];
			if (name && !state.selected.includes(name))
				state.selected.push(name);
		});

		(<any>window).linesBlockScreen = (p: number[]) => {
			const ndc = viewport.camera.project(p);
			const rect = viewport.canvas.getBoundingClientRect();
			return [
				rect.left + ((ndc[0] + 1) / 2) * rect.width,
				rect.top + ((1 - ndc[1]) / 2) * rect.height,
			];
		};
	}, options);
	// the logo shown while loading sits above the canvas and shifts it down
	await page.locator(".sdv-logo-container").waitFor({state: "hidden"});
	await page.waitForTimeout(500);
};

const screenOf = async (page: Page, p: Point) =>
	(await page.evaluate((p) => (<any>window).linesBlockScreen(p), p)) as [
		number,
		number,
	];

const hoverAt = async (page: Page, p: Point) => {
	const [x, y] = await screenOf(page, p);
	await page.mouse.move(10, 10);
	await page.mouse.move(x, y, {steps: 6});
	await page.waitForTimeout(300);
};

const clickAt = async (page: Page, p: Point) => {
	const [x, y] = await screenOf(page, p);
	await page.mouse.move(x, y, {steps: 6});
	await page.mouse.down();
	await page.mouse.up();
	await page.waitForTimeout(300);
};

const state = (page: Page) =>
	page.evaluate(() => ({...(<any>window).linesBlockState}));

// Changes the opacity of the material of the snapping line the way an app
// does it. Only a render follows: a scene update would invalidate the cache
// of the hits of the engine anyway.
const setLineOpacity = (page: Page, opacity: number) =>
	page.evaluate((opacity) => {
		const w = <any>window;
		(w.linesBlockThreeMaterial ?? w.linesBlockLineData.material).opacity =
			opacity;
		(<any>window).linesBlockViewport.render();
	}, opacity);

test.describe("Lines in front of interactive objects", () => {
	test("an invisible line of another object is no hit: the target behind it is hovered and selected", async ({
		page,
	}) => {
		await setUpScene(page, {lineOpacity: 0, lineInVase: true});
		await hoverAt(page, TARGET);
		await expect
			.poll(async () => (await state(page)).hovered)
			.toEqual(["target"]);
		await clickAt(page, TARGET);
		await expect
			.poll(async () => (await state(page)).selected)
			.toEqual(["target"]);
	});

	test("positive control: a visible line of the vase is a hit, the vase is hovered", async ({
		page,
	}) => {
		await setUpScene(page, {lineOpacity: 1, lineInVase: true});
		await hoverAt(page, TARGET);
		await expect
			.poll(async () => (await state(page)).hovered)
			.toEqual(["vase"]);
	});

	test("an invisible line in the vase with a rectangle transform does not take the hover from the target", async ({
		page,
	}) => {
		await setUpScene(page, {
			lineOpacity: 0,
			lineInVase: true,
			transform: true,
		});
		await hoverAt(page, TARGET);
		await expect
			.poll(async () => (await state(page)).hovered)
			.toEqual(["target"]);
	});

	test("the hover effect on the vase does not make its invisible line a hit", async ({
		page,
	}) => {
		await setUpScene(page, {
			lineOpacity: 0,
			lineInVase: true,
			hoverEffect: true,
		});
		await hoverAt(page, VASE);
		await expect
			.poll(async () => (await state(page)).hovered)
			.toEqual(["vase"]);
		// in one move from the hovered vase to the target: no empty space on
		// the way, where the vase would be unhovered and lose its effect
		const [x, y] = await screenOf(page, TARGET);
		await page.mouse.move(x, y);
		await page.waitForTimeout(300);
		await expect
			.poll(async () => (await state(page)).hovered)
			.toEqual(["target"]);
	});

	test("a line which becomes visible under a still pointer is a hit at the click", async ({
		page,
	}) => {
		await setUpScene(page, {lineOpacity: 0, lineInVase: true});
		await hoverAt(page, TARGET);
		await expect
			.poll(async () => (await state(page)).hovered)
			.toEqual(["target"]);
		await setLineOpacity(page, 1);
		// the pointer did not move: same pixel
		await page.mouse.down();
		await page.mouse.up();
		await page.waitForTimeout(300);
		await expect
			.poll(async () => (await state(page)).selected)
			.toEqual(["vase"]);
	});

	test("a line which becomes invisible under a still pointer is no hit at the click", async ({
		page,
	}) => {
		await setUpScene(page, {lineOpacity: 1, lineInVase: true});
		await hoverAt(page, TARGET);
		await expect
			.poll(async () => (await state(page)).hovered)
			.toEqual(["vase"]);
		await setLineOpacity(page, 0);
		await page.mouse.down();
		await page.mouse.up();
		await page.waitForTimeout(300);
		await expect
			.poll(async () => (await state(page)).selected)
			.toEqual(["target"]);
	});

	test("a custom three.js line which becomes visible under a still pointer is a hit at the click", async ({
		page,
	}) => {
		await setUpScene(page, {
			lineOpacity: 0,
			lineInVase: false,
			threeLine: true,
		});
		await hoverAt(page, TARGET);
		await expect
			.poll(async () => (await state(page)).hovered)
			.toEqual(["target"]);
		await setLineOpacity(page, 1);
		await page.mouse.down();
		await page.mouse.up();
		await page.waitForTimeout(300);
		await expect
			.poll(async () => (await state(page)).selected)
			.toEqual(["custom"]);
	});

	test("a custom three.js line which becomes invisible under a still pointer is no hit at the click", async ({
		page,
	}) => {
		await setUpScene(page, {
			lineOpacity: 1,
			lineInVase: false,
			threeLine: true,
		});
		await hoverAt(page, TARGET);
		await expect
			.poll(async () => (await state(page)).hovered)
			.toEqual(["custom"]);
		await setLineOpacity(page, 0);
		await page.mouse.down();
		await page.mouse.up();
		await page.waitForTimeout(300);
		await expect
			.poll(async () => (await state(page)).selected)
			.toEqual(["target"]);
	});

	test("a visible line does not block the target behind it", async ({
		page,
	}) => {
		await setUpScene(page, {lineOpacity: 1, lineInVase: false});
		await hoverAt(page, TARGET);
		await expect
			.poll(async () => (await state(page)).hovered)
			.toEqual(["target"]);
		await clickAt(page, TARGET);
		await expect
			.poll(async () => (await state(page)).selected)
			.toEqual(["target"]);
	});
});
