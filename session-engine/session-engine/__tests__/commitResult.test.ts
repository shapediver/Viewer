import {ResBase, ResOutput} from "@shapediver/sdk.geometry-api-sdk-v2";
import {
	currentSerial,
	markTreeRead,
	TreeNode,
} from "@shapediver/viewer.shared.node-tree";

import {commitResult} from "../src/implementation/commitResult";
import {SessionData} from "../src/implementation/SessionData";
import {SessionOutputData} from "../src/implementation/SessionOutputData";
import {SessionTreeNode} from "../src/implementation/SessionTreeNode";

/**
 * SS-10633: a result replaces the outputs that changed in the session node
 * that stays in the scene tree.
 */

const outputNode = (id: string, version: string) => {
	const node = new SessionTreeNode(id);
	node.data.push(
		new SessionOutputData({id, version} as unknown as ResOutput),
	);
	node.addChild(new TreeNode(id + "-geometry"));
	return node;
};

const setup = (outputIds: string[]) => {
	const root = new TreeNode("root");
	const session = new SessionTreeNode("session");
	root.addChild(session);
	const oldData = new SessionData({} as ResBase);
	session.addData(oldData);
	const outputs: {[id: string]: SessionTreeNode} = {};
	for (const id of outputIds) {
		outputs[id] = outputNode(id, "v1");
		session.addChild(outputs[id]);
	}
	// a viewport read the tree
	markTreeRead();
	return {root, session, oldData, outputs};
};

describe("commitResult (SS-10633)", () => {
	test("replaces only the output that changed, at the same index", () => {
		const {session, oldData, outputs} = setup(["a", "b", "c"]);
		const next = outputNode("b", "v2");
		const sessionData = new SessionData({} as ResBase);
		const id = session.id;
		const versions = [...session.children].map((c) => c.version);

		const detached = commitResult(
			session,
			{a: outputs.a, b: next, c: outputs.c},
			sessionData,
		);

		expect(session.id).toBe(id);
		expect(session.children).toEqual([outputs.a, next, outputs.c]);
		expect(next.parent).toBe(session);
		// the unchanged outputs keep their node and version
		expect(outputs.a.version).toBe(versions[0]);
		expect(outputs.c.version).toBe(versions[2]);
		// the detached node holds what was replaced
		expect(detached).not.toBe(session);
		expect(detached.children).toEqual([outputs.b]);
		expect(outputs.b.parent).toBe(detached);
		expect(detached.data).toEqual([oldData]);
		expect(session.data).toEqual([sessionData]);
	});

	test("books one structure change and gives no version", () => {
		const {session, outputs} = setup(["a", "b"]);
		const before = currentSerial();
		const version = session.version;

		commitResult(
			session,
			{a: outputs.a, b: outputNode("b", "v2")},
			new SessionData({} as ResBase),
		);

		expect(session.version).toBe(version);
		expect(session.changeSerials.structure).toBeGreaterThan(before);
		// the data swap is not drawn: it changes no kind
		expect(session.changeSerials.geometry).toBeLessThanOrEqual(before);
		// the caller versions: the session node and the root
		const start = currentSerial();
		session.updateVersion(true, false);
		expect(currentSerial() - start).toBe(2);
	});

	test("with the placed nodes known, unchanged outputs are not read", () => {
		const {session, outputs} = setup(["a", "b", "c"]);
		const next = outputNode("b", "v2");
		let reads = 0;
		for (const id of ["a", "c"]) {
			const node = outputs[id];
			const original = Object.getOwnPropertyDescriptor(
				Object.getPrototypeOf(Object.getPrototypeOf(node)),
				"data",
			)!;
			Object.defineProperty(node, "data", {
				get() {
					reads++;
					return original.get!.call(this);
				},
			});
		}

		const detached = commitResult(
			session,
			{a: outputs.a, b: next, c: outputs.c},
			new SessionData({} as ResBase),
			outputs,
		);

		expect(session.children).toEqual([outputs.a, next, outputs.c]);
		expect(detached.children).toEqual([outputs.b]);
		expect(reads).toBe(0);
	});

	test("leaves nodes of other code untouched", () => {
		const {session, outputs} = setup(["a", "b"]);
		const instance = new TreeNode("instance");
		session.addChild(instance);

		commitResult(
			session,
			{a: outputs.a, b: outputNode("b", "v2")},
			new SessionData({} as ResBase),
		);

		expect(session.children).toContain(instance);
		expect(session.children.length).toBe(3);
		expect(instance.parent).toBe(session);
	});

	test("adds a new output and removes one that left the model", () => {
		const {session, outputs} = setup(["a", "b"]);
		const added = outputNode("c", "v1");

		const detached = commitResult(
			session,
			{a: outputs.a, c: added},
			new SessionData({} as ResBase),
		);

		expect(session.children).toEqual([outputs.a, added]);
		expect(detached.children).toEqual([outputs.b]);
	});

	test("nothing changed: no child is touched, the data is swapped", () => {
		const {session, outputs} = setup(["a"]);
		const before = currentSerial();

		const detached = commitResult(
			session,
			{a: outputs.a},
			new SessionData({} as ResBase),
		);

		expect(session.children).toEqual([outputs.a]);
		expect(detached.children).toEqual([]);
		expect(detached.data.length).toBe(1);
		// no structure change
		expect(session.changeSerials.structure).toBeLessThanOrEqual(before);
	});
});
