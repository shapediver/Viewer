import {TreeNode} from "@shapediver/viewer.shared.node-tree";
import {type ITreeNode} from "@shapediver/viewer.shared.types";

/**
 * Attaches the data of an sdTF tree onto the nodes of the glTF trees of an
 * output, in place.
 *
 * Every argument is a `transformation` wrapper of `DataEngine.loadContent`.
 * The sdTF root's data (the overview) goes onto the first scene node of the
 * first glTF wrapper that has a scene only, so it is not counted once per
 * instance. Each sdTF chunk is matched by name to
 * the children of every scene of every glTF wrapper and attached wherever it
 * matches; only when it matches nowhere, a new node is created below every
 * scene of the first glTF wrapper that has scenes. Below the chunk, sdTF nodes are matched to
 * glTF nodes by name, recursively: the first child with that name wins, its data
 * is added after the existing data, and an sdTF node without a counterpart
 * becomes a new node (with `originalName`). With several instances the item data
 * is added to every instance. The sdTF nodes themselves are not
 * reused, and the data items drop their link to them.
 *
 * @param gltfWrappers the glTF wrappers of the output, changed in place
 * @param sdtfContent the sdTF wrapper, read only
 */
export const attachSdtf = (
	gltfWrappers: ITreeNode[],
	sdtfContent: ITreeNode,
): void => {
	if (gltfWrappers.length === 0) return;

	// name -> first child, per glTF node, built once and only when needed
	const lookups = new WeakMap<ITreeNode, Map<string, ITreeNode>>();
	const lookup = (gltfNode: ITreeNode): Map<string, ITreeNode> => {
		let byName = lookups.get(gltfNode);
		if (!byName) {
			byName = new Map();
			const gltfChildren = gltfNode.children;
			for (let i = 0; i < gltfChildren.length; i++) {
				const name = gltfChildren[i].name;
				if (!byName.has(name)) byName.set(name, gltfChildren[i]);
			}
			lookups.set(gltfNode, byName);
		}
		return byName;
	};

	const addData = (gltfNode: ITreeNode, sdtfNode: ITreeNode) => {
		const data = sdtfNode.data;
		if (data.length === 0) return;
		gltfNode.data.push(...data);
		// the item keeps a closure of the sdTF node, which keeps its tree alive
		for (let i = 0; i < data.length; i++)
			delete data[i].parentsUpdateVersions[sdtfNode.id];
	};

	const childFor = (gltfNode: ITreeNode, sdtfChild: ITreeNode): ITreeNode => {
		const byName = lookup(gltfNode);
		const name = sdtfChild.name;
		let target = byName.get(name);
		if (!target) {
			const created = new TreeNode(name);
			created.originalName = sdtfChild.originalName || name;
			gltfNode.addChild(created);
			target = created;
			byName.set(name, target);
		}
		return target;
	};

	const attach = (gltfNode: ITreeNode, sdtfNode: ITreeNode) => {
		addData(gltfNode, sdtfNode);
		const sdtfChildren = sdtfNode.children;
		for (let i = 0; i < sdtfChildren.length; i++)
			attach(childFor(gltfNode, sdtfChildren[i]), sdtfChildren[i]);
	};

	const firstScenes =
		gltfWrappers.find((w) => w.children.length > 0)?.children ?? [];
	// An sdTF content with `transformations` (several sdTF roots) is not
	// expected; if it happens, every root is attached to every scene.
	const sdtfRoots = sdtfContent.children;
	for (const sdtfRoot of sdtfRoots) {
		if (firstScenes.length > 0) addData(firstScenes[0], sdtfRoot);

		for (const chunk of sdtfRoot.children) {
			const name = chunk.name;
			let matched = false;
			for (const wrapper of gltfWrappers) {
				for (const scene of wrapper.children) {
					const target = lookup(scene).get(name);
					if (!target) continue;
					matched = true;
					attach(target, chunk);
				}
			}
			if (matched) continue;
			for (const scene of firstScenes)
				attach(childFor(scene, chunk), chunk);
		}
	}
};
