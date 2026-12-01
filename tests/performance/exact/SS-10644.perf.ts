import {expect} from "@playwright/test";
import {open, test} from "./harness";

/**
 * SS-10644: a highlight colours the occurrence under the hovered node only.
 * One glTF mesh used by three nodes is one GeometryData in three tree nodes.
 * The effect used to sit on the GeometryData alone, so every node that
 * shares it wore the highlight material.
 * Counted: meshes drawn with the effect material after one highlight (1, not
 * 3), after a scene update (still 1), and after the effect is removed (0).
 */
test("SS-10644 a highlight colours only the node it was applied to", async ({
	page,
}) => {
	await open(page);
	const result = await page.evaluate(async () => {
		const perf = (window as any).__perf;
		const SDV = (window as any).SDV;
		await perf.create({shadows: false});

		const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
		const indices = new Uint32Array([0, 1, 2]);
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
		geometry.material = new SDV.MaterialStandardData({color: "#aaaaaa"});
		// The same GeometryData under three nodes.
		const nodes = [0, 1, 2].map((i) => {
			const node = new SDV.TreeNode(`shared${i}`);
			node.addData(geometry);
			SDV.sceneTree.root.addChild(node);
			return node;
		});
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		perf.viewport.show = true;
		await perf.nextFrame();

		const effect = new SDV.MaterialStandardData({color: "#ff0000"});
		const withEffect = () => {
			let count = 0;
			const owners: number[] = [];
			perf.viewport.threeJsCoreObjects.scene.traverse((object: any) => {
				if (!object.isMesh || !object.visible) return;
				const materials = Array.isArray(object.material)
					? object.material
					: [object.material];
				if (
					!materials.some((m: any) => m?.userData?.SDid === effect.id)
				)
					return;
				count++;
				const index = nodes.findIndex(
					(n: any) =>
						n.convertedObject[perf.viewport.id] === object.parent,
				);
				owners.push(index);
			});
			return {count, owners};
		};

		const before = withEffect();
		// What the interaction does for a hover of the middle node.
		geometry.effectMaterials.push({
			material: effect,
			token: "hover",
			nodeId: nodes[1].id,
			node: nodes[1],
		});
		perf.viewport.updateGeometryData(geometry, nodes[1]);
		await perf.nextFrame();
		const hovered = withEffect();

		// A scene update converts nothing new, and keeps the highlight.
		SDV.sceneTree.root.updateVersion();
		perf.viewport.update();
		await perf.nextFrame();
		const afterUpdate = withEffect();

		// An update without a node keeps the highlight of that node.
		perf.viewport.updateGeometryData(geometry);
		await perf.nextFrame();
		const afterGeneral = withEffect();

		geometry.effectMaterials.pop();
		perf.viewport.updateGeometryData(geometry, nodes[1]);
		await perf.nextFrame();
		const removed = withEffect();

		// An entry without a node applies to every occurrence, as before.
		geometry.effectMaterials.push({material: effect, token: "all"});
		perf.viewport.updateGeometryData(geometry);
		await perf.nextFrame();
		const forAll = withEffect();
		return {before, hovered, afterUpdate, afterGeneral, removed, forAll};
	});
	const text = JSON.stringify(result);
	expect(result.before.count, text).toBe(0);
	// Today: 3 (every node that shares the mesh).
	expect(result.hovered.count, text).toBe(1);
	expect(result.afterUpdate.count, text).toBe(1);
	expect(result.afterGeneral.count, text).toBe(1);
	expect(result.removed.count, text).toBe(0);
	expect(result.forAll.count, text).toBe(3);
});
