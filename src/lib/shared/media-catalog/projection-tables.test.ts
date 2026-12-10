import { describe, expect, test } from "bun:test";
import { canonicalJson } from "./canonical";
import { expandRows, type Tabulated, tabulate } from "./projection-tables";

/** Rows through the file and back: the bytes `catalog:derive` writes, parsed and expanded. */
const roundTrip = (rows: object[], options: Parameters<typeof tabulate>[1]) =>
	expandRows(JSON.parse(canonicalJson(tabulate(rows, options))) as Tabulated);
/** `toStrictEqual` ignores property order, so every round trip also compares the JSON text. */
const expectSame = (actual: unknown, expected: unknown) => {
	expect(actual).toStrictEqual(expected);
	expect(JSON.stringify(actual)).toBe(JSON.stringify(expected));
};

const key = (model: string, operation = "text-to-video") => ({
	model,
	operation,
	provider: "poyo",
	route: "POST /api/generate/submit",
});

describe("expandRows", () => {
	test("a whole value resolves by index and an array by the index of each item", () => {
		const tabulated: Tabulated = {
			rows: [
				{ fields: [1, 0], prompt: 0 },
				{ fields: [0], prompt: 0 },
			],
			tables: { fields: [{ wire: "a" }, { wire: "b" }], prompt: [{ maxChars: 500 }] },
		};
		expectSame(expandRows(tabulated), [
			{ fields: [{ wire: "b" }, { wire: "a" }], prompt: { maxChars: 500 } },
			{ fields: [{ wire: "a" }], prompt: { maxChars: 500 } },
		]);
	});

	test("a shared object is extended by each row's fields, in code-unit order", () => {
		const tabulated: Tabulated = {
			rows: [
				{ key: { model: "m", operation: "o" } },
				{ key: { model: "n", operation: "o", provider: "x" } },
			],
			shared: { key: { provider: "poyo", route: "POST /api/generate/submit" } },
		};
		const [first, second] = expandRows<{ key: object }>(tabulated);
		expectSame(first, { key: key("m", "o") });
		expect(JSON.stringify(first.key)).toBe(
			'{"model":"m","operation":"o","provider":"poyo","route":"POST /api/generate/submit"}',
		);
		expectSame(second, {
			key: { model: "n", operation: "o", provider: "x", route: "POST /api/generate/submit" },
		});
	});

	test("properties come back in code-unit order, a shared default restored and an absent one absent", () => {
		const tabulated: Tabulated = {
			rows: [
				{ z: 1, a: 2 },
				{ a: 3, combinations: [["x"]] },
			],
			shared: { combinations: [] },
		};
		const rows = expandRows<object>(tabulated);
		expect(rows.map((row) => Object.keys(row))).toEqual([
			["a", "combinations", "z"],
			["a", "combinations"],
		]);
		expectSame(rows, [
			{ a: 2, combinations: [], z: 1 },
			{ a: 3, combinations: [["x"]] },
		]);
		expect("z" in rows[1]).toBe(false);
	});

	test("a value copied from shared and a nested property never resolve through a table", () => {
		const tabulated: Tabulated = {
			rows: [{ cells: { fields: [0] }, model: "m" }],
			shared: { fields: [0] },
			tables: { fields: [{ wire: "a" }] },
		};
		expectSame(expandRows(tabulated), [{ cells: { fields: [0] }, fields: [0], model: "m" }]);
	});
});

describe("tabulate", () => {
	test("column tables preserve shared field entries and canonical property order", () => {
		const fields = [
			{ kind: "integer", max: 10, wire: "duration" },
			{ kind: "enum", values: ["1:1", "4:3"], wire: "size" },
		];
		const rows = [{ fields }, { fields: [fields[1]] }];
		const table = tabulate(rows, { columns: true, columnTables: { fields: ["kind", "wire"] } });
		expect(table.columnTables?.fields.rows).toHaveLength(2);
		const expanded = expandRows<(typeof rows)[number]>(table);
		expectSame(expanded, rows);
		expect(expanded[0].fields[1]).toBe(expanded[1].fields[0]);
	});

	const rows = [
		{
			cells: { fields: ["aspect_ratio"], offered: [{ aspect_ratio: "16:9" }] },
			combinations: [],
			fields: [{ wire: "duration" }, { wire: "seed" }],
			key: key("a"),
			prompt: { maxChars: 500 },
		},
		{
			combinations: [{ when: { duration: 5 } }],
			fields: [{ wire: "seed" }],
			key: key("b"),
			prompt: { maxChars: 2000 },
		},
		{
			cells: { fields: ["aspect_ratio"], offered: [{ aspect_ratio: "16:9" }] },
			combinations: [],
			fields: [{ wire: "duration" }],
			key: key("c"),
			prompt: { maxChars: 500 },
		},
	];
	const options = {
		shared: { combinations: [], key: { provider: "poyo", route: "POST /api/generate/submit" } },
		tables: ["cells", "fields", "prompt"],
	};

	test("tables are in order of first use, and shared defaults are left out", () => {
		expect(tabulate(rows, options)).toStrictEqual({
			rows: [
				{ cells: 0, fields: [0, 1], key: { model: "a", operation: "text-to-video" }, prompt: 0 },
				{
					combinations: [{ when: { duration: 5 } }],
					fields: [1],
					key: { model: "b", operation: "text-to-video" },
					prompt: 1,
				},
				{ cells: 0, fields: [0], key: { model: "c", operation: "text-to-video" }, prompt: 0 },
			],
			shared: options.shared,
			tables: {
				cells: [rows[0].cells],
				fields: [{ wire: "duration" }, { wire: "seed" }],
				prompt: [{ maxChars: 500 }, { maxChars: 2000 }],
			},
		});
		// Two runs write the same bytes.
		expect(canonicalJson(tabulate(rows, options))).toBe(canonicalJson(tabulate(rows, options)));
	});

	test("expanding the tabulated rows gives them back, values and order", () => {
		expectSame(roundTrip(rows, options), rows);
		expectSame(expandRows(tabulate(rows, options)), rows);
	});

	test("an empty shared and empty tables are left out", () => {
		expect(tabulate([{ a: 1 }], {})).toStrictEqual({ rows: [{ a: 1 }] });
		expect(tabulate([{ a: 1 }], { tables: ["b"] })).toStrictEqual({ rows: [{ a: 1 }] });
	});

	test("it throws on any row the reader could not restore exactly", () => {
		// One home per property, with or without rows.
		expect(() => tabulate(rows, { shared: { prompt: {} }, tables: ["prompt"] })).toThrow(
			"prompt is both shared and tabled.",
		);
		expect(() => tabulate([], { shared: { prompt: {} }, tables: ["prompt"] })).toThrow(
			"prompt is both shared and tabled.",
		);
		// A row without a shared property would gain it.
		expect(() => tabulate([{ a: 1 }], { shared: { b: 1 } })).toThrow("rows[0] has no shared b.");
		// A shared object extends only an object that has all its fields.
		expect(() => tabulate([{ key: "m" }], { shared: { key: { provider: "poyo" } } })).toThrow(
			"rows[0].key lacks a field of the shared key.",
		);
		expect(() => tabulate([{ key: null }], { shared: { key: { provider: "poyo" } } })).toThrow(
			"rows[0].key lacks a field of the shared key.",
		);
		expect(() =>
			tabulate([{ key: { model: "m" } }], { shared: { key: { provider: "poyo" } } }),
		).toThrow("rows[0].key lacks a field of the shared key.");
		// `canonicalJson` drops `undefined`, at any depth.
		expect(() => tabulate([{ a: undefined }])).toThrow("rows[0].a is undefined.");
		expect(() => tabulate([{ a: [{ b: undefined }] }], { tables: ["a"] })).toThrow(
			"rows[0].a[0].b is undefined.",
		);
		expect(() =>
			tabulate([{ key: { provider: "poyo" } }], {
				shared: { key: { provider: "poyo", route: undefined } },
			}),
		).toThrow("shared.key.route is undefined.");
		// JavaScript orders integer-like keys first, at any depth.
		expect(() => tabulate([{ a: { b: { "10": 1 } } }])).toThrow(
			"rows[0].a.b has the integer-like key 10.",
		);
		expect(() => tabulate([{ a: 1 }], { shared: { "0": 1 } })).toThrow(
			"shared has the integer-like key 0.",
		);
		// An assigned `__proto__` key sets the prototype instead, at any depth.
		expect(() => tabulate([JSON.parse('{"a":{"__proto__":{"b":1}}}')])).toThrow(
			"rows[0].a has the key __proto__.",
		);
		expect(() => tabulate([JSON.parse('{"__proto__":1}')])).toThrow(
			"rows[0] has the key __proto__.",
		);
		expect(() => tabulate([{ a: 1 }], { shared: JSON.parse('{"__proto__":{}}') })).toThrow(
			"shared has the key __proto__.",
		);
		// Keys that only look numeric are fine.
		expect(() => tabulate([{ "01": 1, "1.5": 2, "-1": 3 }])).not.toThrow();
	});
});

describe("columns", () => {
	const rows = [
		{
			combinations: [],
			fields: [{ wire: "duration" }, { wire: "seed" }],
			key: key("a"),
			prompt: { maxChars: 500 },
		},
		{
			combinations: [{ when: { duration: 5 } }],
			fields: [{ wire: "seed" }],
			following: true,
			key: key("b", "first-frame-to-video"),
			prompt: { maxChars: 2000 },
		},
		{ combinations: [], fields: [], key: key("c"), prompt: { maxChars: 500 } },
	];
	const options = {
		shared: { combinations: [], key: { provider: "poyo", route: "POST /api/generate/submit" } },
		tables: ["fields", "key.operation", "prompt"],
		columns: true,
	};

	test("each row is an array of its columns, those more rows write first", () => {
		expect(tabulate(rows, options)).toStrictEqual({
			columns: ["fields", "key.model", "key.operation", "prompt", "combinations", "following"],
			rows: [
				[[0, 1], "a", 0, 0],
				[[1], "b", 1, 1, [{ when: { duration: 5 } }], true],
				[[], "c", 0, 0],
			],
			shared: options.shared,
			tables: {
				fields: [{ wire: "duration" }, { wire: "seed" }],
				"key.operation": ["text-to-video", "first-frame-to-video"],
				prompt: [{ maxChars: 500 }, { maxChars: 2000 }],
			},
		});
	});

	test("expanding the column rows gives them back, values and order", () => {
		expectSame(roundTrip(rows, options), rows);
		expectSame(roundTrip(rows, { ...options, tables: [] }), rows);
		expectSame(roundTrip(rows, { columns: true }), rows);
	});

	test("a null between columns is a property the row leaves out", () => {
		const tabulated: Tabulated = {
			columns: ["a", "b", "c"],
			rows: [
				[1, null, 3],
				[null, 2],
			],
		};
		expectSame(expandRows(tabulated), [{ a: 1, c: 3 }, { b: 2 }]);
	});

	test("it throws on a column row the reader could not restore exactly", () => {
		// A column reads null as absent, unless its table holds the null.
		expect(() => tabulate([{ a: null }], { columns: true })).toThrow(
			"rows[0].a is null, which a column reads as absent.",
		);
		expectSame(roundTrip([{ a: null }, { a: 1 }], { columns: true, tables: ["a"] }), [
			{ a: null },
			{ a: 1 },
		]);
		// A dotted column names a field of a shared object.
		expect(() => tabulate([{ "a.b": 1 }], { columns: true })).toThrow(
			"rows[0] has the key a.b, which a column reads as a field.",
		);
	});
});
