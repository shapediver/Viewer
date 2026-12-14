import {expect, type Page, test} from "@playwright/test";
import {installLegacyEngineValues} from "../legacyEngineValues";

// Rectangle transforms of small objects (SS-10909). The handles have a fixed
// grab area on screen, so on a rectangle of about 30 px they cover it all and
// a drag from its centre rotated or scaled instead of moving the object. With
// the default settings, the grab areas shrink below 60 px (handles.shrinkBelow)
// and the rotation handle keeps 30 px above the top edge
// (rotation.minHandleDistance). Large rectangles behave as before.
// One flat box (rectangle: -1..1 on the ground plane) is seen from above. The
// camera distance sets the size of the rectangle on screen.

type Point = [number, number, number];

const SMALL = 30;
const LARGE = 200;
// the corners of the rectangle: bottom left, bottom right, top left, top right
const BL: Point = [-1, -1, 0];
const BR: Point = [1, -1, 0];
const TL: Point = [-1, 1, 0];
const TR: Point = [1, 1, 0];
const CENTER: Point = [0, 0, 0.1];
// small handles with a clear gap between the drawn dot and the regular grab
// area (canvas px). A dot is drawn at size_0 * 720 / 1080 on the canvas of
// 720 px height: 10 gives 6.67 px (radius 3.33); the regular grab radius is
// 10 * 3 / 2 = 15
const SMALL_DOT_VISUALIZATION = {
	distanceMultiplicationFactor: 3,
	points: {size_0: 10},
};
// a small rotation handle: drawn radius 3.33, grab radius 5 (scale 1)
const SMALL_ROTATION_DOT = {
	rotation: {
		visualization: {
			distanceMultiplicationFactor: 1,
			points: {size_0: 10},
		},
	},
};
const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

const setUpScene = async (
	page: Page,
	size: number,
	{
		usePreview = false,
		settings: extraSettings = {},
		tiltTan = 1 / 20,
	}: {
		usePreview?: boolean;
		settings?: Record<string, unknown>;
		// the tangent of the angle of the camera to the normal of the plane
		tiltTan?: number;
	} = {},
) => {
	await page.goto("test-cdn/index.html");
	await installLegacyEngineValues(page);
	await page.evaluate(
		async ({usePreview, extraSettings, tiltTan}) => {
			const SDV = (<any>window).SDV;
			const {HoverManager, InteractionData, InteractionEngine} = (<any>(
				window
			)).SDVInteractions;
			const {RectangleTransform} = (<any>window).SDVTransformationTools;

			const viewport = await SDV.createViewport({
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
				id: "myViewport",
				visibility: SDV.VISIBILITY_MODE.MANUAL,
			});
			(<any>window).__applyLegacyEngineValues(viewport, {
				grid: true,
				groundPlane: true,
			});

			const positions = new Float32Array(24);
			for (let i = 0; i < 8; i++) {
				positions[i * 3] = i & 1 ? 1 : -1;
				positions[i * 3 + 1] = i & 2 ? 1 : -1;
				positions[i * 3 + 2] = i & 4 ? 0.1 : 0;
			}
			const indices = new Uint16Array([
				0, 2, 3, 0, 3, 1, 4, 5, 7, 4, 7, 6, 0, 1, 5, 0, 5, 4, 2, 7, 3,
				2, 6, 7, 0, 4, 6, 0, 6, 2, 1, 3, 7, 1, 7, 5,
			]);
			const geometryData = new SDV.GeometryData(
				new SDV.PrimitiveData(
					{
						POSITION: new SDV.AttributeData(
							positions,
							3,
							12,
							0,
							4,
							false,
							positions.length,
						),
					},
					new SDV.AttributeData(
						indices,
						1,
						2,
						0,
						2,
						false,
						indices.length,
					),
				),
				SDV.PRIMITIVE_MODE.TRIANGLES,
			);
			geometryData.material = new SDV.MaterialStandardData({
				color: "#0088ff",
				side: SDV.MATERIAL_SIDE.DOUBLE,
			});
			const node = new SDV.TreeNode("box");
			node.addData(geometryData);
			SDV.sceneTree.root.addChild(node);
			SDV.sceneTree.root.updateVersion();
			await viewport.update();
			viewport.show = true;

			const screen = (p: number[]) => {
				const ndc = viewport.camera.project(p);
				const rect = viewport.canvas.getBoundingClientRect();
				return [
					rect.left + ((ndc[0] + 1) / 2) * rect.width,
					rect.top + ((1 - ndc[1]) / 2) * rect.height,
				];
			};
			const shorterSide = () => {
				const [a, b, c] = [
					screen([-1, -1, 0]),
					screen([1, -1, 0]),
					screen([-1, 1, 0]),
				];
				return Math.min(
					Math.hypot(b[0] - a[0], b[1] - a[1]),
					Math.hypot(c[0] - a[0], c[1] - a[1]),
				);
			};
			// the size on screen is inversely proportional to the distance
			const setCamera = (distance: number) =>
				viewport.camera.set(
					[0, -distance * tiltTan, distance],
					[0, 0, 0],
					{
						duration: 0,
					},
				);
			// a press which misses must not move the camera
			viewport.camera.enableRotation = false;
			viewport.camera.enablePan = false;
			viewport.camera.enableZoom = false;
			(<any>window).smallSetDistance = async (distance: number) => {
				await setCamera(distance);
				viewport.render();
			};
			await (<any>window).smallSetDistance(20);

			const settings = {
				plane: {
					type: "plane",
					origin: [0, 0, 0],
					vector_u: [1, 0, 0],
					vector_v: [0, 1, 0],
				},
				translateOnObjects: true,
				...extraSettings,
			};
			const state = {selected: false, previewShown: false};
			(<any>window).smallState = state;

			if (!usePreview) {
				new RectangleTransform(viewport, [node], settings, "box");
			} else {
				// like the App Builder: a preview on hover, promoted and
				// selected by the start of a gesture on it
				const engine = new InteractionEngine(viewport);
				const hover = new HoverManager("hover");
				engine.addInteractionManager(hover);
				node.addData(
					new InteractionData({hover: true}, undefined, [hover.id]),
				);
				node.updateVersion();
				await viewport.update();

				let preview: any;
				SDV.addListener(
					SDV.EVENTTYPE.INTERACTION.HOVER_ON,
					(e: any) => {
						if (state.selected || !e.event || e.event.buttons !== 0)
							return;
						if (preview) preview.show = true;
						else
							preview = new RectangleTransform(
								viewport,
								[node],
								{...settings, preview: true},
								"preview",
							);
						state.previewShown = true;
					},
				);
				SDV.addListener(
					SDV.EVENTTYPE.TRANSFORMATION_TOOLS.GESTURE_START,
					(e: any) => {
						if (e.id !== "preview" || !preview) return;
						preview.promote("box");
						state.selected = true;
						preview = undefined;
					},
				);
			}

			// animated, sends camera events (unlike smallSetDistance)
			(<any>window).smallAnimateDistance = (distance: number) =>
				viewport.camera.set(
					[0, -distance * tiltTan, distance],
					[0, 0, 0],
					{
						duration: 300,
					},
				);
			// the rotation handle: the only point of a drawing tool with one
			// point under the parent node of the handles, in world space
			(<any>window).smallRotationHandle = (committedOnly = false) => {
				const findParent = (n: any): any => {
					if (n.name === "RectangleTransformDTParent") return n;
					for (const c of n.children) {
						const r = findParent(c);
						if (r) return r;
					}
				};
				const parent = findParent(SDV.sceneTree.root);
				const m = parent.transformations.find(
					(t: any) => t.id === "SD_rect_dt_parent",
				).matrix;
				let point: number[] | undefined;
				const visit = (n: any) => {
					for (const d of n.data) {
						if (
							d instanceof SDV.GeometryData &&
							d.mode === SDV.PRIMITIVE_MODE.POINTS &&
							d.primitive.attributes.POSITION.array.length === 3
						)
							point = Array.from(
								d.primitive.attributes.POSITION.array,
							);
					}
					n.children.forEach(visit);
				};
				visit(parent);
				if (committedOnly) point = (<any>window).smallCommitted;
				if (!point) return undefined;
				const [x, y, z] = point as number[];
				return [
					m[0] * x + m[4] * y + m[8] * z + m[12],
					m[1] * x + m[5] * y + m[9] * z + m[13],
					m[2] * x + m[6] * y + m[10] * z + m[14],
				];
			};
			(<any>window).smallDistance = () => {
				const p = viewport.camera.position;
				return p[2] * 0.65;
			};
			// the committed points of the rotation handle: the last
			// GEOMETRY_CHANGED which is not temporary (the data of the drawing
			// tool is also changed by temporary moves)
			(<any>window).smallCommitted = undefined;
			(<any>window).smallCommittedEvents = 0;
			SDV.addListener(
				SDV.EVENTTYPE.DRAWING_TOOLS.GEOMETRY_CHANGED,
				(e: any) => {
					// (the rotation handle is the drawing tool of one point)
					if (e.temporary !== false || e.points?.length !== 1) return;
					(<any>window).smallCommitted = e.points[0];
					(<any>window).smallCommittedEvents++;
				},
			);
			(<any>window).smallCameraEnds = 0;
			SDV.addListener(SDV.EVENTTYPE.CAMERA.CAMERA_END, () => {
				(<any>window).smallCameraEnds++;
			});
			(<any>window).smallScreen = screen;
			(<any>window).smallShorterSide = shorterSide;
			(<any>window).smallPixelRatio = () =>
				viewport.canvas.width / viewport.canvas.clientWidth;
			(<any>window).smallMatrix = () =>
				Array.from(
					node.transformations.find(
						(t: any) => t.id === "SD_transformation_tools_matrix",
					)?.matrix ?? [
						1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1,
					],
				);
		},
		{usePreview, extraSettings, tiltTan},
	);
	// the logo shown while loading sits above the canvas and shifts it down
	await page.locator(".sdv-logo-container").waitFor({state: "hidden"});
	await page.waitForTimeout(500);
	// the size on screen is inversely proportional to the distance: set,
	// measure, rescale (after the page has settled)
	// (the scenarios count canvas px as CSS px)
	expect(await page.evaluate(() => window.devicePixelRatio)).toBe(1);
	expect(await page.evaluate(() => (<any>window).smallPixelRatio())).toBe(1);
	// (the size of the drawn dots depends on it)
	expect(
		await page.evaluate(
			() => document.getElementById("canvas")!.clientHeight,
		),
	).toBe(720);
	let distance = 20;
	let side = 0;
	for (let i = 0; i < 6; i++) {
		await page.evaluate((d) => (<any>window).smallSetDistance(d), distance);
		await page.waitForTimeout(200);
		side = (await page.evaluate(() =>
			(<any>window).smallShorterSide(),
		)) as number;
		distance *= side / size;
	}
	// the scenario: the rectangle has the intended size on screen
	expect(Math.abs(side - size)).toBeLessThan(0.5);
};

const screen = async (page: Page, p: Point) =>
	(await page.evaluate((p) => (<any>window).smallScreen(p), p)) as [
		number,
		number,
	];

const matrix = async (page: Page) =>
	(await page.evaluate(() => (<any>window).smallMatrix())) as number[];

// a drag from a screen position by (dx, dy)
const dragFrom = async (
	page: Page,
	[x, y]: [number, number],
	dx: number,
	dy: number,
) => {
	await page.mouse.move(x, y, {steps: 3});
	await page.mouse.down();
	await page.mouse.move(x + dx, y + dy, {steps: 10});
	await page.mouse.up();
	await page.waitForTimeout(200);
};

const expectMoved = (m: number[]) => {
	// 40 px of 30 px for a rectangle of 2 units: about 2.7 units along x
	expect(m[12]).toBeGreaterThan(2);
	expect(Math.abs(m[13])).toBeLessThan(0.3);
	for (const i of [0, 5, 10]) expect(m[i]).toBeCloseTo(1, 3);
	for (const i of [1, 2, 4, 6, 8, 9]) expect(m[i]).toBeCloseTo(0, 3);
};

const expectUnchanged = (m: number[]) => {
	for (let i = 0; i < 16; i++) expect(m[i]).toBeCloseTo(IDENTITY[i], 3);
};

const rotationPress = async (page: Page) => {
	const [bl, br, tl, tr] = await Promise.all(
		[BL, BR, TL, TR].map((p) => screen(page, p)),
	);
	const top = [(tl[0] + tr[0]) / 2, (tl[1] + tr[1]) / 2];
	const bottom = [(bl[0] + br[0]) / 2, (bl[1] + br[1]) / 2];
	const length = Math.hypot(top[0] - bottom[0], top[1] - bottom[1]);
	return {
		top,
		above: (px: number): [number, number] => [
			top[0] + ((top[0] - bottom[0]) / length) * px,
			top[1] + ((top[1] - bottom[1]) / length) * px,
		],
	};
};

// the rotation handle on screen (of the points of the last committed move
// with committedOnly)
const handlePosition = async (page: Page, committedOnly = false) => {
	const world = (await page.evaluate(
		(committedOnly) => (<any>window).smallRotationHandle(committedOnly),
		committedOnly,
	)) as Point | undefined;
	expect(world).toBeDefined();
	return screen(page, world!);
};

// the distance of the rotation handle above the top edge on screen
const handleDistance = async (page: Page, committedOnly = false) => {
	const {top} = await rotationPress(page);
	const handle = await handlePosition(page, committedOnly);
	return Math.hypot(handle[0] - top[0], handle[1] - top[1]);
};

test.describe("Rectangle transform of a small object", () => {
	test.beforeEach(async ({page}) => {
		await setUpScene(page, SMALL);
	});

	test("a drag from the centre moves the object", async ({page}) => {
		await dragFrom(page, await screen(page, CENTER), 40, 0);
		expectMoved(await matrix(page));
	});

	test("a drag from near a corner dot scales the object", async ({page}) => {
		// 5 px off the centre of the dot (radius 10 when drawn), well inside
		const [x, y] = await screen(page, BL);
		const d = 5 / Math.SQRT2;
		await dragFrom(page, [x - d, y + d], -20, 20);
		const m = await matrix(page);
		expect(Math.abs(m[0] - 1) + Math.abs(m[5] - 1)).toBeGreaterThan(0.05);
		expect(Math.abs(m[1])).toBeLessThan(1e-3);
	});
});

test.describe("Rectangle transform of a small object with settings", () => {
	test("a press 10 px off a small corner dot does not scale", async ({
		page,
	}) => {
		await setUpScene(page, SMALL, {
			settings: {scaling: {visualization: SMALL_DOT_VISUALIZATION}},
		});
		const [x, y] = await screen(page, BL);
		const d = 10 / Math.SQRT2;
		await dragFrom(page, [x - d, y + d], -20, 20);
		expectUnchanged(await matrix(page));
	});

	test("without the shrinking the centre drag does not move the object", async ({
		page,
	}) => {
		await setUpScene(page, SMALL, {
			settings: {
				handles: {shrinkBelow: 0},
				rotation: {minHandleDistance: 0},
			},
		});
		await dragFrom(page, await screen(page, CENTER), 40, 0);
		const m = await matrix(page);
		// a handle was grabbed: the object is scaled or rotated, not moved
		expect(
			Math.abs(m[0] - 1) + Math.abs(m[5] - 1) + Math.abs(m[1]),
		).toBeGreaterThan(0.05);
	});

	test("the rotation handle is 30 px above the top edge, rotates, and the object still moves", async ({
		page,
	}) => {
		// small dots (drawn radius 3.33) so that the position of the handle
		// shows, also for the dot of the top edge
		await setUpScene(page, SMALL, {
			settings: {
				...SMALL_ROTATION_DOT,
				scaling: {visualization: SMALL_DOT_VISUALIZATION},
			},
		});
		const {above} = await rotationPress(page);

		// 7.5 px above the edge, today's placement of a 30 px rectangle (25%
		// of its height): no handle there
		await dragFrom(page, above(7.5), 30, 0);
		expectUnchanged(await matrix(page));

		// 30 px above the edge: the handle, rotates around the centre
		await dragFrom(page, above(30), 30, 0);
		const m = await matrix(page);
		expect(Math.abs(m[1])).toBeGreaterThan(0.1);
		expect(Math.hypot(m[0], m[1])).toBeCloseTo(1, 3);
		expect(Math.hypot(m[4], m[5])).toBeCloseTo(1, 3);
		expect(Math.hypot(m[12], m[13])).toBeLessThan(0.1);

		// the rotated object moves from its centre
		await dragFrom(page, await screen(page, CENTER), 40, 0);
		const moved = await matrix(page);
		expect(moved[12]).toBeGreaterThan(2);
		expect(Math.hypot(moved[0], moved[1])).toBeCloseTo(1, 3);
		expect(moved[1]).toBeCloseTo(m[1], 3);
	});

	test("the rotation handle follows the camera zoom without pointer events", async ({
		page,
	}) => {
		await setUpScene(page, SMALL, {settings: SMALL_ROTATION_DOT});
		expect(Math.abs((await handleDistance(page)) - 30)).toBeLessThan(2);

		// a neutral spot, then no more pointer events
		await page.mouse.move(5, 5);
		await page.waitForTimeout(200);
		const before = (await page.evaluate(() => ({
			ends: (<any>window).smallCameraEnds,
			committed: (<any>window).smallCommittedEvents,
		}))) as {ends: number; committed: number};
		// zoom in: the rectangle gets about 46 px
		await page.evaluate(
			(distance) => (<any>window).smallAnimateDistance(distance),
			(await page.evaluate(() =>
				(<any>window).smallDistance(),
			)) as number,
		);
		// (CAMERA_MOVE is sent on every update of the camera, CAMERA_END once
		// the movement ended)
		await expect
			.poll(() => page.evaluate(() => (<any>window).smallCameraEnds), {
				timeout: 5000,
			})
			.toBeGreaterThan(before.ends);
		const side = (await page.evaluate(() =>
			(<any>window).smallShorterSide(),
		)) as number;
		expect(side).toBeGreaterThan(40);
		// the handle was settled: a move which is not temporary was reported
		// and its points are 30 px above the edge
		await expect
			.poll(
				() => page.evaluate(() => (<any>window).smallCommittedEvents),
				{timeout: 5000},
			)
			.toBeGreaterThan(before.committed);
		await expect
			.poll(
				async () => Math.abs((await handleDistance(page, true)) - 30),
				{timeout: 5000},
			)
			.toBeLessThan(2);
	});

	test("a side handle shrinks to its own drawn dot, not to the corner dot", async ({
		page,
	}) => {
		// drawn radii on the canvas of 720 px: corners 20 * 720 / 1080 / 2 =
		// 6.67 px, sides 10 * 720 / 1080 / 2 = 3.33 px (grab scale 0 at 30 px)
		await setUpScene(page, SMALL, {
			settings: {
				scaling: {
					visualization: {
						distanceMultiplicationFactor: 3,
						points: {size_0: 20},
						edgeControlVisualization: {points: {size_0: 10}},
					},
				},
			},
		});
		const [x, y] = await screen(page, [1, 0, 0]);
		// 5 px from the centre of the right side dot: outside its radius (3.33),
		// inside the radius of a corner dot (6.67): no hit
		await dragFrom(page, [x + 5, y], 20, 0);
		expectUnchanged(await matrix(page));
		// 2 px from the centre of that dot: a hit, the width changes only
		await dragFrom(page, [x + 2, y], 20, 0);
		const m = await matrix(page);
		expect(Math.abs(m[0] - 1)).toBeGreaterThan(0.05);
		expect(Math.abs(m[5] - 1)).toBeLessThan(1e-3);
	});

	test("the shrinking of the grab area is linear in between", async ({
		page,
	}) => {
		// a rectangle of 45 px: the grab scale is (45 - 30) / 30 = 0.5. A dot
		// of size 10 is drawn with a radius of 10 * 720 / 1080 / 2 = 3.33 px,
		// its regular grab radius is 10 * 3 / 2 = 15 px, so the grab radius is
		// (6.67 + (30 - 6.67) * 0.5) / 2 = 9.17 px
		await setUpScene(page, 45, {
			settings: {scaling: {visualization: SMALL_DOT_VISUALIZATION}},
		});
		const [x, y] = await screen(page, BL);
		// 12 px off the dot: outside 9.17 (but inside the regular 15): no hit
		const far = 12 / Math.SQRT2;
		await dragFrom(page, [x - far, y + far], -20, 20);
		expectUnchanged(await matrix(page));
		// 6 px off the dot: inside 9.17 (but outside the 3.33 of the scale 0)
		const near = 6 / Math.SQRT2;
		await dragFrom(page, [x - near, y + near], -20, 20);
		const m = await matrix(page);
		expect(Math.abs(m[0] - 1) + Math.abs(m[5] - 1)).toBeGreaterThan(0.01);
	});
});

test.describe("Rectangle transform seen at an angle", () => {
	test("the handle is 30 px above the edge and the object moves", async ({
		page,
	}) => {
		// the camera at 45 degrees to the plane: the shorter side is the
		// foreshortened height of 30 px
		await setUpScene(page, SMALL, {tiltTan: 1});
		// perspective puts the 30 px at about 28.6 to 29 px on screen; the
		// top edge is measured at z = 0, the plane (and the handle) is at the
		// box centre z = 0.05, which adds about 0.7 px (measured 29.4 px)
		const distance = await handleDistance(page);
		expect(distance).toBeGreaterThan(27);
		expect(distance).toBeLessThan(31);

		// the handle rotates
		await dragFrom(page, await handlePosition(page), 30, 0);
		const rotated = await matrix(page);
		expect(Math.abs(rotated[1])).toBeGreaterThan(0.05);
		expect(Math.hypot(rotated[0], rotated[1])).toBeCloseTo(1, 3);

		// the centre drag moves the (rotated) object
		await dragFrom(page, await screen(page, CENTER), 40, 0);
		const moved = await matrix(page);
		expect(moved[12]).toBeGreaterThan(1);
		expect(Math.hypot(moved[0], moved[1])).toBeCloseTo(1, 3);
		expect(moved[1]).toBeCloseTo(rotated[1], 3);
	});

	test("the handle offset is capped at a grazing angle", async ({page}) => {
		// the camera at 80.5 degrees to the plane normal (tan 6): the height
		// is foreshortened to about 0.16, below GRAZING_FORESHORTENING (0.25),
		// so the cap applies fully. The rectangle is 5 px high on screen, so
		// the 30 px minimum would be 6 heights, the cap allows 4 heights.
		// The rectangle is 2 units high with its top edge at y = 1, so the
		// capped handle is at y = 1 + 4 * 2 = 9, an offset of 8 units
		// (uncapped it would be 11.4 to 14 units). On screen, perspective puts
		// the capped handle at about 15.3 to 19 px above the top edge measured
		// at z = 0 (uncapped 23 to 25 px); the screen check is a second guard
		// that the capped handle is drawn at about that distance above the edge.
		await setUpScene(page, 5, {tiltTan: 6});
		const world = (await page.evaluate(() =>
			(<any>window).smallRotationHandle(false),
		)) as Point | undefined;
		expect(world).toBeDefined();
		const distance = await handleDistance(page);
		expect(world![1] - 1).toBeCloseTo(8, 1);
		expect(distance).toBeGreaterThan(13);
		expect(distance).toBeLessThan(20.5);
	});
});

test.describe("Rectangle transform of a large object", () => {
	test.beforeEach(async ({page}) => {
		await setUpScene(page, LARGE);
	});

	test("a drag from the centre moves the object", async ({page}) => {
		await dragFrom(page, await screen(page, CENTER), 200, 0);
		const m = await matrix(page);
		expect(m[12]).toBeGreaterThan(0.5);
	});
});

test.describe("Rectangle transform of a large object with settings", () => {
	test("a press near a corner handle, outside its dot, still scales", async ({
		page,
	}) => {
		// 10 px off the centre of a dot with a drawn radius of 3.33, inside
		// its grab radius of 15: only a shrunk grab area would miss it
		await setUpScene(page, LARGE, {
			settings: {scaling: {visualization: SMALL_DOT_VISUALIZATION}},
		});
		const [x, y] = await screen(page, BL);
		const d = 10 / Math.SQRT2;
		await dragFrom(page, [x - d, y + d], -20, 20);
		const m = await matrix(page);
		expect(Math.abs(m[0] - 1) + Math.abs(m[5] - 1)).toBeGreaterThan(0.01);
		expect(Math.hypot(m[12], m[13])).toBeLessThan(0.5);
	});

	test("the rotation handle keeps its placement of 25% of the height", async ({
		page,
	}) => {
		// a dot with a grab radius of 15: the handle 50 px above the edge
		// (not 30 px) is hit
		await setUpScene(page, LARGE, {
			settings: {
				rotation: {
					visualization: {
						distanceMultiplicationFactor: 1,
						points: {size_0: 30},
					},
				},
			},
		});
		// the handle is 50 px above the edge
		expect(Math.abs((await handleDistance(page)) - 50)).toBeLessThan(2);
		const {above} = await rotationPress(page);
		await dragFrom(page, above(50), 30, 0);
		const m = await matrix(page);
		expect(Math.abs(m[1])).toBeGreaterThan(0.05);
		expect(Math.hypot(m[0], m[1])).toBeCloseTo(1, 3);
	});
});

test.describe("Rectangle transform preview of a small object", () => {
	test("hovering and dragging from the centre selects and moves the object", async ({
		page,
	}) => {
		await setUpScene(page, SMALL, {usePreview: true});
		const [x, y] = await screen(page, CENTER);
		await page.mouse.move(x, y, {steps: 5});
		await page.waitForTimeout(100);
		await expect
			.poll(() =>
				page.evaluate(() => (<any>window).smallState.previewShown),
			)
			.toBe(true);

		await dragFrom(page, [x, y], 40, 0);
		expect(
			await page.evaluate(() => (<any>window).smallState.selected),
		).toBe(true);
		expectMoved(await matrix(page));
	});
});
