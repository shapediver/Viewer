import {
	type IIntersectionDefinition,
	type IIntersectionFilter,
	type IRayTracingIntersection,
} from "@shapediver/viewer.shared.types";

/**
 * The hits of a scene query without filters, reduced to what a query with
 * the filters would have returned: a node takes part if one filter takes
 * it, and a hit is kept if one filter takes its node and geometry data
 * (the order of the hits stays).
 */
export function filterHits(
	hits: IIntersectionDefinition[],
	filters: IIntersectionFilter[],
): IIntersectionDefinition[] {
	return hits.filter(
		(hit) =>
			filters.some((f) => f(hit.node)) &&
			filters.some((f) =>
				f(hit.node, (hit as IRayTracingIntersection).geometryData),
			),
	);
}
