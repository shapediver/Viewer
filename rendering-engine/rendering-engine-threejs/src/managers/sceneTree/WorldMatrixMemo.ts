import {type ITreeNode} from "@shapediver/viewer.shared.node-tree";
import {mat4} from "gl-matrix";

/**
 * The world matrices of the nodes in one scene pass (SS-10782), each made
 * once from its parent's: one multiply per node instead of one per ancestor.
 * The result is what `TreeNode.worldMatrix` gives: the ancestors contribute
 * their `nodeMatrix` (which leaves out "sdtf" transformations), the node
 * all of its own transformations.
 *
 * The matrices are shared: do not change them. The memo is valid while
 * nothing in the tree changes, so it is cleared at the start and at the end
 * of a pass.
 */
export class WorldMatrixMemo {
	/** The product of the `nodeMatrix` of a node and its ancestors. */
	private readonly _chains = new Map<ITreeNode, mat4>();
	private readonly _worlds = new Map<ITreeNode, mat4>();
	/** The nodes of `_chains` that had an "sdtf" transformation. */
	private readonly _sdtfNodes = new Set<ITreeNode>();

	/** The `nodeMatrix` of nodes the pass has read, for a later `chain`. */
	private readonly _nodeMatrices = new Map<ITreeNode, mat4>();

	public clear(): void {
		this._chains.clear();
		this._worlds.clear();
		this._sdtfNodes.clear();
		this._nodeMatrices.clear();
	}

	/**
	 * Keeps the `nodeMatrix` that the pass read for the node. Nothing is
	 * multiplied until a world matrix of the node or below is asked for.
	 */
	public keepNodeMatrix(node: ITreeNode, nodeMatrix: mat4): void {
		this._nodeMatrices.set(node, nodeMatrix);
	}

	/**
	 * The world matrix of the node, as `TreeNode.worldMatrix`.
	 */
	public world(node: ITreeNode): mat4 {
		const chain = this.chain(node);
		// Without an "sdtf" transformation the world matrix is the chain.
		if (!this._sdtfNodes.has(node)) return chain;
		let world = this._worlds.get(node);
		if (world) return world;
		const transformations = node.transformations;
		const own: mat4 = transformations.length
			? new Float32Array(transformations[0].matrix as ArrayLike<number>)
			: mat4.create();
		for (let i = 1, len = transformations.length; i < len; i++)
			mat4.multiply(own, own, transformations[i].matrix);
		const parent = node.parent;
		world = parent ? mat4.multiply(own, this.chain(parent), own) : own;
		this._worlds.set(node, world);
		return world;
	}

	/**
	 * The product of the `nodeMatrix` of the node and its ancestors.
	 * `nodeMatrix`: the node's `nodeMatrix`, when the caller has read it.
	 */
	public chain(node: ITreeNode, nodeMatrix?: mat4): mat4 {
		let chain = this._chains.get(node);
		if (chain) return chain;
		const transformations = node.transformations;
		for (let i = 0, len = transformations.length; i < len; i++)
			if (transformations[i].id === "sdtf") {
				this._sdtfNodes.add(node);
				break;
			}
		const parent = node.parent;
		if (parent && transformations.length === 0) {
			// The identity times the parents' product.
			chain = this.chain(parent);
		} else {
			nodeMatrix ??= this._nodeMatrices.get(node) ?? node.nodeMatrix;
			chain = parent
				? mat4.multiply(
						new Float32Array(16),
						this.chain(parent),
						nodeMatrix,
					)
				: nodeMatrix;
		}
		this._chains.set(node, chain);
		return chain;
	}
}
