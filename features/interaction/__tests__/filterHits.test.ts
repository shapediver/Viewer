import {filterHits} from "../src/implementation/utils/filterHits";

type Node = {name: string};
const hit = (node: Node, geometryData?: string) =>
	({type: "RayTracingIntersection", node, geometryData}) as never;

/** What a query with the filters returned: node test, then geometry test. */
function reference(
	hits: any[],
	filters: ((node: any, geometryData?: any) => boolean)[],
) {
	return hits.filter((h) => {
		for (const f of filters)
			if (f(h.node))
				return filters.some((g) => g(h.node, h.geometryData));
		return false;
	});
}

describe("filterHits", () => {
	const a: Node = {name: "a"};
	const b: Node = {name: "b"};
	const c: Node = {name: "c"};
	const hits = [hit(a, "a1"), hit(b, "b1"), hit(a, "a2"), hit(c, "c1")];

	it("keeps the nodes one of the filters takes, in order", () => {
		const hover = (n: Node) => n === a;
		const select = (n: Node) => n === c;
		expect(filterHits(hits, [hover, select] as never)).toEqual(
			reference(hits, [hover, select]),
		);
		expect(
			filterHits(hits, [hover, select]).map((h: any) => h.node.name),
		).toEqual(["a", "a", "c"]);
	});

	it("takes the geometry data into account", () => {
		const onlyFirstGeometry = (n: Node, g?: unknown) =>
			n === a && (g === undefined || g === "a1");
		expect(filterHits(hits, [onlyFirstGeometry] as never)).toEqual(
			reference(hits, [onlyFirstGeometry]),
		);
		expect(filterHits(hits, [onlyFirstGeometry] as never)).toHaveLength(1);
	});

	it("gives nothing without a taking filter", () => {
		expect(filterHits(hits, [() => false])).toEqual([]);
		expect(filterHits(hits, [])).toEqual([]);
	});

	it("does not change the hits it is given", () => {
		const copy = [...hits];
		filterHits(hits, [() => true]);
		expect(hits).toEqual(copy);
	});
});
