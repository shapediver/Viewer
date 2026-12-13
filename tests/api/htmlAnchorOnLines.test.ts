import {expect, test} from "@playwright/test";

// SS-10906: a hideable HTML anchor (e.g. a dimension label) on line geometry
// is not hidden by the lines. Line objects which share a line material are
// drawn as one batch, and the occlusion check of the anchors must not treat
// that batch as a solid. A solid object in front of an anchor still hides it.

type Point = [number, number, number];

const LINE_ANCHOR = "LINE_ANCHOR_TEXT";
const BEHIND_ANCHOR = "BEHIND_ANCHOR_TEXT";

// halfway along the dimension line, above it
const LINE_ANCHOR_LOCATION: Point = [0, 0, 0.5];
// behind the box, seen from the camera
const BEHIND_ANCHOR_LOCATION: Point = [0, 10, 0];

test("a hideable anchor on lines is visible, one behind a box is hidden", async ({
	page,
}) => {
	await page.goto("test-cdn/index.html");
	const result = await page.evaluate(
		async ({lineLocation, behindLocation, lineText, behindText}) => {
			const SDV = (<any>window).SDV;
			const viewport = await SDV.createViewport({
				canvas: <HTMLCanvasElement>document.getElementById("canvas"),
				id: "myViewport",
				visibility: SDV.VISIBILITY_MODE.MANUAL,
			});

			const attribute = (
				data: Float32Array | Uint16Array,
				size: number,
			) =>
				new SDV.AttributeData(
					data,
					size,
					data.BYTES_PER_ELEMENT * size,
					0,
					data instanceof Float32Array ? 4 : 2,
					false,
					data.length,
				);

			// a dimension line and two extension lines: three line objects
			// which share one line material, so they are batched
			const lineMaterial = new SDV.MaterialBasicLineData({
				color: "#336699",
			});
			const addLine = (name: string, from: number[], to: number[]) => {
				const geometry = new SDV.GeometryData(
					new SDV.PrimitiveData({
						POSITION: attribute(
							new Float32Array([...from, ...to]),
							3,
						),
					}),
					SDV.PRIMITIVE_MODE.LINES,
				);
				geometry.material = lineMaterial;
				const node = new SDV.TreeNode(name);
				node.addData(geometry);
				SDV.sceneTree.root.addChild(node);
			};
			addLine("dimension", [-2, 0, 0], [2, 0, 0]);
			addLine("extensionLeft", [-2, 0, -1], [-2, 0, 0.5]);
			addLine("extensionRight", [2, 0, -1], [2, 0, 0.5]);

			// a box between the camera and the second anchor
			const min = [2.5, 0.5, -2];
			const max = [3.5, 1.5, -1];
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
			const boxGeometry = new SDV.GeometryData(
				new SDV.PrimitiveData(
					{POSITION: attribute(positions, 3)},
					attribute(indices, 1),
				),
				SDV.PRIMITIVE_MODE.TRIANGLES,
			);
			boxGeometry.material = new SDV.MaterialStandardData({
				color: "#0088ff",
				side: SDV.MATERIAL_SIDE.DOUBLE,
			});
			const boxNode = new SDV.TreeNode("box");
			boxNode.addData(boxGeometry);
			SDV.sceneTree.root.addChild(boxNode);

			const addAnchor = (
				name: string,
				location: number[],
				text: string,
			) => {
				const node = new SDV.TreeNode(name);
				node.addData(
					new SDV.HTMLElementAnchorTextData({
						location,
						data: {text, color: "#ff0000"},
						hideable: true,
					}),
				);
				SDV.sceneTree.root.addChild(node);
			};
			addAnchor("lineAnchor", lineLocation, lineText);
			addAnchor("behindAnchor", behindLocation, behindText);

			SDV.sceneTree.root.updateVersion();
			await viewport.update();
			viewport.show = true;
			// an oblique perspective view from below the lines: the dimension
			// line passes within the line threshold of the ray from the camera
			// to the anchor, just in front of the anchor
			await viewport.camera.set([6, -8, -3], [0, 0, 0], {duration: 0});
			for (let i = 0; i < 3; i++) {
				viewport.render();
				await new Promise((r) => requestAnimationFrame(() => r(null)));
			}

			const displayOf = (text: string) => {
				const element = Array.from(document.querySelectorAll("*")).find(
					(el) => el.children.length === 0 && el.textContent === text,
				) as HTMLElement | undefined;
				if (!element) return "not found";
				// the anchor element may be this one or a parent of it
				for (
					let el: HTMLElement | null = element;
					el;
					el = el.parentElement
				)
					if (el.style.display === "none") return "none";
				return "shown";
			};

			// the precondition of the bug: the lines are drawn as a batch
			let batchedLines = 0;
			viewport.threeJsCoreObjects.scene.traverseVisible((object: any) => {
				if (object.isBatchedMesh === true && object.isLine === true)
					batchedLines++;
			});

			return {
				batchedLines,
				cameraPosition: viewport.camera.position,
				cameraTarget: viewport.camera.target,
				perspective:
					viewport.camera.type === SDV.CAMERA_TYPE.PERSPECTIVE,
				line: viewport.convert3Dto2D(lineLocation),
				lineDisplay: displayOf(lineText),
				behind: viewport.convert3Dto2D(behindLocation),
				behindDisplay: displayOf(behindText),
			};
		},
		{
			lineLocation: LINE_ANCHOR_LOCATION,
			behindLocation: BEHIND_ANCHOR_LOCATION,
			lineText: LINE_ANCHOR,
			behindText: BEHIND_ANCHOR,
		},
	);

	expect(
		result.batchedLines,
		"no visible batched line object: the lines are not batched, the test does not cover the bug",
	).toBeGreaterThan(0);
	const near = (actual: number[], expected: number[]) =>
		actual.every((v, i) => Math.abs(v - expected[i]) < 1e-3);
	expect(
		near(result.cameraPosition, [6, -8, -3]),
		`camera position is ${JSON.stringify(result.cameraPosition)}`,
	).toBe(true);
	expect(
		near(result.cameraTarget, [0, 0, 0]),
		`camera target is ${JSON.stringify(result.cameraTarget)}`,
	).toBe(true);
	expect(result.perspective, "the view is not perspective").toBe(true);
	expect(result.line.hidden, "the anchor on the lines is hidden").toBe(false);
	expect(result.lineDisplay, "the element of the anchor on the lines").toBe(
		"shown",
	);
	expect(result.behind.hidden, "the anchor behind the box is visible").toBe(
		true,
	);
	expect(
		result.behindDisplay,
		"the element of the anchor behind the box",
	).toBe("none");
});
