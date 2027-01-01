import { expect, test } from "bun:test";
import { estimate } from "../../src/lib/core/estimate";
import type { JsonObject } from "../../src/lib/core/json";
import type { JsonSchema } from "../../src/lib/core/schema";
import type { Corrections } from "../source";
import { type Guide, guidePrice } from "./guide";

const files: JsonSchema = { type: "array", items: { type: "string" } };
const input: JsonSchema = {
	type: "object",
	properties: {
		n: { type: "integer" },
		duration: { type: "integer", default: 5 },
		resolution: { type: "string", "x-suggestions": ["720P", "4K"], default: "720P" },
		size: { type: "string", "x-suggestions": ["1:1", "16:9", "4K"] },
		audio: { type: "boolean", default: false },
		task: { type: "string", enum: ["draft", "final"] },
		speed: { type: "string", "x-suggestions": ["slow", "fast"], default: "slow" },
		image_urls: files,
		video_urls: files,
		metadata: { type: "object", properties: { resolution: { type: "string" } } },
	},
};
const only = (...names: string[]): JsonSchema => ({
	type: "object",
	properties: Object.fromEntries(names.map((name) => [name, input.properties?.[name] ?? {}])),
});
const affects = ["pricing"];

type Charge = "per_request" | "per_image" | "per_second" | "per_token";
/** A row as the page writes it, with an example for five seconds. */
function row(charge_type: Charge, unit_price: number, settings: JsonObject, more: JsonObject = {}) {
	const key = Object.entries(settings).map(([name, value]) => `${name}=${value}`);
	const estimated_price = unit_price * (charge_type === "per_second" ? 5 : 1);
	return {
		key: key.join("|") || "default",
		settings,
		quote: { charge_type, unit_price, estimated_price, estimated_price_type: "normal", ...more },
	};
}

function read(
	rows: Guide["rows"],
	settings: Guide["settings"],
	schema: JsonSchema,
	{ corrections = {}, operation = "video.generate", freeImages = 0 } = {} as {
		corrections?: Corrections;
		operation?: string;
		freeImages?: number;
	},
) {
	const guide = { region: "global", settings, rows, freeImages };
	const model = { id: "demo", operation, input: schema };
	const { price, problem } = guidePrice(guide, model, corrections, "2030-01-01");
	const total = (request: JsonObject) => {
		const result = estimate(price, { input: request, schema });
		return result.known ? result.amount : undefined;
	};
	return { price, problem, total };
}

const clip = "https://example.com/a";
const resolution = { affects, values: ["720p", "4k"], default: "720p" };

test("multiplies a rate by the length, and matches every other setting exactly", () => {
	const settings = {
		duration: { affects, default: "5s" },
		resolution,
		audio: { affects, type: "boolean", default: false },
	};
	const rows = [
		row("per_second", 0.1, { audio: false, duration: "5s", resolution: "720p" }),
		row("per_second", 0.3, { audio: false, duration: "5s", resolution: "4k" }),
		row("per_second", 0.2, { audio: true, duration: "5s", resolution: "720p" }),
	];
	const { price, total } = read(rows, settings, input);
	expect(price).toMatchObject({ currency: "USD", basis: "list" });
	expect(price.text).toContain("audio true, duration 5s, resolution 720p: $0.2 per second");
	expect(total({})).toBe(0.5);
	expect(total({ duration: 8, resolution: "4K" })).toBe(2.4);
	expect(total({ duration: 8, audio: true })).toBe(1.6);
	const unknown: JsonObject[] = [
		{ resolution: "4K", audio: true },
		{ resolution: "8K" },
		// These could overrule the resolution or the length.
		{ size: "4K" },
		{ metadata: { resolution: "4K" } },
		{ video_urls: [clip] },
		{ n: 2 },
	];
	for (const request of unknown) expect(total(request), JSON.stringify(request)).toBeUndefined();
	expect(total({ size: "16:9", n: 1 })).toBe(0.5);
});

test("adds images beyond the free ones, and multiplies by the number of results", () => {
	const image = { input_image_unit_price: 0.01 };
	const rows = [row("per_image", 0.05, {}, { ...image, price_basis: "results", unit: "image" })];
	const { total } = read(rows, {}, only("n", "image_urls"), { freeImages: 1 });
	expect(total({})).toBe(0.05);
	expect(total({ n: 3, image_urls: [clip, clip, clip] })).toBe(0.17);
});

test("counts every documented name of a setting as one, and gives no total when they differ", () => {
	const schema: JsonSchema = {
		type: "object",
		properties: {
			duration: { type: "integer", default: 10, description: "Also accepts `length_seconds`." },
			video_urls: {
				...files,
				description: "Compatible fields:\n- `clips_url`\n- `metadata.videos`",
			},
			image_urls: { ...files, description: "References (`image` is also accepted)." },
		},
	};
	const settings = { duration: { affects, default: "5s" } };
	const rows = [row("per_second", 0.1, { duration: "5s" }, { input_image_unit_price: 0.01 })];
	const { total } = read(rows, settings, schema);
	expect(total({})).toBe(1);
	expect(total({ length_seconds: 30 })).toBe(3);
	expect(total({ duration: 30, length_seconds: 30 })).toBe(3);
	expect(total({ duration: 5, length_seconds: 30 })).toBeUndefined();
	// A usual name that the page does not mention could still count.
	expect(total({ seconds: 30 })).toBeUndefined();
	expect(total({ clips_url: [clip] })).toBeUndefined();
	expect(total({ metadata: { videos: [clip] } })).toBeUndefined();
	expect(total({ image: clip })).toBe(1.01);
	expect(total({ image: clip, image_urls: [clip] })).toBeUndefined();
});

test("gives no total when a rate of the page could apply and is not in the sum", () => {
	const seconds = [row("per_second", 0.1, { duration: "5s" }, { input_unit_price: 0.1 })];
	const withInput = read(seconds, {}, only("duration", "video_urls"));
	expect(withInput.total({})).toBe(0.5);
	expect(withInput.total({ video_urls: [clip] })).toBeUndefined();

	const results = (rates: JsonObject) =>
		read([row("per_image", 0.05, {}, { result_rates: rates })], {}, only("n")).total({});
	expect(results({ default: { unit_price: 0.05 } })).toBe(0.05);
	expect(results({ default: { unit_price: 0.05 }, large: { unit_price: 0.2 } })).toBeUndefined();
	expect(results({ default: { unit_price: 0.2 } })).toBeUndefined();
	expect(results({ default: { unit_price: 0.05, minimum_charge: 1 } })).toBeUndefined();
	expect(results({ default: { unit_price: 0.05, conditions: {} } })).toBe(0.05);
	// A condition that the row does not meet leaves other results without a known rate.
	const small = { default: { unit_price: 0.05, conditions: { resolution: "720p" } } };
	expect(results(small)).toBeUndefined();
	const rows = [row("per_image", 0.05, { resolution: "720p" }, { result_rates: small })];
	expect(read(rows, { resolution }, only("resolution")).total({})).toBe(0.05);

	const nested = [row("per_image", 0.05, {}, { input_image_unit_price: { large: 0.01 } })];
	expect(read(nested, {}, only("image_urls")).total({ image_urls: [clip] })).toBeUndefined();

	const images = [row("per_image", 0.05, {}, { input_image_unit_price: 0.01 })];
	expect(read(images, {}, only("n")).problem).toContain("no option is known to hold them");
});

test("a list that takes images and videos counts as neither", () => {
	const holding = (...roles: string[]): JsonSchema => {
		const role: JsonSchema = { type: "string", "x-suggestions": roles };
		const items: JsonSchema = { type: "object", properties: { url: { type: "string" }, role } };
		const image_with_roles: JsonSchema = { type: "array", items };
		return { type: "object", properties: { ...only("duration").properties, image_with_roles } };
	};
	const request = { image_with_roles: [{ url: clip, role: "first_frame" }] };
	const rows = [row("per_second", 0.1, { duration: "5s" }, { input_unit_price: 0.1 })];
	const totals = (schema: JsonSchema) => {
		const { total } = read(rows, {}, schema);
		return [total({}), total(request)];
	};
	expect(totals(holding("first_frame", "reference_image"))).toEqual([0.5, 0.5]);
	expect(totals(holding("first_frame", "reference_video"))).toEqual([0.5, undefined]);

	const settings = { has_video_input: { affects, type: "boolean", default: false } };
	const states = [false, true].map((has_video_input) =>
		row("per_request", has_video_input ? 2 : 1, { has_video_input }),
	);
	const { total } = read(states, settings, holding("first_frame", "reference_video"));
	expect([total({}), total(request)]).toEqual([1, undefined]);
});

test("a row for one length covers others only for a plain rate per second", () => {
	const settings = { duration: { affects, default: "5s" } };
	const totals = (charge: Charge, more: JsonObject = {}) => {
		const rows = [row(charge, 0.1, { duration: "5s" }, more)];
		const { total } = read(rows, settings, only("duration"));
		return [total({ duration: 5 }), total({ duration: 10 })];
	};
	expect(totals("per_second")).toEqual([0.5, 1]);
	expect(totals("per_second", { price_basis: "blocks" })).toEqual([0.5, undefined]);
	expect(totals("per_request")).toEqual([0.1, undefined]);
});

test("a row for one image covers other numbers only if the provider says the number costs nothing", () => {
	const rows = [row("per_request", 0.02, { input_image_count: 1, resolution: "720p" })];
	const totals = (count: JsonObject) => {
		const settings = { input_image_count: count, resolution };
		const { total } = read(rows, settings, only("resolution", "image_urls"));
		const requests: JsonObject[] = [{}, { image_urls: [clip] }, { image_urls: [clip, clip] }];
		return requests.map(total);
	};
	expect(totals({ affects: ["routing"] })).toEqual([0.02, 0.02, 0.02]);
	expect(totals({ affects })).toEqual([undefined, 0.02, undefined]);
	expect(totals({})).toEqual([undefined, 0.02, undefined]);
});

test("a setting that no row states keeps its usual value", () => {
	const settings = {
		size: { affects, default: "1:1" },
		task: { affects, values: ["draft", "final"] },
	};
	const rows = [row("per_request", 0.02, {}), row("per_request", 0.05, { task: "final" })];
	const { total } = read(rows, settings, only("size", "task"));
	expect(total({})).toBe(0.02);
	expect(total({ size: "1:1", task: "final" })).toBe(0.05);
	expect(total({ size: "16:9" })).toBeUndefined();
	expect(total({ task: "draft" })).toBeUndefined();
});

test("counts a row only when it is certain what it is for", () => {
	const video = { has_video_input: { affects, type: "boolean", default: false } };
	const state = (value: boolean, price: number) =>
		row("per_request", price, { has_video_input: value });
	const schema = only("video_urls");
	const clear = read([state(false, 1), state(true, 2)], video, schema);
	expect([clear.total({}), clear.total({ video_urls: [clip] })]).toEqual([1, 2]);

	const spoiled = { ...state(true, 2), key: "has_video_input=true|spec=long" };
	const unclear = [
		[state(true, 2), state(true, 3)],
		[spoiled],
		[state(true, 2), { ...spoiled, quote: state(true, 3).quote }],
		[row("per_request", 2, { has_video_input: true }, { estimated_price: 5 })],
		[row("per_request", 2, { has_video_input: true }, { peak_price: 5 })],
		[row("per_request", 2, { has_video_input: true }, { estimated_price_type: "maximum" })],
	];
	for (const rows of unclear) {
		const { total } = read([state(false, 1), ...rows], video, schema);
		expect(total({})).toBe(1);
		expect(total({ video_urls: [clip] })).toBeUndefined();
	}
});

test("needs an option for each setting, unless all its values cost the same", () => {
	const settings = { capability: { affects, values: ["text", "image"], default: "text" } };
	const rows = (image: number) => [
		row("per_request", 1, { capability: "text" }),
		row("per_request", image, { capability: "image" }),
	];
	expect(read(rows(1), settings, only("speed")).total({})).toBe(1);
	const { problem, total } = read(rows(2), settings, only("speed"));
	expect(problem).toContain("No option of the model states capability");
	expect(total({})).toBeUndefined();
	// A value without a row could cost anything.
	expect(read(rows(1).slice(0, 1), settings, only("speed")).problem).toBeDefined();
});

test("shows only the rate of a price by tokens", () => {
	const quote = { display_price: "$$7.0000/1M total tokens" };
	const { price, problem } = read([row("per_token", 7, {}, quote)], {}, input);
	expect(price.rule).toBeUndefined();
	expect(price.text).toContain("$7.0000/1M total tokens");
	expect(problem).toContain("billed by tokens");
});

test("a flag in the prompt that changes the speed or repeats the work leaves no total", () => {
	const settings = { speed: { affects, values: ["slow", "fast"], default: "slow" } };
	const rows = [row("per_request", 1, { speed: "slow" }), row("per_request", 2, { speed: "fast" })];
	const totals = (description: string, corrections: Corrections = {}) => {
		const prompt: JsonSchema = { type: "string", description };
		const schema = { type: "object", properties: { prompt, ...only("speed").properties } } as const;
		const { total } = read(rows, settings, schema, { corrections });
		const texts = ["A cat --ar 16:9", "A cat --fast", "A cat --repeat 4", "A cat --R 4"];
		return [
			texts.map((prompt) => total({ prompt })),
			texts.map((prompt) => total({ prompt, speed: "slow" })),
		];
	};
	const none = [1, undefined, undefined, undefined];
	expect(totals("Supports inline flags.")).toEqual([none, none]);
	expect(totals("Supports inline flags; explicit fields take precedence.")).toEqual([
		none,
		[1, 1, undefined, undefined],
	]);
	const all = [1, 1, 1, 1];
	expect(totals("What to draw.")).toEqual([all, all]);
	const corrections = { promptFlags: { "video.generate": "The overview says so." } };
	expect(totals("What to draw.", corrections)).toEqual([none, none]);
});

test("finds the rows of an operation, and settings under another name", () => {
	const settings = {
		demo_action: { affects, values: ["draw", "film"], default: "draw" },
		demo_speed: { affects, values: ["slow", "fast"], default: "slow" },
		demo_batch: { affects, default: 1 },
	};
	const rows = [
		row("per_request", 1, { demo_action: "draw", demo_speed: "slow", demo_batch: 1 }),
		row("per_request", 2, { demo_action: "draw", demo_speed: "fast", demo_batch: 1 }),
		row("per_request", 7, { demo_action: "film", demo_speed: "slow", demo_batch: 1 }),
	];
	const priceTerms = { demo_action: "operation", demo_speed: "speed", demo_batch: "batch_size" };
	const draw = read(rows, settings, only("speed"), {
		corrections: { priceTerms },
		operation: "studio.draw",
	});
	expect([draw.total({}), draw.total({ speed: "fast" })]).toEqual([1, 2]);
	expect(draw.price.text).not.toContain("film");
	const other = read(rows, settings, only("speed"), {
		corrections: { priceTerms },
		operation: "studio.erase",
	});
	expect(other.price.rule).toBeUndefined();
});

test("a reviewed condition holds until the settings of the table change", () => {
	const rows = [row("per_request", 1, { resolution: "720p" })];
	const review = (print: string): Corrections => ({
		prices: [
			{
				models: { demo: print },
				note: "",
				formula: "present(speed) ? unknown : table",
				unpricedFlags: ["fast"],
			},
		],
	});
	const schema = only("resolution", "speed", "prompt");
	const print = /\[(\w+)\]$/.exec(
		read(rows, { resolution }, schema, { corrections: review("") }).problem ?? "",
	)?.[1];
	const corrections = review(print ?? "");
	const reviewed = read(rows, { resolution }, schema, { corrections });
	expect([reviewed.total({}), reviewed.total({ speed: "fast" })]).toEqual([1, undefined]);
	expect(reviewed.total({ prompt: "A cat --fast" })).toBeUndefined();

	const dearer = [row("per_request", 3, { resolution: "720p" })];
	expect(read(dearer, { resolution }, schema, { corrections }).total({})).toBe(3);
	const others: [Guide["rows"], number][] = [
		[[...rows, row("per_request", 9, { resolution: "8k" })], 0],
		[[row("per_image", 1, { resolution: "720p" })], 0],
		[[row("per_request", 1, { resolution: "720p" }, { input_unit_price: 1 })], 0],
		[rows, 3],
	];
	for (const [changed, freeImages] of others) {
		const { problem, price } = read(changed, { resolution }, schema, { corrections, freeImages });
		expect(problem).toContain("changed since it was reviewed");
		expect(price.rule).toBeUndefined();
	}
});

test("a rate for one length does not hold for others", () => {
	const settings = {
		duration: { affects, default: "5" },
		quality: { default: "standard" },
		resolution,
	};
	const total = (conditions: JsonObject) => {
		const result_rates = { video: { unit_price: 0.1, conditions } };
		const rows = [row("per_second", 0.1, { duration: "5", resolution: "720p" }, { result_rates })];
		const price = read(rows, settings, only("duration", "resolution"));
		return [5, 8].map((duration) => price.total({ duration }));
	};
	expect(total({ resolution: "720p" })).toEqual([0.5, 0.8]);
	expect(total({ duration: "5" })).toEqual([0.5, undefined]);
	// No option of the model can state it.
	expect(total({ quality: "standard" })).toEqual([undefined, undefined]);
});
