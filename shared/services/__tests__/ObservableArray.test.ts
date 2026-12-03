import {ObservableArray} from "../src/utilities/ObservableArray";

describe("ObservableArray", () => {
	it("reads like an array", () => {
		const array = new ObservableArray({initialData: [1, 2, 3]});
		const view = array.value;
		expect(view.length).toBe(3);
		expect(view[1]).toBe(2);
		expect(view.find((v) => v > 1)).toBe(2);
		expect([...view]).toEqual([1, 2, 3]);
		expect(Array.isArray(view)).toBe(true);
	});

	it("notifies on push, pop and setData", () => {
		const changes: number[][] = [];
		const array = new ObservableArray<number>({
			onChanged: (data) => changes.push([...data]),
		});
		array.value.push(1, 2);
		array.value.pop();
		array.setData([5]);
		expect(changes).toEqual([[1, 2], [1], [5]]);
	});

	it.each(["splice", "shift", "unshift", "sort", "reverse"])(
		"blocks %s",
		(method) => {
			const view = new ObservableArray({initialData: [2, 1]})
				.value as unknown as {
				[key: string]: unknown;
			};
			expect(() => (view[method] as () => void)()).toThrow(
				`${method} not allowed`,
			);
		},
	);

	it("blocks direct assignment", () => {
		const view = new ObservableArray({initialData: [1]}).value;
		expect(() => {
			view[0] = 2;
		}).toThrow("Direct assignment is not allowed.");
	});
});
