import {expect} from "@playwright/test";
import {open, test} from "./harness";

/**
 * SS-10648: static batching without a per-index copy.
 * - A few large meshes (the comparison model large-meshes: 4 terrain meshes
 *   of 500,000 triangles) stay individual meshes. No batch, so the draw uses
 *   the plain program, and the load copies no index.
 * - Where a batch stays, its index is written with one typed-array copy,
 *   not with `BufferAttribute.getX` / `setX` per index.
 * Counted: calls of `getX` and `setX` while the scene is built, batches in
 * the scene, draw calls of the first frame.
 */
test("SS-10648 few large meshes stay meshes and batches copy typed arrays", async ({
	page,
}) => {
	await open(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});

		const addGrid = (
			name: string,
			size: number,
			x: number,
			material: any,
		) => {
			const positions = new Float32Array(size * size * 3);
			for (let i = 0; i < size * size; i++) {
				positions[i * 3] = x + (i % size) / size;
				positions[i * 3 + 1] = Math.floor(i / size) / size;
				positions[i * 3 + 2] = 0.05 * Math.sin(i * 0.37);
			}
			const indices = new Uint32Array((size - 1) * (size - 1) * 6);
			let o = 0;
			for (let r = 0; r < size - 1; r++)
				for (let c = 0; c < size - 1; c++) {
					const a = r * size + c;
					indices.set(
						[a, a + 1, a + size, a + 1, a + size + 1, a + size],
						o,
					);
					o += 6;
				}
			const geometry = new SDV.GeometryData(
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
						4,
						0,
						4,
						false,
						indices.length,
					),
				),
				SDV.PRIMITIVE_MODE.TRIANGLES,
			);
			geometry.material = material;
			const node = new SDV.TreeNode(name);
			node.addData(geometry);
			SDV.sceneTree.root.addChild(node);
			return node;
		};
		const convertedOf = (node: any) =>
			node.data[0].convertedObject[perf.viewport.id];

		// A mesh with a material of its own gives the page a BufferAttribute
		// prototype to count on, before anything is batched.
		const probeMaterial = new SDV.MaterialStandardData({
			color: "#aaaaaa",
			roughness: 0.2,
		});
		const probeNode = addGrid("probe", 4, 5, probeMaterial);
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.nextFrame();
		let proto = Object.getPrototypeOf(
			convertedOf(probeNode).geometry.index,
		);
		while (proto && !Object.prototype.hasOwnProperty.call(proto, "getX"))
			proto = Object.getPrototypeOf(proto);
		const counts = {getX: 0, setX: 0};
		for (const name of ["getX", "setX"] as const) {
			const original = proto[name];
			proto[name] = function (this: unknown, ...args: any[]) {
				counts[name]++;
				return original.apply(this, args);
			};
		}

		// Four large meshes, one material.
		const large = new SDV.MaterialStandardData({
			color: "#66cc88",
			roughness: 0.5,
		});
		const largeNodes = [0, 1, 2, 3].map((i) =>
			addGrid(`large${i}`, 200, i * 2, large),
		);
		counts.getX = 0;
		counts.setX = 0;
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		await perf.nextFrame();
		const largeCounts = {...counts};
		// Texture reads per vertex of the programs that draw: the batch
		// `texelFetch` calls in the vertex shader of every program that has USE_BATCHING
		// (batch index 1, matrix 4, color 1), the orbit counter of SS-10681.
		const gl = perf.gl;
		let batchedPrograms = 0;
		let textureReads = 0;
		for (const program of perf.renderer.info.programs) {
			const source = gl.getShaderSource(program.vertexShader) ?? "";
			if (!source.includes("#define USE_BATCHING")) continue;
			batchedPrograms++;
			const color = source.includes("#define USE_BATCHING_COLOR");
			const reads = [
				...source.matchAll(/texelFetch\(\s*(batching\w*Texture)/g),
			].filter((match) => color || match[1] !== "batchingColorTexture");
			textureReads = Math.max(textureReads, reads.length);
		}
		const largeBatched = largeNodes.map(
			(node: any) => !!convertedOf(node).userData.batchedMesh,
		);

		// Sixteen small meshes, another material: one batch.
		const small = new SDV.MaterialStandardData({
			color: "#cc6688",
			roughness: 0.8,
		});
		counts.getX = 0;
		counts.setX = 0;
		const smallNodes = [...Array(16).keys()].map((i) =>
			addGrid(`small${i}`, 6, 10 + i * 2, small),
		);
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		await perf.nextFrame();
		return {
			largeCounts,
			largeBatched,
			batchedPrograms,
			textureReads,
			smallBatched: smallNodes.map(
				(node: any) => !!convertedOf(node).userData.batchedMesh,
			),
			smallCounts: {...counts},
		};
	});
	const text = JSON.stringify(result);
	// Today: 4 x 237,000 = 948,000 of each (two batches of two meshes).
	expect(result.largeCounts.getX, text).toBeLessThan(10_000);
	expect(result.largeCounts.setX, text).toBeLessThan(10_000);
	expect(result.largeBatched, text).toEqual([false, false, false, false]);
	// The batched program is not compiled, so no vertex reads a batch texture
	// (today 6 per vertex).
	expect(result.batchedPrograms, text).toBe(0);
	expect(result.textureReads, text).toBe(0);
	// The small meshes keep their batch, and write it without per-index calls.
	expect(result.smallBatched.every(Boolean), text).toBe(true);
	expect(result.smallCounts.setX, text).toBeLessThan(1_000);
});
