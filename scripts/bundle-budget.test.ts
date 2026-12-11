import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { decodeProjection } from "../src/lib/shared/media-catalog/decode-projection";
import { clientBudget, clientBudgetBytes, clientBytes } from "./bundle-budget";
import { catalogClientBuild } from "./catalog-client-build";

const bundle = {
	"_app/immutable/entry/app.js": { type: "chunk", code: "x".repeat(300) },
	"_app/immutable/assets/app.css": { type: "asset", source: "y".repeat(200) },
	"_app/immutable/assets/logo.svg": { type: "asset", source: new Uint8Array(5000) },
	"_app/version.json": { type: "asset", source: "{}" },
} as const;

test("only JavaScript and CSS count toward the client budget", () => {
	expect(clientBytes(bundle)).toBe(500);
});

function run(budget: number, environment: string, output: object = bundle) {
	const plugin = clientBudget(budget);
	const errors: string[] = [];
	const hook = plugin.generateBundle as (this: unknown, options: unknown, bundle: unknown) => void;
	hook.call(
		{
			environment: { name: environment },
			error: (message: string) => {
				errors.push(message);
				throw new Error(message);
			},
		},
		{},
		output,
	);
	return errors;
}

test("a client bundle over its budget fails the build; the server bundle is not counted", () => {
	expect(run(500, "client")).toEqual([]);
	expect(() => run(499, "client")).toThrow(
		"The client bundle is 500 bytes, over its 499-byte budget.",
	);
	expect(run(1, "ssr")).toEqual([]);
});

test("the derived rows would exceed the client budget, which the build enforces", () => {
	expect(clientBudgetBytes).toBe(724_992);
	const rows = readFileSync(
		new URL("../src/lib/shared/media-catalog/poyo-rows.json", import.meta.url),
	);
	// The measured Mini frame bundle cannot also carry every derived row.
	expect(665_986 + rows.byteLength).toBeGreaterThan(clientBudgetBytes);
	expect(readFileSync(new URL("../vite.config.ts", import.meta.url), "utf8")).toContain(
		"clientBudget()",
	);
});

test("a client chunk that bundles a server-only projection fails the build", () => {
	const leaked = {
		...bundle,
		"_app/immutable/chunks/queue.js": {
			type: "chunk",
			code: "x",
			moduleIds: ["/repo/src/lib/server/providers/poyo/queue-schemas.json"],
		},
	};
	expect(() => run(10_000, "client", leaked)).toThrow(
		"The client bundle includes the server-only src/lib/server/providers/poyo/queue-schemas.json.",
	);
	expect(run(10_000, "ssr", leaked)).toEqual([]);
	// The whole text-to-video rows are the server's too; the browser reads their composer projection.
	const rows = {
		...bundle,
		"_app/immutable/chunks/video.js": {
			type: "chunk",
			code: "x",
			moduleIds: ["/repo/src/lib/server/providers/poyo/video-queue.json"],
		},
	};
	expect(() => run(10_000, "client", rows)).toThrow(
		"The client bundle includes the server-only src/lib/server/providers/poyo/video-queue.json.",
	);
	// The image rows' contract digests are the server's too (G15 decision 6, taken by G16 T0).
	const contracts = {
		...bundle,
		"_app/immutable/chunks/contracts.js": {
			type: "chunk",
			code: "x",
			moduleIds: ["/repo/src/lib/server/providers/poyo/image-contracts.json"],
		},
	};
	expect(() => run(10_000, "client", contracts)).toThrow(
		"The client bundle includes the server-only src/lib/server/providers/poyo/image-contracts.json.",
	);
	expect(run(10_000, "ssr", contracts)).toEqual([]);
	// G10a: ToAPIs' schemas, contract digests, page descriptors and rules stay on the server; only
	// released Seedream 5.5's descriptor module reaches the shipped composer.
	for (const path of [
		"src/lib/server/providers/toapis/queue-schemas.json",
		"src/lib/server/providers/toapis/image-contracts.json",
		"src/lib/shared/media-catalog/toapis/minimax-h3-image.ts",
		"src/lib/shared/media-catalog/toapis/gpt-4o.ts",
		"src/lib/shared/media-catalog/toapis/descriptors.ts",
		"src/lib/shared/media-catalog/toapis/rules.ts",
	]) {
		const leakedToapis = {
			...bundle,
			"_app/immutable/chunks/toapis.js": { type: "chunk", code: "x", moduleIds: [`/repo/${path}`] },
		};
		expect(() => run(10_000, "client", leakedToapis)).toThrow(
			`The client bundle includes the server-only ${path}.`,
		);
		expect(run(10_000, "ssr", leakedToapis)).toEqual([]);
	}
	const shipped = {
		...bundle,
		"_app/immutable/chunks/seedream.js": {
			type: "chunk",
			code: "x",
			moduleIds: ["/repo/src/lib/shared/media-catalog/toapis/seedream-5.5.ts"],
		},
	};
	expect(run(10_000, "client", shipped)).toEqual([]);
	// The reviewed catalog rules are the server's and the deriver's; the browser reads only what
	// the projections carry, such as a tier field's verified cells (G16).
	const rules = {
		...bundle,
		"_app/immutable/chunks/rules.js": {
			type: "chunk",
			code: "x",
			moduleIds: ["/repo/src/lib/shared/media-catalog/rules.ts"],
		},
	};
	expect(() => run(10_000, "client", rules)).toThrow(
		"The client bundle includes the server-only src/lib/shared/media-catalog/rules.ts.",
	);
	expect(run(10_000, "ssr", rules)).toEqual([]);
	// The reviewed follow notes are the deriver's (G15); the browser reads each field's `follows`.
	const notes = {
		...bundle,
		"_app/immutable/chunks/notes.js": {
			type: "chunk",
			code: "x",
			moduleIds: ["/repo/src/lib/shared/media-catalog/follow-notes.ts"],
		},
	};
	expect(() => run(10_000, "client", notes)).toThrow(
		"The client bundle includes the server-only src/lib/shared/media-catalog/follow-notes.ts.",
	);
	expect(run(10_000, "ssr", notes)).toEqual([]);
	const browser = {
		...bundle,
		"_app/immutable/chunks/queue.js": {
			type: "chunk",
			code: "x",
			moduleIds: ["/repo/src/lib/shared/media-catalog/poyo-queue.json"],
		},
	};
	expect(run(10_000, "client", browser)).toEqual([]);
});

test("projections served in page data stay out of client chunks", () => {
	for (const name of ["poyo-picker", "toapis-picker", "poyo-video-queue", "toapis-video-queue"]) {
		const path = `src/lib/shared/media-catalog/${name}.json`;
		const picker = { "picker.js": { type: "chunk", code: "x", moduleIds: [`/repo/${path}`] } };
		expect(() => run(10_000, "client", picker)).toThrow(
			`The client bundle includes the server-only ${path}.`,
		);
		expect(run(10_000, "ssr", picker)).toEqual([]);
	}
});

test("full video evidence stays out of client chunks", () => {
	for (const file of ["derived-verified.ts", "toapis-video-rows.ts"]) {
		const path = `src/lib/shared/media-catalog/${file}`;
		const evidence = { "video.js": { type: "chunk", code: "x", moduleIds: [`/repo/${path}`] } };
		expect(() => run(10_000, "client", evidence)).toThrow(
			`The client bundle includes the server-only ${path}.`,
		);
		expect(run(10_000, "ssr", evidence)).toEqual([]);
	}
});

test("a client chunk that bundles Panda's runtime fails the build", () => {
	// The build transform resolves each css() and recipe call to class names. A call it leaves to
	// the runtime, such as a variant-less recipe without base styles, ships about 8.5 KB of helpers.
	for (const path of ["styled-system/helpers.js", "styled-system/recipes/runtime.js"]) {
		const runtime = {
			...bundle,
			"_app/immutable/chunks/styles.js": { type: "chunk", code: "x", moduleIds: [`/repo/${path}`] },
		};
		expect(() => run(10_000, "client", runtime)).toThrow(
			`The client bundle includes Panda's runtime ${path}.`,
		);
		expect(run(10_000, "ssr", runtime)).toEqual([]);
	}
	const cx = {
		...bundle,
		"_app/immutable/chunks/cx.js": {
			type: "chunk",
			code: "x",
			moduleIds: ["/repo/styled-system/css/cx.js"],
		},
	};
	expect(run(10_000, "client", cx)).toEqual([]);
});

test("packed client projections preserve every JSON byte and the decoded default export", async () => {
	const transform = catalogClientBuild().transform;
	if (!transform || typeof transform === "function")
		throw new Error("Missing projection transform.");
	const { handler } = transform;
	const id = transform.filter?.id;
	if (!(id instanceof RegExp)) throw new Error("Missing projection filter.");
	for (const name of ["poyo-picker", "toapis-picker", "poyo-video-queue", "toapis-video-queue"]) {
		expect(id.test(`/repo/src/lib/shared/media-catalog/${name}.json`)).toBe(false);
	}
	const environment = (name: string) =>
		({ environment: { name } }) as ThisParameterType<typeof handler>;
	for (const name of ["poyo-queue", "toapis-queue"]) {
		const path = fileURLToPath(
			new URL(`../src/lib/shared/media-catalog/${name}.json`, import.meta.url),
		);
		const source = readFileSync(path, "utf8");
		expect(id.test(path)).toBe(true);
		const options = { moduleType: "json", rawId: path, attributes: {} } as const;
		expect(await handler.call(environment("ssr"), source, path, options)).toBeUndefined();
		const module = await handler.call(environment("client"), source, path, options);
		const encoded =
			typeof module === "string" &&
			module.match(/export default await decodeProjection[(]"([A-Za-z0-9+/=]+)"[)];/)?.[1];
		if (!encoded) throw new Error(`Missing packed default export for ${name}.`);
		expect(new TextDecoder().decode(Bun.gunzipSync(Buffer.from(encoded, "base64")))).toBe(source);
		expect(JSON.stringify(await decodeProjection(encoded))).toBe(
			JSON.stringify(JSON.parse(source)),
		);
	}
});
