import {IRectangleTransformParameterPropsJsonSchema} from "../src/interfaces/parameter/IInteractionParameterSettings";

describe("IRectangleTransformParameterPropsJsonSchema", () => {
	const parse = (props: unknown) =>
		IRectangleTransformParameterPropsJsonSchema.safeParse(props);

	it("accepts handles.shrinkBelow and rotation.minHandleDistance", () => {
		const result = parse({
			handles: {shrinkBelow: 60},
			rotation: {minHandleDistance: 30},
		});
		expect(result.success).toBe(true);
		if (result.success) {
			expect(result.data.handles?.shrinkBelow).toBe(60);
			expect(result.data.rotation?.minHandleDistance).toBe(30);
		}
	});

	it("accepts null and a missing value", () => {
		expect(parse({handles: null, rotation: null}).success).toBe(true);
		expect(
			parse({
				handles: {shrinkBelow: null},
				rotation: {minHandleDistance: null},
			}).success,
		).toBe(true);
		expect(parse({handles: {}, rotation: {}}).success).toBe(true);
	});

	it("rejects a value of the wrong type", () => {
		expect(parse({handles: {shrinkBelow: "60"}}).success).toBe(false);
		expect(parse({rotation: {minHandleDistance: "30"}}).success).toBe(
			false,
		);
	});
});
