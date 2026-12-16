import {expect, Page, test} from "@playwright/test";
import {installLegacyEngineValues} from "../legacyEngineValues";

// A rectangle transform on a node whose geometry sits on a grandchild with its
// own rotated (and non-uniformly scaled) matrix (SS-10947). Dragging a corner
// scales along the rotated axes, so the transformation tools matrix on the
// transformed node has shear terms.
// The rendered geometry has to follow the scene tree's world matrix, not drop
// the shear (which skews the image).

const HALF = 0.5;
const THICKNESS = 0.1;
// the geometry node's own matrix: 45 degrees about z, scaled (1, 1.5) first
const SCALE_Y = 1.5;
const ANGLE = Math.PI / 4;

test("the rendered geometry of a sheared rectangle transform follows its world matrix", async ({
	page,
}) => {
	await page.goto("test-cdn/index.html");
	await installLegacyEngineValues(page);
	await page.evaluate(
		async ({HALF, THICKNESS, SCALE_Y, ANGLE}) => {
			const SDV = (<any>window).SDV;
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
			for (let i = 0; i < 8; i++)
				positions.set(
					[
						i & 1 ? HALF : -HALF,
						i & 2 ? HALF : -HALF,
						i & 4 ? THICKNESS : 0,
					],
					i * 3,
				);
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

			// full -> child (identity) -> geometry node with a rotated matrix
			const full = new SDV.TreeNode("full");
			const child = new SDV.TreeNode("child");
			const node = new SDV.TreeNode("geometry");
			node.addData(geometryData);
			const c = Math.cos(ANGLE);
			const s = Math.sin(ANGLE);
			const own = new Float32Array([
				c,
				s,
				0,
				0,
				-s * SCALE_Y,
				c * SCALE_Y,
				0,
				0,
				0,
				0,
				1,
				0,
				0,
				0,
				0,
				1,
			]);
			node.addTransformation({id: "gltf_matrix", matrix: own});
			full.addChild(child);
			child.addChild(node);
			SDV.sceneTree.root.addChild(full);
			SDV.sceneTree.root.updateVersion();
			await viewport.update();
			viewport.show = true;
			// look down onto the slab
			await viewport.camera.set(
				[0, -0.01, THICKNESS + 6],
				[0, 0, THICKNESS],
				{duration: 0},
			);
			viewport.render();

			new RectangleTransform(viewport, [full]);

			const screen = (p: number[]) => {
				const ndc = viewport.camera.project(p);
				const rect = viewport.canvas.getBoundingClientRect();
				return [
					rect.left + ((ndc[0] + 1) / 2) * rect.width,
					rect.top + ((1 - ndc[1]) / 2) * rect.height,
				];
			};
			// the corner (+, +) of the slab and the centre, on the top face
			const toWorld = (x: number, y: number) => [
				c * x - s * SCALE_Y * y,
				s * x + c * SCALE_Y * y,
				THICKNESS,
			];
			(<any>window).rotatedChild = () => ({
				corner: screen(toWorld(HALF, HALF)),
				centre: screen(toWorld(0, 0)),
			});
		},
		{HALF, THICKNESS, SCALE_Y, ANGLE},
	);
	// the logo shown while loading sits above the canvas and shifts it down
	await page.locator(".sdv-logo-container").waitFor({state: "hidden"});
	await page.waitForTimeout(500);
	const {corner, centre} = (await page.evaluate(() =>
		(<any>window).rotatedChild(),
	)) as {corner: number[]; centre: number[]};

	// drag the corner outward and sideways: a non-uniform scale along the
	// rotated axes
	const dx = corner[0] - centre[0];
	const dy = corner[1] - centre[1];
	await page.mouse.move(corner[0], corner[1], {steps: 3});
	await page.mouse.down();
	await page.mouse.move(
		corner[0] + dx * 0.3 + dy * 0.1,
		corner[1] + dy * 0.3 - dx * 0.1,
		{
			steps: 10,
		},
	);
	// the bug shows while dragging (transformation only pass) and after release
	await page.waitForTimeout(200);
	await checkRendered(page);
	await page.mouse.up();
	await page.waitForTimeout(500);
	await checkRendered(page);
});

async function checkRendered(page: Page) {
	const out = await page.evaluate(() => {
		const SDV = (<any>window).SDV;
		let full: any, node: any;
		SDV.sceneTree.root.traverse((n: any) => {
			if (n.name === "full") full = n;
			if (n.name === "geometry") node = n;
		});
		const viewportId = "myViewport";
		const tool = full.transformations.find(
			(t: any) => t.id === "SD_transformation_tools_matrix",
		);
		const object = node.convertedObject[viewportId];
		object.updateWorldMatrix(true, false);
		return {
			tool: tool
				? Array.from(tool.matrix as ArrayLike<number>)
				: undefined,
			rendered: Array.from(object.matrixWorld.elements as number[]),
			tree: Array.from(node.worldMatrix as ArrayLike<number>),
		};
	});

	expect(out.tool).toBeDefined();
	// the drag produced shear
	expect(Math.abs(out.tool![1])).toBeGreaterThan(0.01);
	// the rendered world matrix is the scene tree's
	for (let i = 0; i < 16; i++)
		expect(
			Math.abs(out.rendered[i] - out.tree[i]),
			`element ${i}: rendered ${out.rendered[i]}, tree ${out.tree[i]}`,
		).toBeLessThan(1e-4);
	// the first two columns are perpendicular
	const [r, t] = [out.rendered, out.tree];
	const cosine = (m: number[]) => {
		const dot = m[0] * m[4] + m[1] * m[5] + m[2] * m[6];
		return (
			dot / (Math.hypot(m[0], m[1], m[2]) * Math.hypot(m[4], m[5], m[6]))
		);
	};
	// the tool scales along the node's own axes, which are perpendicular
	expect(Math.abs(cosine(t))).toBeLessThan(1e-3);
	expect(Math.abs(cosine(r))).toBeLessThan(1e-3);
}
