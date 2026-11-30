import {type ITreeNode} from "@shapediver/viewer.shared.node-tree";

import {type ISessionTreeNode} from "../interfaces/ISessionTreeNode";
import {SessionData} from "./SessionData";
import {SessionOutputData} from "./SessionOutputData";
import {SessionTreeNode} from "./SessionTreeNode";

/**
 * Whether a child of the session node is the node of an output, in contrast
 * to nodes that other code put there (e.g. App Builder instances).
 */
export function isOutputNode(node: ITreeNode): boolean {
	return node.data.some((d) => d instanceof SessionOutputData);
}

/**
 * Puts the result of a computation into the session node that stays in the
 * scene tree: of each output whose node changed, the old node is replaced by
 * the new one at the same index, and the session data is swapped. Output
 * nodes that did not change, and nodes of other code, are not touched and not
 * read. The caller gives the session node its new version.
 *
 * @param node the session node to update
 * @param outputNodes the output nodes of the result by output id
 * @param sessionData the session data of the result
 * @param placed the output nodes the last result put into `node`, by output
 * id. A node that is not a child of `node` is looked up by name and data.
 * @returns a detached session node with what was replaced: the old output
 * nodes and the old session data
 */
export function commitResult(
	node: SessionTreeNode,
	outputNodes: {[outputId: string]: ISessionTreeNode},
	sessionData: SessionData,
	placed?: {[outputId: string]: ITreeNode},
): SessionTreeNode {
	const detached = new SessionTreeNode(node.name);

	// The output nodes of the children, found by name and data: only when
	// the last result is not known.
	let scanned: Map<string, ITreeNode> | undefined;
	const scan = () => {
		if (!scanned) {
			scanned = new Map();
			for (const child of node.children)
				if (isOutputNode(child) && !scanned.has(child.name))
					scanned.set(child.name, child);
		}
		return scanned;
	};
	const current = (outputId: string): ITreeNode | undefined => {
		const known = placed?.[outputId];
		return known && known.parent === node ? known : scan().get(outputId);
	};

	// the outputs that are not part of the result anymore
	const previousIds = placed
		? Object.keys(placed).filter((id) => placed[id].parent === node)
		: [...scan().keys()];
	for (const outputId of previousIds) {
		if (outputNodes[outputId]) continue;
		const child = current(outputId);
		if (!child) continue;
		node.removeChild(child);
		detached.addChild(child);
	}

	for (const outputId in outputNodes) {
		const newNode = outputNodes[outputId];
		const oldNode = current(outputId);
		if (oldNode === newNode) continue;
		if (oldNode && node.replaceChild(oldNode, newNode))
			detached.addChild(oldNode);
		else node.addChild(newNode);
	}

	// swap the session data
	const oldData = node.data.filter((d) => d instanceof SessionData);
	if (oldData.length > 0) {
		node.removeData(oldData);
		detached.addData(oldData);
	}
	node.addData(sessionData);

	return detached;
}
