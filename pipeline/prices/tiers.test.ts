import { expect, test } from "bun:test";
import { estimate } from "../../src/lib/core/estimate";
import type { JsonObject } from "../../src/lib/core/json";
import type { JsonSchema } from "../../src/lib/core/schema";
import type { Corrections } from "../source";
import { readTiers, tierPage, tierPrice } from "./tiers";

type Row = [labels: string, price: string, ...addOns: string[]];
type Entry = {
	id?: string;
	unit?: string;
	rows?: Row[];
	/** Price of a model without tiers. */
	flat?: string;
	prose?: string;
	notes?: string[];
	sale?: string;
};

const est = '<abbr class="est" data-tip="Estimated.">Est.</abbr>';
const cell = (price: string) => `<span class="pv">${price.replace("~", "")}</span>`;
const mark = (price: string) => (price.startsWith("~") ? est : "");

/** A model as the page writes it. A price that starts with `~` is an estimate. */
function model({ id = "demo", unit = "/s", rows = [], flat, prose, notes = [], sale }: Entry) {
	const lowest = flat ?? rows[0]?.[1] ?? "";
	const price = `<span class="pv">${lowest.replace("~", "")}<!-- --> <small>${unit}</small></span>${mark(lowest)}`;
	const badge = sale
		? `<span class="camp" data-tip="${sale}"><i aria-hidden="true"></i><span aria-hidden="true">Sale</span><span class="vh">${sale}</span></span>`
		: "";
	const isPlain = !rows.length || rows[0]?.[0].startsWith("Per ");
	const count = rows.length > 1 ? ` · ${rows.length} prices` : "";
	const summary = isPlain
		? ""
		: `<small class="meta">From ${rows[0]?.[0].split("|")[0]}${count}</small>`;
	const tiers = rows.map(([labels, amount, ...addOns]) => {
		const [name, more] = labels.split("|");
		const added = addOns.map((text) => `<span class="add">${text}</span>`).join("");
		return `<tr data-k="${labels}"><th scope="row">${name}${more ? `<small>${more}</small>` : ""}</th><td>${unit}</td><td>${cell(amount)}${mark(amount)}</td><td>${cell(amount)}${mark(amount)}</td><td>—</td><td>${added || '<span class="na">—</span>'}</td></tr>`;
	});
	const heads = ["Tier", "Unit", "Standard price", "Our price", "Discount", "Add-on"];
	const table = `<table><thead><tr>${heads.map((name) => `<th>${name}</th>`).join("")}</tr></thead><tbody>${tiers.join("")}</tbody></table>`;
	const said = prose ? `<p class="tn">${prose}</p>` : "";
	const noted = notes.map((note) => `<span class="note">${note}</span>`).join("");
	const list = prose
		? `<div class="rules"><b>How it is billed</b><ul><li>${prose.split("\n")[0]}</li></ul></div>`
		: "";
	const details = `<tr><td colSpan="5">${said}<div class="notes">${noted}</div>${list}${rows.length ? table : ""}</td></tr>`;
	return `<tbody data-model="${id}"><tr><td><code>${id}</code>${summary}</td><td>${price}</td><td>${price}${badge}</td><td>—</td><td><a href="/x">Try</a></td></tr>${rows.length || prose || notes.length ? details : ""}</tbody>`;
}

const page = (models: string[], count = models.length) =>
	`<h2><svg></svg>Video models<!-- --> <span>${count}</span></h2><table><thead><tr><th>Model</th><th>Standard price</th><th>Our price</th><th>Discount</th><th>Actions</th></tr></thead>${models.join("")}</table>`;

const files: JsonSchema = { type: "array", items: { type: "string" } };
const length: JsonSchema = { type: "integer", enum: [-1, 4, 5, 10] };
const choice = (...values: string[]): JsonSchema => ({ type: "string", enum: values });
const usual = "Prices assume the default request.";

function read(entry: Entry, properties: JsonSchema["properties"], more: JsonSchema = {}) {
	const tiers = readTiers(page([model(entry)])).get("demo");
	if (!tiers || tiers instanceof Error) throw tiers ?? new Error("The model is missing.");
	const schema: JsonSchema = {
		type: "object",
		properties: { prompt: { type: "string" }, ...properties },
		...more,
	};
	const price = (corrections: Corrections = {}) =>
		tierPrice(tiers, { id: "demo", input: schema }, corrections, "2030-01-01");
	const result = price();
	const total = (input: JsonObject, clipSeconds?: Record<string, number>) => {
		const found = estimate(result.price, { input: { prompt: "x", ...input }, schema, clipSeconds });
		return found.known ? found.amount : undefined;
	};
	return { ...result, reviewed: price, total };
}

test("a resolution sets the rate for each second", () => {
	const { price, total } = read(
		{
			rows: [
				["4K", "$0.40"],
				["720P", "$0.10"],
			],
			prose: "This model is billed by the output video duration in seconds.",
			notes: [usual],
			sale: "Winter Sale price, ends Jan 4",
		},
		{ duration: length, size: choice("720p", "4k") },
	);
	expect(price).toMatchObject({ currency: "USD", basis: "list", readAt: "2030-01-01" });
	expect(price.text.split("\n")).toEqual([
		"4K: $0.40 /s",
		"720P: $0.10 /s",
		"This model is billed by the output video duration in seconds.",
		usual,
		"Winter Sale price, ends Jan 4",
	]);
	expect(total({ size: "720p", duration: 5 })).toBe(0.5);
	expect(total({ size: "4k", duration: 10 })).toBe(4);
	// Nobody knows the length or the size that the provider would choose.
	expect(total({ size: "720p", duration: -1 })).toBeUndefined();
	expect(total({ size: "720p" })).toBeUndefined();
	expect(total({ duration: 5 })).toBeUndefined();
});

test("quality and size choose a price together, and each result costs it", () => {
	const { total } = read(
		{
			unit: "/image",
			rows: [
				["Low|Size 1K", "$0.02"],
				["High|Size 1K", "$0.05"],
			],
			prose: "Generated images will be billed at approximately $0.02 each.",
			notes: ["Prices use the model's default size."],
		},
		{
			quality: choice("low", "high"),
			size: choice("1k", "2k"),
			n: { type: "integer", default: 1, minimum: 1, maximum: 4 },
			output_format: choice("jpg", "png"),
		},
	);
	expect(total({ quality: "high", size: "1k", output_format: "png" })).toBe(0.05);
	expect(total({ quality: "low", size: "1k", n: 3 })).toBe(0.06);
	expect(total({ quality: "low", size: "2k" })).toBeUndefined();
	expect(total({ size: "1k" })).toBeUndefined();
});

test("input video costs its own rate, up to the stated length", () => {
	const input = { duration: length, size: choice("720p"), videos: files };
	const rows: Row[] = [["720P", "$0.10", "+ $0.10 per input video second"]];
	const billed = "This model is billed by the input and output video duration in seconds.";
	const capped = read(
		{
			rows,
			prose: `${billed}\nBilling formula: billable duration = input video duration (up to 5 seconds) + output video duration.`,
			notes: [usual],
		},
		input,
	);
	const request = { size: "720p", duration: 4 };
	expect(capped.total(request)).toBe(0.4);
	expect(capped.total({ ...request, videos: ["a"] }, { a: 3 })).toBe(0.7);
	expect(capped.total({ ...request, videos: ["a"] }, { a: 30 })).toBe(0.9);
	expect(capped.total({ ...request, videos: ["a"] })).toBeUndefined();
	expect(capped.total({ ...request, videos: ["a", "b"] }, { a: 3, b: 3 })).toBeUndefined();

	const whole = read(
		{
			rows,
			prose: `${billed}\nBilling formula: input cost = $0.10-$0.20 per second (depending on the selected resolution) x input video duration. Output videos are billed at the selected resolution&#x27;s per-second rate.`,
		},
		input,
	);
	expect(whole.total({ ...request, videos: ["a", "b"] }, { a: 3, b: 4 })).toBe(1.1);

	const silent = read({ rows: [["720P", "$0.10"]], prose: billed }, input);
	expect(silent.problem).toContain("do not agree");
	const hidden = read({ rows }, { duration: length, size: choice("720p") });
	expect(hidden.problem).toContain("no option is known to hold it");
});

test("some input images are included", () => {
	const { total } = read(
		{
			unit: "/image",
			rows: [["1K", "$0.05", "+ $0.01 per input image<!-- --> (first 2 included)"]],
			prose: "The first 2 input images are free. Each additional input image adds $0.01.",
		},
		{ size: choice("1k"), images: files, n: { type: "integer", default: 1 } },
	);
	expect(total({ size: "1k" })).toBe(0.05);
	expect(total({ size: "1k", images: ["a", "b"] })).toBe(0.05);
	expect(total({ size: "1k", images: ["a", "b", "c", "d"] })).toBe(0.07);
	// It could charge for the images once or for each result.
	expect(total({ size: "1k", images: ["a"], n: 2 })).toBeUndefined();
});

test("an estimated price and an unknown sentence give no total", () => {
	const input = { duration: length, size: choice("720p") };
	const tokens = read({ rows: [["720P", "~$0.10"]] }, input);
	expect(tokens.price.rule).toBeUndefined();
	expect(tokens.problem).toContain("billed by tokens");
	expect(tokens.price.text).toBe("720P: $0.10 /s Est.");
	for (const prose of ["Weekends cost double.", "Prices assume the default request: no sound."])
		expect(read({ rows: [["720P", "$0.10"]], prose }, input).problem).toContain(
			`Not understood: "${prose}"`,
		);
	const notes = ["no audio", "no sound"].map((it) => `Prices assume the default request: ${it}.`);
	const half = read({ rows: [["720P", "$0.10"]], notes }, input);
	expect(half.problem).toContain("no sound");
	const other = read({ rows: [["720P", "$0.10", "+ $1 per face"]] }, input);
	expect(other.problem).toContain('Not understood: "+ $1 per face"');
});

test("an option that the page does not mention keeps the total unknown", () => {
	const { total } = read(
		{
			rows: [["Per second", "$0.10"]],
			notes: [
				"Prices assume the default request: no audio.",
				"Prices assume the default request: lowest frame rate.",
			],
		},
		{
			duration: length,
			audio_enable: { type: "boolean" },
			fps: { type: "integer", enum: [30, 24] },
			boost: { type: "integer", default: 1 },
			depth: { type: "integer", default: -1 },
			range: choice("sdr", "hdr"),
			images: files,
			video: { type: "string" },
			seed: { type: "integer" },
		},
	);
	const cost = (input: JsonObject) => total({ duration: 5, ...input }, { a: 3 });
	expect(cost({ seed: 7 })).toBe(0.5);
	expect(cost({ audio_enable: false, fps: 24, boost: 1, images: ["a"] })).toBe(0.5);
	expect(cost({ audio_enable: true })).toBeUndefined();
	expect(cost({ fps: 30 })).toBeUndefined();
	expect(cost({ boost: 2 })).toBeUndefined();
	expect(cost({ depth: 2 })).toBeUndefined();
	expect(cost({ range: "hdr" })).toBeUndefined();
	expect(cost({ images: ["a", "b"] })).toBeUndefined();
	expect(cost({ video: "a" })).toBeUndefined();

	const entry = { rows: [["Per second", "$0.10"]] as Row[] };
	const needed = read(entry, { duration: length, mode: choice("a", "b") }, { required: ["mode"] });
	expect(needed.problem).toContain("whether mode changes the price");
	const sized = read({ flat: "$0.10" }, { duration: length, size: choice("480p", "720p") });
	expect(sized.problem).toContain("whether size changes the price");
	const long = read({ unit: "/image", flat: "$0.10" }, { length: choice("short", "long") });
	expect(long.problem).toContain("whether length changes the price");
});

test("a size without a tier makes the next tier uncertain", () => {
	const rows: Row[] = [
		["1K", "$0.03"],
		["2K", "$0.07"],
	];
	const { total } = read({ unit: "/image", rows }, { size: choice("512", "1k", "2k") });
	expect(total({ size: "512" })).toBeUndefined();
	expect(total({ size: "1k" })).toBeUndefined();
	expect(total({ size: "2k" })).toBe(0.07);
	const pixels = read({ unit: "/image", rows }, { size: choice("1024x1024", "2048x2048") });
	expect(pixels.problem).toContain("No single option of the model offers 1K, 2K.");
	const automatic = read({ unit: "/image", rows }, { size: choice("1k", "2k", "auto") });
	expect(automatic.problem).toContain("no price for size auto");
});

test("a model without tiers has one price", () => {
	const { price, total } = read(
		{ unit: "/image", flat: "$0.03" },
		{ size: choice("1k", "2k"), n: { type: "integer", default: 1 } },
	);
	expect(price.text).toBe("$0.03 /image");
	expect(total({ size: "2k", n: 2 })).toBe(0.06);
});

test("a correction holds while the words stay the same", () => {
	const input = { duration: length, size: choice("720p") };
	const entry = (amount: string, prose = "", sale?: string): Entry => ({
		rows: [["720P", amount]],
		prose,
		sale,
	});
	const print = /\[(\w+)\]$/.exec(read(entry("~$0.10"), input).problem ?? "")?.[1] ?? "";
	const corrections: Corrections = {
		prices: [{ models: { demo: print }, note: "Longer videos cost more.", formula: "unknown" }],
	};
	const same = read(entry("$0.20", "", "Winter Sale price, ends Jan 4"), input);
	expect(same.problem).toBeUndefined();
	expect(same.reviewed(corrections)).toMatchObject({
		price: { text: expect.stringContaining("$0.20") },
		problem: `Longer videos cost more. [${print}]`,
	});
	expect(same.reviewed(corrections).price.rule).toBeUndefined();
	const changed = read(entry("$0.10", "Failed requests are free."), input).reviewed(corrections);
	expect(changed.needsReview).toBe(true);
});

test("a page with another layout is refused", () => {
	const row: Row = ["720P", "$0.10"];
	const whole = model({ rows: [row, ["4K", "$0.40"]] });
	expect(readTiers(page([whole])).size).toBe(1);
	for (const html of ["<p>Prices moved.</p>", page([whole], 2), page([whole, whole])])
		expect(() => readTiers(html)).toThrow("price page");

	const other = model({ id: "other", rows: [row] });
	const changed = [
		whole.replace("2 prices", "3 prices"),
		whole.replace("<th>Add-on</th>", "<th>Extra</th>"),
		whole.replace(/<table>.*<\/table>/, ""),
		whole.replaceAll("$", "€"),
	];
	for (const model of changed) {
		const tiers = readTiers(page([model, other]));
		expect(tiers.get("demo")).toBeInstanceOf(Error);
		expect(tiers.get("other")).toMatchObject({ rows: [{ price: "$0.10" }] });
	}
	const renamed = page([whole]).replace("<th>Our price</th>", "<th>Price</th>");
	const bare = page([whole]).replace(/<thead>.*?<\/thead>/, "");
	for (const html of [renamed, bare]) expect(() => readTiers(html)).toThrow("different layout");
});

test("prices the models on its page, and tells an unlisted one from an unreadable one", async () => {
	const good = model({ id: "good", unit: "/image", flat: "$1" });
	const broken = model({ id: "broken", unit: "/image", flat: "$1" }).replaceAll("$1", "?");
	const book = await tierPage({ url: "https://example.com" })(
		{
			...{ provider: "demo", operations: {}, corrections: {}, readAt: "2030-01-01" },
			get: async () => page([good, broken]),
		},
		[],
	);
	expect([...(book.listing ?? [])]).toEqual(["good", "broken"]);
	const priced = (id: string) =>
		book.priceOf({
			...{ provider: "demo", operation: "generate", id, title: id, output: "image", examples: [] },
			input: { type: "object", properties: { prompt: { type: "string" } } },
			source: { url: "", readAt: "", hash: "" },
		});
	expect(priced("good")).toMatchObject({ state: "read", price: { text: "$1 /image" } });
	expect(priced("broken")).toMatchObject({ state: "unread", notes: [{ urgent: true }] });
	const text = "The price page does not list it.";
	expect(priced("other")).toMatchObject({ state: "read", notes: [{ text }] });
});
