import {PRIMITIVE_MODE} from "@shapediver/viewer.shared.types";
import {AttributeData, GeometryData, PrimitiveData} from "../src";

/**
 * SS-10683: lines and points do not cast shadows by default, triangles do.
 * An explicit value and a clone keep what they were given.
 */

const primitive = () =>
	new PrimitiveData({
		POSITION: new AttributeData(
			new Float32Array([0, 0, 0, 1, 0, 0]),
			3,
			12,
			0,
			2,
			false,
			6,
		),
	});

describe("GeometryData.castShadow - SS-10683", () => {
	test.each([
		[PRIMITIVE_MODE.TRIANGLES, true],
		[PRIMITIVE_MODE.TRIANGLE_STRIP, true],
		[PRIMITIVE_MODE.TRIANGLE_FAN, true],
		[PRIMITIVE_MODE.LINES, false],
		[PRIMITIVE_MODE.LINE_LOOP, false],
		[PRIMITIVE_MODE.LINE_STRIP, false],
		[PRIMITIVE_MODE.POINTS, false],
	])("mode %s casts: %s", (mode, expected) => {
		expect(new GeometryData(primitive(), mode).castShadow).toBe(expected);
	});

	test("an explicit value wins, and a clone keeps it", () => {
		const line = new GeometryData(
			primitive(),
			PRIMITIVE_MODE.LINES,
			null,
			[],
			null,
			true,
		);
		expect(line.castShadow).toBe(true);
		expect((line.clone() as GeometryData).castShadow).toBe(true);
		const mesh = new GeometryData(primitive());
		mesh.castShadow = false;
		expect((mesh.clone() as GeometryData).castShadow).toBe(false);
	});
});
