import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, normalize, relative, resolve } from "node:path";
import ledger from "../../docs/media-catalog.v1.json";
import { documentedTiers } from "../../src/lib/server/providers/poyo/catalog/image/tiers";
import { translator } from "../../src/lib/server/providers/poyo/catalog/image/translator";
import { reviewedOverrides } from "../../src/lib/server/providers/poyo/catalog/overrides";
import {
	type QualifierDisposition,
	qualifierDispositions,
} from "../../src/lib/server/providers/poyo/catalog/qualifiers";
import {
	type ReferenceNote,
	type RoleNote,
	reviewedReferenceNotes,
	reviewedRoleNotes,
} from "../../src/lib/server/providers/poyo/catalog/references";
import { reviewedRules } from "../../src/lib/server/providers/poyo/catalog/rules";
import {
	galleryImageLimits,
	galleryProfile,
	largeProfile,
} from "../../src/lib/shared/gallery/limits";
import { isPublicReferenceUrl } from "../../src/lib/shared/image-studio/file-edit";
import { maxReferenceSlots, referenceCap } from "../../src/lib/shared/image-studio/references";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { derivedVerifiedOperations } from "../../src/lib/shared/media-catalog/derived-verified";
import { d4States } from "../../src/lib/shared/media-catalog/filtering";
import { poyoQueueRows as queueRows } from "../../src/lib/shared/media-catalog/image-queue";
import {
	type ReviewedRule,
	type Schema,
	validateBody,
} from "../../src/lib/shared/media-catalog/schema";
import {
	type CatalogEntry,
	type DerivedRow,
	deriveRow,
	deriveRows,
	excludedOn,
	narrowedDomain,
	offeredDomain,
	pinned,
	qualifierProblems,
	type RowSources,
	renderRows,
	rowsPath,
	staleBindings,
} from "./derive";
import { sha256 } from "./project";
import { countNotes, isMedia } from "./providers/poyo/options";
import { retiredReason } from "./providers/poyo/requests";
import { crossCheck } from "./providers/poyo/verification";
import { queueProjection, queueRow } from "./queue";
import pageReviews from "./sources/page-reviews.json";
import catalogSource from "./sources/poyo-51e1b35.json";
import openapiSource from "./sources/poyo-openapi-2026-12-22.json";
import { derivedOffered, verifiedOptions as optionsOf } from "./verified";

const committed = readFileSync(rowsPath, "utf8");
/** The pinned sources, as derive builds them, for a test that changes one of them. */
const pinnedSources = (): RowSources => ({
	models: openapiSource.models as RowSources["models"],
	schemas: openapiSource.schemas as RowSources["schemas"],
	rules: reviewedRules,
	overrides: reviewedOverrides,
	descriptions: openapiSource.descriptions,
	manifest: Object.fromEntries(
		openapiSource.manifest.map(({ path, sha256: digest }) => [path, digest]),
	),
	pages: Object.fromEntries(
		pageReviews.pages.map((page) => [
			page.url,
			{
				sha256: page.sha256,
				outputs: ("outputs" in page && page.outputs) || {},
				constraints: ("constraints" in page && page.constraints) || {},
				disputed: ("disputed" in page && page.disputed) || {},
			},
		]),
	) as RowSources["pages"],
});
const rows = deriveRows();
const root = resolve(import.meta.dir, "../..");

/** A source without its block and whole-line comments. */
const stripComments = (source: string) =>
	source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
/** A source file without its block and whole-line comments. */
const uncommented = (file: string) => stripComments(readFileSync(file, "utf8"));

/**
 * The repository files one `.ts` or `.svelte` file imports or re-exports directly, type-only
 * included. A package and SvelteKit's generated `./$types` are not repository files.
 */
function directImports(file: string) {
	const resolveSpecifier = (specifier: string) => {
		if (/(^|\/)\$types$/.test(specifier)) return null;
		const base = specifier.startsWith(".")
			? resolve(dirname(file), specifier)
			: specifier.startsWith("#lib/") || specifier.startsWith("$lib/")
				? join(root, "src/lib", specifier.slice(5))
				: null;
		if (!base) return null;
		for (const candidate of [base, `${base}.ts`, `${base}.js`, join(base, "index.ts")])
			if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
		throw new Error(`${relative(root, file)} imports ${specifier}, which does not resolve.`);
	};
	return [
		...uncommented(file).matchAll(
			/(?:^|[;\s])(?:import|export)\s+(?:type\s+)?(?:[^"'`;]*?\sfrom\s+)?["']([^"']+)["']/g,
		),
	].flatMap(([, specifier]) => resolveSpecifier(specifier) ?? []);
}

/** Every file one module reaches through static imports and re-exports, type-only included. */
function staticImports(entry: string) {
	const reached = new Map<string, string[]>([[entry, [entry]]]);
	const queue = [entry];
	while (queue.length) {
		const file = queue.shift() as string;
		if (file.endsWith(".json")) continue;
		for (const target of directImports(file)) {
			if (reached.has(target)) continue;
			reached.set(target, [...(reached.get(file) as string[]), target]);
			queue.push(target);
		}
	}
	return reached;
}

// Generated projections, matched by pattern so projections added later are covered too.
const generated = [
	/^src\/lib\/shared\/media-catalog\/(poyo|toapis)-[^/]*\.json$/,
	/^src\/lib\/server\/providers\/(poyo|toapis)\/(queue-schemas|image-contracts)\.json$/,
];
const projections = (entry: string) =>
	[...staticImports(join(root, entry)).entries()]
		.filter(([file]) => generated.some((pattern) => pattern.test(relative(root, file))))
		.map(([, chain]) => chain.map((file) => relative(root, file)).join(" → "));

test("neither the deriver nor the verified options reach a generated projection", () => {
	// The walker sees through re-exports and type-only edges: the browser's formats reader
	// does reach its projection.
	expect(projections("src/lib/shared/media-catalog/poyo-formats.ts")).toEqual([
		"src/lib/shared/media-catalog/poyo-formats.ts → src/lib/shared/media-catalog/poyo-formats.json",
	]);
	expect(projections("scripts/media-catalog/derive.ts")).toEqual([]);
	expect(projections("scripts/media-catalog/verified.ts")).toEqual([]);
});

/** Each generated projection has one reader, named relative to the catalog directory. */
const browserProjections = {
	formats: { file: "poyo-formats.json", reader: "poyo-formats.ts", path: "formatsPath" },
	video: {
		file: "poyo-video-queue.json",
		reader: "video-queue.ts",
		path: "videoComposerPath",
	},
	toapisVideo: {
		file: "toapis-video-queue.json",
		reader: "video-queue.ts",
		path: "toapisVideoComposerPath",
	},
	image: { file: "poyo-queue.json", reader: "image-queue.ts", path: "queuePath" },
	picker: { file: "poyo-picker.json", reader: "picker.ts", path: "pickerPath" },
	toapisPicker: { file: "toapis-picker.json", reader: "picker.ts", path: "toapisPickerPath" },
	toapisQueue: {
		file: "toapis-queue.json",
		reader: "image-queue.ts",
		path: "toapisQueuePath",
	},
} as const;
/** A projection's reader module, relative to the repository root. */
const readerOf = (reader: string) => normalize(`${catalogDirectory}/${reader}`);
type BrowserProjection = keyof typeof browserProjections;
const catalogDirectory = "src/lib/shared/media-catalog";
/** The repository's `.ts` and `.svelte` files under each directory, relative to the root. */
const sourcesUnder = (...directories: string[]) =>
	directories.flatMap((directory) =>
		[...new Bun.Glob("**/*.{ts,svelte}").scanSync({ cwd: join(root, directory) })]
			.map((file) => `${directory}/${file}`)
			.sort(),
	);

test("each browser projection is imported only by its reader, pages included", () => {
	const importers = sourcesUnder("src")
		.filter((file) => !/\.(test|spec)\.ts$/.test(file))
		.flatMap((file) =>
			directImports(join(root, file)).flatMap((target) =>
				Object.values(browserProjections).some(
					({ file: name }) => relative(root, target) === `${catalogDirectory}/${name}`,
				)
					? [`${file} → ${relative(root, target)}`]
					: [],
			),
		);
	expect(importers.sort()).toEqual(
		Object.values(browserProjections)
			.map(({ file, reader }) => `${readerOf(reader)} → ${catalogDirectory}/${file}`)
			.sort(),
	);
	const imagePage = projections("src/routes/image/+page.svelte");
	const imageLoader = projections("src/routes/image/+page.server.ts");
	for (const { file, reader } of [browserProjections.image, browserProjections.toapisQueue]) {
		expect(imagePage.some((chain) => chain.endsWith(`/${file}`))).toBe(false);
		expect(imageLoader).toContain(
			["src/routes/image/+page.server.ts", readerOf(reader), `${catalogDirectory}/${file}`].join(
				" → ",
			),
		);
	}

	const videoPage = projections("src/routes/video/+page.svelte");
	const servedByLoader = [
		browserProjections.video.file,
		browserProjections.toapisVideo.file,
		browserProjections.picker.file,
		browserProjections.toapisPicker.file,
	];
	expect(
		videoPage.filter((chain) => servedByLoader.some((file) => chain.endsWith(`/${file}`))),
	).toEqual([]);
	const videoLoad = projections("src/routes/video/+page.server.ts");
	for (const { file, reader } of [browserProjections.video, browserProjections.toapisVideo]) {
		expect(videoLoad).toContain(
			["src/routes/video/+page.server.ts", readerOf(reader), `${catalogDirectory}/${file}`].join(
				" → ",
			),
		);
	}
});

/** The end of a balanced bracket group that opens at `start`, or -1 when it never closes. */
function closing(text: string, start: number) {
	let depth = 0;
	for (let index = start; index < text.length; index++) {
		if ("([{".includes(text[index])) depth++;
		else if (")]}".includes(text[index]) && --depth === 0) return index;
	}
	return -1;
}

/**
 * Each projection a source reads `.rows` from without its reader module or `expandRows`. It
 * follows a projection the source parses: a default import or a dynamic `import()` of the file, a
 * `JSON.parse` of its bytes read by path, directly, through a variable or through a local helper,
 * and `Bun.file(<path>).json()`. It catches `.rows` and `["rows"]` read from such a value, through
 * a name it is bound to, through any `as` cast or a module's `default`, and a destructured `rows`.
 * A textual check: a read that reaches the bytes some other way is caught only by the round trips.
 */
function rawRowReads(input: string): BrowserProjection[] {
	const source = stripComments(input);
	const named = (expression: string) =>
		(Object.keys(browserProjections) as BrowserProjection[]).find((name) => {
			const { file: projection, path } = browserProjections[name];
			return expression.includes(projection) || new RegExp(`\\b${path}\\b`).test(expression);
		});
	const read = new Set<BrowserProjection>();
	const parsed = new Map<string, BrowserProjection>();
	/** The text after a cast's type, which ends at a closing bracket, `;`, `,` or a line end. */
	const afterType = (rest: string) => {
		let depth = 0;
		for (let index = 0; index < rest.length; index++) {
			if ("<([{".includes(rest[index])) depth++;
			else if (">)]}".includes(rest[index]) && depth > 0) depth--;
			else if (depth === 0 && ");,\n".includes(rest[index])) return rest.slice(index);
		}
		return "";
	};
	/** Whether `rows` is read from the value that ends at `index`, through any casts. */
	const readsRowsAt = (index: number) => {
		let rest = source.slice(index);
		for (let cast = rest.match(/^[\s)]*as\s+/); cast; cast = rest.match(/^[\s)]*as\s+/))
			rest = afterType(rest.slice(cast[0].length));
		return /^[\s)]*(?:\??\.default\b[\s)]*)?(?:\??\.rows\b|(?:\?\.)?\[\s*["'`]rows["'`]\s*\])/.test(
			rest,
		);
	};
	/** A destructuring pattern: a `rows` key reads the rows, and a module's `default` binds a name. */
	const destructured = (pattern: string, projection: BrowserProjection) => {
		if (pattern.split(",").some((part) => /^["']?rows["']?$/.test(part.split(/[:=]/)[0].trim())))
			read.add(projection);
		const module = pattern.match(/\bdefault\s*:\s*(\w+)/);
		if (module) parsed.set(module[1], projection);
	};
	/** A parsed projection from `start` to `end`: its rows read straight away, or it is bound. */
	const parsedAt = (start: number, end: number, projection: BrowserProjection) => {
		if (readsRowsAt(end)) read.add(projection);
		const before = source.slice(0, start);
		const value = String.raw`\s*=\s*\(?\s*(?:await\s+)?\(?\s*$`;
		const assigned = before.match(new RegExp(String.raw`(?:const|let|var)\s+(\w+)${value}`));
		if (assigned) parsed.set(assigned[1], projection);
		const pattern = before.match(new RegExp(String.raw`(?:const|let|var)\s*\{([^}]*)\}${value}`));
		if (pattern) destructured(pattern[1], projection);
	};
	/** Each call that `callee` (a pattern ending at its open parenthesis) starts: its span and argument. */
	const calls = (callee: string) =>
		[...source.matchAll(new RegExp(callee, "g"))].map((match) => {
			const open = (match.index ?? 0) + match[0].length - 1;
			const close = closing(source, open);
			return {
				start: match.index ?? 0,
				end: close + 1,
				argument: source.slice(open + 1, close).trim(),
			};
		});
	for (const [, name, specifier] of source.matchAll(/import\s+(\w+)\s+from\s+["']([^"']+)["']/g)) {
		const projection = named(specifier);
		if (projection) parsed.set(name, projection);
	}
	// Bytes read into a variable, then parsed.
	const bytes = new Map<string, BrowserProjection>();
	for (const { start, argument } of calls(String.raw`\breadFileSync\(`)) {
		const name = source.slice(0, start).match(/(?:const|let|var)\s+(\w+)\s*=\s*$/);
		const projection = named(argument);
		if (name && projection) bytes.set(name[1], projection);
	}
	// A local helper that parses whatever path it is given, and whether it reads the rows itself.
	const helpers = new Map<string, boolean>();
	for (const { start, end, argument } of calls(String.raw`JSON\.parse\(`)) {
		const projection = argument.startsWith("readFileSync(") ? named(argument) : bytes.get(argument);
		if (projection) parsedAt(start, end, projection);
		else if (argument.startsWith("readFileSync(")) {
			const helper = source
				.slice(0, start)
				.match(/(?:const|let|var)\s+(\w+)\s*=\s*\(([^)]*)\)[^=;]*=>[^;]*$/);
			if (helper) helpers.set(helper[1], readsRowsAt(end));
		}
	}
	for (const { start, end, argument } of calls(String.raw`\bimport\s*\(`)) {
		const projection = named(argument);
		if (projection) parsedAt(start, end, projection);
	}
	for (const { start, end, argument } of calls(String.raw`\bBun\.file\(`)) {
		const projection = named(argument);
		const json = source.slice(end).match(/^\s*\.json\(\s*\)/);
		if (projection && json) parsedAt(start, end + json[0].length, projection);
	}
	for (const [helper, readsRows] of helpers)
		for (const { start, end, argument } of calls(String.raw`\b${helper}\(`)) {
			const projection = named(argument);
			if (projection && readsRows) read.add(projection);
			else if (projection) parsedAt(start, end, projection);
		}
	for (const [name, projection] of parsed) {
		for (const use of source.matchAll(new RegExp(String.raw`(?<![.\w$])${name}\b`, "g")))
			if (readsRowsAt((use.index ?? 0) + name.length)) read.add(projection);
		for (const [, pattern] of source.matchAll(
			new RegExp(String.raw`(?:const|let|var)\s*\{([^}]*)\}\s*=\s*${name}\b`, "g"),
		))
			destructured(pattern, projection);
	}
	return [...read].sort();
}

/**
 * Readers of a projection's raw `.rows`, each switched to its reader module's rows by the task
 * that tabulates that projection (the client trim). Empty, the check guards later projections.
 */
const pendingRawReaders: string[] = [];

test("no file reads a browser projection's rows except through its reader", () => {
	const readers = new Set(Object.values(browserProjections).map(({ reader }) => readerOf(reader)));
	const found = sourcesUnder("src", "scripts", "tests/browser")
		.filter((file) => !readers.has(file))
		.flatMap((file) =>
			rawRowReads(readFileSync(join(root, file), "utf8")).map(
				(projection) => `${file} ${projection}`,
			),
		);
	expect(found).toEqual(pendingRawReaders);
	// It reads every source file once per projection: slow on a loaded host.
}, 30_000);

describe("the raw-row check", () => {
	// `@image` stands for the image projection's path and `@image.json` for its file, so this file's
	// own scan never reads the synthetic sources as reads.
	const filled = (source: string) =>
		source.replace(/@(\w+)(\.json)?/g, (_, name: BrowserProjection, json?: string) =>
			json ? browserProjections[name].file : browserProjections[name].path,
		);
	const imported = (name = "projection") =>
		`import ${name} from "../../src/lib/shared/media-catalog/@image.json";\n`;
	const parser = 'const read = (path: URL) => JSON.parse(readFileSync(path, "utf8"));\n';
	test.each<[string, string, BrowserProjection[]]>([
		["a default import", `${imported()}projection.rows;`, ["image"]],
		["a parse", 'JSON.parse(readFileSync(@image, "utf8")).rows;', ["image"]],
		[
			"a parse bound to a name",
			'const file = JSON.parse(readFileSync(@picker, "utf8")) as Tabulated;\nfile?.rows;',
			["picker"],
		],
		[
			"a parse of bytes in a variable",
			'const text = readFileSync(@formats, "utf8");\nJSON.parse(text).rows;',
			["formats"],
		],
		[
			"a parse of bytes in a var",
			'var text = readFileSync(@formats, "utf8");\nJSON.parse(text).rows;',
			["formats"],
		],
		[
			"a parse of bytes read by a nested path",
			'const text = readFileSync(resolve(dir(), @image), "utf8");\nJSON.parse(text).rows;',
			["image"],
		],
		["a helper's parse", `${parser}const file = read(@video);\nfile.rows;`, ["video"]],
		[
			"a helper that reads the rows",
			'const rowsOf = (path: URL) => JSON.parse(readFileSync(path, "utf8")).rows;\nrowsOf(@image);',
			["image"],
		],
		["an import destructured", `${imported()}const { revision, rows } = projection;`, ["image"]],
		[
			"a parse destructured",
			'const { rows: queued } = JSON.parse(readFileSync(@image, "utf8"));',
			["image"],
		],
		["a bracket read", `${imported()}projection["rows"];`, ["image"]],
		[
			"a bracket read of a parse",
			"JSON.parse(readFileSync(@picker, \"utf8\"))?.['rows'];",
			["picker"],
		],
		[
			"a cast with a space",
			'(JSON.parse(readFileSync(@image, "utf8")) as Record<string, unknown>).rows;',
			["image"],
		],
		[
			"a name cast with a space",
			`${imported()}(projection as Record<string, readonly unknown[]>).rows;`,
			["image"],
		],
		["a helper call chained to its rows", `${parser}read(@picker).rows;`, ["picker"]],
		[
			"a dynamic import",
			'(await import("../../src/lib/shared/media-catalog/@video.json")).default.rows;',
			["video"],
		],
		[
			"a dynamic import's default bound to a name",
			'const { default: file } = await import("./@formats.json");\nfile.rows;',
			["formats"],
		],
		[
			"a dynamic import bound to a name",
			'const module = await import("./@picker.json", { with: { type: "json" } });\nmodule.default.rows;',
			["picker"],
		],
		["Bun.file's parse", "(await Bun.file(@image).json()).rows;", ["image"]],
		[
			"Bun.file's parse destructured",
			"const { rows } = await Bun.file(@picker).json();",
			["picker"],
		],
		[
			"Bun.file's parse bound to a name",
			"const file = await Bun.file(@formats).json();\nfile[`rows`];",
			["formats"],
		],
		["another field of an import", `${imported()}projection.revision;`, []],
		["another field destructured", `${imported()}const { revision, tables } = projection;`, []],
		[
			"another field of a cast parse",
			'(JSON.parse(readFileSync(@image, "utf8")) as Record<string, unknown>).shared;',
			[],
		],
		["another field by brackets", `${imported()}projection["shared"];`, []],
		["a property named like the import", `${imported()}other.projection.rows;`, []],
		["the rows expanded", `${imported()}expandRows(projection);`, []],
		["a commented read", `${imported()}// projection.rows;\n/* projection.rows */`, []],
		["a helper's parse of another file", `${parser}read(otherPath).rows;`, []],
		["a dynamic import of another file", '(await import("./other.json")).default.rows;', []],
		["Bun.file's parse of another file", "(await Bun.file(otherPath).json()).rows;", []],
		["Bun.file's bytes", "(await Bun.file(@image).text()).length;", []],
		[
			"the reader's rows",
			'import { queueRows } from "../../src/lib/shared/media-catalog/image-queue";\nqueueRows.length;',
			[],
		],
	])("%s", (_, source, expected) => {
		expect(rawRowReads(filled(source))).toEqual(expected);
	});
});

test("the rows derive whether the formats projection is missing or stale", () => {
	const run = (contents: string | null) => {
		const directory = mkdtempSync(join(tmpdir(), "siluet-derive-"));
		const plugin = join(directory, "formats-plugin.ts");
		writeFileSync(
			plugin,
			`Bun.plugin({ name: "formats", setup(build) { build.onLoad({ filter: /poyo-formats\\.json$/ }, () => { ${
				contents === null
					? 'throw new Error("poyo-formats.json is missing");'
					: `return { contents: ${JSON.stringify(contents)}, loader: "json" };`
			} }); } });`,
		);
		try {
			return Bun.spawnSync(
				[
					process.execPath,
					"--preload",
					plugin,
					"-e",
					'import { renderRows } from "./scripts/media-catalog/derive"; process.stdout.write(renderRows());',
				],
				{ cwd: root },
			);
		} finally {
			rmSync(directory, { recursive: true, force: true });
		}
	};
	for (const contents of [null, '{"rows":[]}']) {
		const { exitCode, stdout } = run(contents);
		expect(exitCode).toBe(0);
		expect(stdout.toString()).toBe(committed);
	}
});

test("derivation reproduces the committed rows byte for byte, canonical and under 500 KB", () => {
	expect(renderRows()).toBe(committed);
	expect(`${canonicalJson(JSON.parse(committed))}\n`).toBe(committed);
	expect(Buffer.byteLength(committed)).toBeLessThan(500 * 1024);
});

const documented = ledger.providers.poyo.rows.filter((row) => row.contract === "documented");
test.each(["wan-2.7-image", "wan-2.7-image-pro"])(
	"%s sizes bind routing, presets, default and custom branch to the exact manual",
	(model) => {
		const url = `https://docs.poyo.ai/api-manual/image-series/${model.replace("2.7", "2-7")}.md`;
		const page = pinned.pages?.[url];
		const row = documented.find((candidate) => candidate.ids.includes(model));
		const entry = catalogSource.entries.find(
			(candidate) => candidate.model_id === model,
		) as unknown as CatalogEntry;
		const text = page?.constraints?.[model]?.size;
		if (!page || !row || !entry || !text) throw new Error(model);
		for (const source of ["catalog", "rest"] as const) {
			const changed = rows.map((row) =>
				row.model === model ? { ...row, [source]: "drift" } : row,
			);
			expect(staleBindings(changed)).toContain(`${model} size (${source} rule)`);
		}
		for (const change of [
			{ sha256: "drift" },
			...["is omitted", "is provided", "512x512", "Default value", "as an object"].map(
				(fragment) => ({ constraints: { [model]: { size: text.replace(fragment, "changed") } } }),
			),
		]) {
			const pages = { ...pinned.pages, [url]: { ...page, ...change } };
			expect(() => deriveRow(row, model, entry, { ...pinned, pages })).toThrow(
				"quotes page text its pinned review lacks",
			);
		}
	},
);

test.each(["flux-dev", "flux-schnell"])(
	"%s sizes require the pinned manual and its exact statements",
	(model) => {
		const url = `https://docs.poyo.ai/api-manual/image-series/${model}.md`;
		const page = pinned.pages?.[url];
		const row = documented.find((candidate) => candidate.ids.includes(model));
		const entry = catalogSource.entries.find(
			(candidate) => candidate.model_id === model,
		) as unknown as CatalogEntry;
		const text = page?.constraints?.[model]?.size;
		if (!page || !row || !entry || !text) throw new Error(model);
		for (const change of [
			{ sha256: "drift" },
			{ constraints: { [model]: { size: text.replace("1:1 HD", "1:1") } } },
			...(model === "flux-dev"
				? [{ constraints: { [model]: { size: text.replace("is ignored", "applies") } } }]
				: []),
		]) {
			const pages = { ...pinned.pages, [url]: { ...page, ...change } };
			expect(() => deriveRow(row, model, entry, { ...pinned, pages })).toThrow(
				"quotes page text its pinned review lacks",
			);
		}
	},
);

test("each documented Poyo.ai ID has one row whose D4 state is the ledger's", () => {
	expect(rows.map(({ model }) => model).sort()).toEqual(
		documented.flatMap((row) => row.ids).sort(),
	);
	for (const row of documented)
		for (const model of row.ids)
			expect(rows.find((derived) => derived.model === model)?.d4.d4 as string).toBe(
				row.d4 as string,
			);
});

test("the migrated ledger matches the inventory query: 62 closed-absent, 44 declared, 86 open-absent, 3 unknown", () => {
	// jq '[.providers.poyo.rows[] | select(.contract == "documented") | . as $r | .ids[]
	//   | "\($r.d4 // "-")/\($r.catalogD4 // "-")"] | group_by(.) | map({(.[0]): length}) | add'
	const groups: Record<string, number> = {};
	for (const row of documented)
		for (const _ of row.ids) {
			const key = `${row.d4 ?? "-"}/${("catalogD4" in row && row.catalogD4) || "-"}`;
			groups[key] = (groups[key] ?? 0) + 1;
		}
	// 31c3c39 adds four closed-absent IDs, and retired Seedance 1.5 Pro has no schema to read. The
	// four Flux 3.1 IDs (2026-12-10) are closed-absent. At c7d4ccd retired Veo 3.1 Fast and Quality
	// leave the catalog, their last schema, so they are unknown too.
	// 0460d4a adds two declared FLUX IDs and four closed-absent IDs.
	expect(groups).toEqual({
		"closed-absent/-": 62,
		"declared/-": 44,
		"open-absent/-": 86,
		"unknown/-": 3,
	});
	for (const provider of ["poyo", "toapis"] as const)
		for (const row of ledger.providers[provider].rows) {
			const fields = row as { d4?: string; catalogD4?: string };
			expect([...d4States, undefined]).toContain(fields.d4 as never);
			if (fields.catalogD4 !== undefined) {
				expect(fields.catalogD4).toBe("conflict");
				expect(fields.d4).toBe("contradiction");
			}
		}
});

test("translation leaves Queue when the route, D4, catalog input, API spec, guides or price basis change", () => {
	const { model, operation, guide } = translator;
	const row = ledger.providers.poyo.rows.find((r) => r.ids.includes(model));
	const entry = catalogSource.entries.find((c) => c.model_id === model) as unknown as CatalogEntry;
	if (!row || !entry) throw new Error("Missing translation evidence");
	const derive = (sources: RowSources) => deriveRow(row, model, entry, sources);
	const current = derive(pinned);
	expect(queueRow(current, operation)).toMatchObject({
		key: { model, operation },
		fields: [{ wire: "source_language", preselect: "auto" }, { wire: "target_language" }],
	});
	const changed = "0".repeat(64);
	for (const stale of [
		derive({ ...pinned, manifest: { ...pinned.manifest, [pinned.models[model].spec]: changed } }),
		...[guide, translator.page, translator.status].map(({ url }) =>
			derive({
				...pinned,
				pages: { ...pinned.pages, [url]: { outputs: {}, ...pinned.pages?.[url], sha256: changed } },
			}),
		),
		{ ...current, catalog: changed },
		{ ...current, basis: changed },
		{ ...current, route: "POST /another-route" },
		{ ...current, d4: { d4: "closed-absent" as const, closedBy: "both" as const } },
	])
		expect(typeof queueRow(stale, operation)).toBe("string");
});

test("the Gemini Omni Flash rows close in the catalog and stay open in the API schema", () => {
	for (const model of ["gemini-omni-1.1-flash", "gemini-omni-1.2-flash"])
		expect(rows.find((row) => row.model === model)?.d4).toEqual({
			d4: "closed-absent",
			closedBy: "catalog",
		});
	expect(rows.find((row) => row.model === "poyo-ai/image-translator")?.d4).toEqual({
		d4: "closed-absent",
		closedBy: "api",
	});
	// Pinned at ec73207, both Ideogram v4.6 IDs close in the catalog and the API schema.
	for (const model of ["ideogram-v4.6", "ideogram-v4.6-edit"]) {
		const row = rows.find((derived) => derived.model === model);
		expect(row?.d4).toEqual({ d4: "closed-absent", closedBy: "both" });
		expect(row?.catalog).toMatch(/^[0-9a-f]{64}$/);
		expect(row?.pending.join()).not.toContain("not in the pinned catalog");
	}
});

test("c7d4ccd lists Flux 3.1's four IDs, so they close in both schemas", () => {
	// The docs index listed their spec on 2026-12-10 before any catalog did, so until this re-pin
	// they read their OpenAPI input alone. picker.test.ts checks that only the two text IDs queue.
	for (const model of [
		"flux-3.1-fast/text-to-video",
		"flux-3.1/image-to-video",
		"flux-3.1/reference-to-video",
		"flux-3.1/text-to-video",
	]) {
		const row = rows.find((derived) => derived.model === model);
		expect([model, row?.category, row?.d4, row?.spec]).toEqual([
			model,
			"video",
			{ d4: "closed-absent", closedBy: "both" },
			"/api-manual/video-series/flux-3-1.json",
		]);
		expect(row?.catalog).toMatch(/^[0-9a-f]{64}$/);
		expect(row?.pending.join()).not.toContain("not in the pinned catalog");
	}
});

test("the eight IDs added at ec73207 without an OpenAPI spec close in both schemas once 31c3c39 adds their specs", () => {
	// No row reads the catalog alone. Veo 3.1 Fast and Quality did from their retirement, when they
	// left their spec (2026-12-10), until c7d4ccd dropped them from the catalog too.
	expect(rows.filter((row) => row.d4.catalogOnly)).toEqual([]);
	for (const model of ["veo3.1-fast", "veo3.1-quality"]) {
		const row = rows.find((derived) => derived.model === model);
		expect([model, row?.d4, row?.catalog, row?.pending[0]]).toEqual([
			model,
			{ d4: "unknown" },
			null,
			retiredReason,
		]);
	}
	for (const [model, spec] of [
		["ltx-2.5-fast", "/api-manual/video-series/ltx-2-5.json"],
		["ltx-2.5-pro", "/api-manual/video-series/ltx-2-5.json"],
		["recraft-v4.1", "/api-manual/image-series/recraft-v4-1.json"],
		["recraft-v4.1-flash", "/api-manual/image-series/recraft-v4-1.json"],
		["recraft-v4.1-pro", "/api-manual/image-series/recraft-v4-1.json"],
		["recraft-v4.1-pro-vector", "/api-manual/image-series/recraft-v4-1.json"],
		["recraft-v4.1-vector", "/api-manual/image-series/recraft-v4-1.json"],
		["sync-lipsync-3", "/api-manual/video-series/sync-lipsync-3.json"],
	]) {
		const row = rows.find((derived) => derived.model === model);
		expect([model, row?.d4, row?.spec]).toEqual([
			model,
			{ d4: "closed-absent", closedBy: "both" },
			spec,
		]);
		expect(row?.rest).toMatch(/^[0-9a-f]{64}$/);
	}
	// A palette is a creator option. Only the three raster models have reviewed RGB rules.
	for (const row of rows.filter((row) => row.model.startsWith("recraft-v4.1"))) {
		expect(row.inputs).toEqual([]);
		for (const field of ["colors", "background_color"]) {
			const option = row.options.find((o) => o.field === field);
			if (row.model.endsWith("-vector"))
				expect(option).toMatchObject({ kind: "construct", gap: { state: "pending" } });
			else {
				expect(option).toMatchObject({ kind: "color", optional: ["text-to-image"] });
				expect(option?.gap).toBeUndefined();
			}
		}
	}
	// Bria RMBG 3.0 has a spec, and both sources close its input.
	expect(rows.find((row) => row.model === "bria-rmbg-3.0")?.d4).toEqual({
		d4: "closed-absent",
		closedBy: "both",
	});
});

test("a documented ID the pinned catalog lacks is pending and takes the REST state alone", () => {
	const row = deriveRow(
		{ media: "image", route: "POST /api/generate/submit", operations: ["text-to-image"] },
		"ideogram-v4.6",
		undefined,
	);
	expect(row).toMatchObject({
		d4: { d4: "closed-absent", closedBy: "api" },
		catalog: null,
		basis: null,
	});
	expect(row.pending[0]).toBe("not in the pinned catalog");
});

test("verified representatives are cross-checked and never rewritten", () => {
	expect(() => crossCheck(rows, optionsOf(rows))).not.toThrow();
	const tampered = optionsOf(rows).map((entry) =>
		entry.key.model === "seedream-5.5"
			? { ...entry, offered: { ...entry.offered, resolution: { values: ["1K", "4K"] } } }
			: entry,
	);
	expect(() => crossCheck(rows, tampered)).toThrow('seedream-5.5 resolution offers ["4K"]');
	const undeclared = rows.map((row) =>
		row.model === "h3-max" ? { ...row, d4: { d4: "open-absent" as const } } : row,
	);
	expect(() => crossCheck(undeclared, optionsOf(undeclared))).toThrow("h3-max disagrees");
});

test("a representative is matched by model and operation, and an edit key's offer is its edit row's", () => {
	const editKey = {
		provider: "poyo",
		model: "minimax-h3-image",
		route: "POST /api/generate/submit",
		operation: "reference-image-edit",
	} as const;
	const textKey = { ...editKey, operation: "text-to-image" } as const;
	const edit = derivedOffered(rows, editKey).offered;
	const text = derivedOffered(rows, textKey).offered;
	// The edit row has no prompt expansion; the text-to-image row does.
	expect(Object.keys(edit).sort()).toEqual(["output_format", "prompt", "resolution", "size"]);
	expect(Object.keys(text)).toContain("enable_prompt_expansion");
	const closed = { d4: "closed-absent", closedBy: "both" } as const;
	const representative = (key: typeof editKey | typeof textKey) => ({
		key,
		classes: [],
		profile: "fixture",
		evidence: closed,
	});
	const checked = [{ key: editKey, offered: edit }];
	// Registered for its own operation, the edit cross-checks; a text-to-image entry vouches for
	// nothing on the edit, which then reads as a declared row and disagrees.
	expect(() => crossCheck(rows, checked, [representative(editKey)])).not.toThrow();
	expect(() => crossCheck(rows, checked, [representative(textKey)])).toThrow(
		"minimax-h3-image disagrees",
	);
});

test("a ToAPIs entry of a Poyo.ai ID has an independent offer and cross-check", () => {
	const toapisKey = {
		provider: "toapis",
		model: "minimax-h3-image",
		route: "POST /v1/images/generations",
		operation: "text-to-image",
	} as const;
	expect(derivedOffered(rows, toapisKey)).toMatchObject({
		offered: { size: { values: ["auto"], custom: true } },
	});
	// A ToAPIs entry that disagrees with the Poyo.ai row of the same ID is not Poyo.ai's to check.
	const verified = [...optionsOf(rows), { key: toapisKey, offered: { size: { values: ["9:9"] } } }];
	const toapisRepresentative = {
		key: toapisKey,
		classes: [],
		profile: "fixture",
		evidence: { d4: "open-absent" },
	} as const;
	expect(() =>
		crossCheck(rows, verified, [...derivedVerifiedOperations, toapisRepresentative]),
	).not.toThrow();
});

test("derived rows record constructs, contradictions and unknowns, and nothing queues", () => {
	const option = (model: string, field: string) =>
		rows.find((row) => row.model === model)?.options.find((item) => item.field === field);
	expect(option("gpt-image-2.6-fixed", "resolution")?.gap).toMatchObject({
		state: "unknown",
		question: 7,
	});
	expect(option("gpt-image-2.6-fixed", "resolution")?.default).toEqual({
		state: "unresolved",
		reason: "one source",
	});
	for (const field of ["protect_text", "synthesis_on_image", "translate_on_image"])
		expect(option("poyo-ai/image-translator", field)?.gap?.question).toBe(7);
	expect(option("seedream-4.5", "n")?.disputed).toEqual({
		catalog: { minimum: 1, maximum: 15 },
		api: { minimum: 1, maximum: 6 },
	});
	expect(option("flux-3-klein", "size")?.kind).toBe("rule");
	expect(option("wan-2.7-image", "size")?.kind).toBe("rule");
	// G6's rules type mai-image-2.7's patterned size and minimax-h3-image's prose size.
	expect(option("mai-image-2.7", "size")?.kind).toBe("rule");
	expect(option("minimax-h3-image", "size")?.kind).toBe("rule");
	expect(option("mai-image-2.7", "size")?.gap).toBeUndefined();
	// Only text has a reviewed ratio. The shared row still describes the frame operations.
	expect(option("kling-2.5-turbo-pro", "aspect_ratio")).toEqual({
		field: "aspect_ratio",
		kind: "prose",
		domain: {},
		default: { state: "unresolved", reason: "missing" },
		gap: { state: "unknown", reason: "domain not documented", question: 11 },
	});
	expect(option("seedance-2.5", "prompt")?.gap).toMatchObject({ question: 10 });
	// At ec73207 the catalog lists kling-4.0's dynamic_range and both sources agree on 4k.
	expect(option("kling-4.0", "dynamic_range")).toBeDefined();
	expect(option("kling-4.0", "dynamic_range")?.gap?.question).not.toBe(7);
	for (const model of ["kling-4.0", "seedance-2.5"])
		expect(option(model, "resolution")?.disputed).toBeUndefined();
	const kling = rows.find((row) => row.model === "kling-4.0");
	expect(kling?.pending).toEqual([]);
	const held = ["schema uses oneOf in allOf, items in allOf, const in allOf, x-server-validation"];
	expect(kling?.operationPending).toEqual({
		"video-edit": held,
		"multi-shot-video-generation": held,
	});
	expect(rows.find((row) => row.model === "vidu-q4")?.pending).toEqual([]);
	expect(JSON.stringify(rows)).not.toMatch(/"queue"|"eligible"/);
});

test("a verified enum choice needs documented values", () => {
	const valueless = rows.map((row) =>
		row.model === "seedream-5.5"
			? {
					...row,
					options: row.options.map((option) =>
						option.field === "resolution" ? { ...option, domain: {} } : option,
					),
				}
			: row,
	);
	expect(() => crossCheck(valueless, optionsOf(valueless))).toThrow(
		"seedream-5.5 resolution offers",
	);
});

describe("fixture rows", () => {
	const ledgerRow = {
		media: "image",
		route: "POST /api/generate/submit",
		operations: ["text-to-image"],
	};
	// A video row needs no one-output evidence, so its pending reasons are the schema's alone.
	const videoRow = { ...ledgerRow, media: "video", operations: ["text-to-video"] };
	const entry = (input_schema: Schema, extra: Partial<CatalogEntry> = {}): CatalogEntry => ({
		model_id: "fixture",
		category: "text2img",
		status: "stable",
		service_type: "generate",
		execution_mode: "async",
		input_schema,
		billing: { type: "fixed" },
		...extra,
	});
	const prompt = { type: "string", maxLength: 100 };
	const declared = {
		type: "object",
		required: ["prompt"],
		properties: { prompt, enable_safety_checker: { type: "boolean" } },
	};
	const none: RowSources = { models: {}, schemas: {}, rules: [] };
	const withApi = (input: Schema): RowSources => ({
		models: { fixture: { input: "api", spec: "/fixture.json" } },
		schemas: { api: input },
		rules: [],
	});

	test("a declared fixture with a valid minimal request has nothing pending", () => {
		expect(deriveRow(videoRow, "fixture", entry(declared), none)).toMatchObject({
			d4: { d4: "declared", catalogOnly: true },
			pending: [],
		});
	});
	test("no valid minimal request keeps the row pending", () => {
		const impossible = {
			...declared,
			properties: {
				...declared.properties,
				prompt: { type: "string", minLength: 5, maxLength: 2 },
			},
		};
		expect(deriveRow(videoRow, "fixture", entry(impossible), none).pending).toEqual([
			"no valid minimal request: catalog: prompt is longer than 2 characters",
		]);
	});
	test("an unsupported construct on a required input keeps the row pending", () => {
		const constant = {
			...declared,
			properties: { ...declared.properties, prompt: { type: "string", const: "x" } },
		};
		expect(deriveRow(videoRow, "fixture", entry(constant), none).pending).toEqual([
			"required input uses prompt const",
		]);
	});
	test("a route other than generate/async keeps the row pending", () => {
		expect(
			deriveRow(videoRow, "fixture", entry(declared, { execution_mode: "sync" }), none).pending,
		).toEqual(["service generate/sync"]);
		expect(
			deriveRow(videoRow, "fixture", entry(declared, { service_type: "chat" }), none).pending,
		).toEqual(["service chat/async"]);
	});
	test("a D4 contradiction keeps the row pending", () => {
		const closedApi = {
			type: "object",
			required: ["prompt"],
			properties: { prompt },
			additionalProperties: false,
		};
		const row = deriveRow(videoRow, "fixture", entry(declared), withApi(closedApi));
		expect(row.d4).toEqual({ d4: "contradiction" });
		expect(row.pending).toEqual(["D4 contradiction"]);
	});
	test("n is a count only under the description convention", () => {
		const counted = (description: string) =>
			deriveRow(
				ledgerRow,
				"fixture",
				entry({
					...declared,
					properties: {
						...declared.properties,
						n: { type: "integer", minimum: 1, maximum: 4, description },
					},
				}),
				none,
			).options.find((option) => option.field === "n")?.kind;
		expect(counted("Number of output images.")).toBe("count");
		expect(counted("Number of images to generate (1-4).")).toBe("count");
		expect(counted("Noise steps.")).toBe("integer");
	});

	const sized = {
		...declared,
		properties: {
			...declared.properties,
			size: {
				type: "string",
				description: "A ratio, or exact pixels.",
				oneOf: [{ enum: ["1:1"] }, { pattern: "^\\d+x\\d+$" }],
			},
		},
	};
	const sizeRule = (source: "catalog" | "rest", quote = "exact pixels"): ReviewedRule => ({
		id: `fixture-size-${source}`,
		model: "fixture",
		source,
		schemaSha256: sha256(canonicalJson(sized)),
		field: "size",
		constructs: ["oneOf"],
		quote,
		check: () => null,
	});
	const ruled = (...rules: ReviewedRule[]) =>
		deriveRow(ledgerRow, "fixture", entry(sized), { ...none, rules }).options.find(
			(option) => option.field === "size",
		);
	test("a rule reviewed for the REST input never covers the catalog's construct", () => {
		expect(ruled(sizeRule("catalog"))).toMatchObject({ kind: "rule" });
		expect(ruled(sizeRule("catalog"))?.gap).toBeUndefined();
		expect(ruled(sizeRule("rest"))).toMatchObject({
			kind: "construct",
			gap: { state: "pending", reason: "uses oneOf" },
		});
	});
	test("a rule or an override whose quote its field's description lacks fails derivation", () => {
		expect(() => ruled(sizeRule("catalog", "exact pixels only"))).toThrow(
			"fixture-size-catalog quotes text its field's description lacks",
		);
		const override = (quote: string, field = "size"): RowSources => ({
			...none,
			rules: [sizeRule("catalog")],
			overrides: [
				{
					model: "fixture",
					operation: "text-to-image",
					field,
					schemaSha256: sha256(canonicalJson(sized)),
					excludes: ["1:1"],
					quote,
				},
			],
		});
		expect(() => deriveRow(ledgerRow, "fixture", entry(sized), override("A ratio"))).not.toThrow();
		expect(() => deriveRow(ledgerRow, "fixture", entry(sized), override("A square"))).toThrow(
			"The fixture size override quotes text its field's description lacks",
		);
		expect(() =>
			deriveRow(ledgerRow, "fixture", entry(sized), override("A ratio", "aspect")),
		).toThrow("The fixture aspect override quotes text its field's description lacks");
	});
	test("a hash- and quote-bound rule with no construct types its field and supplies combinations", () => {
		const prose = {
			...declared,
			properties: {
				...declared.properties,
				size: { type: "string", description: "Presets: auto or 1:1. auto always uses 1K." },
				resolution: { type: "string", enum: ["1K", "2K"] },
			},
		};
		const typing = (quote: string, schemaSha256 = sha256(canonicalJson(prose))): ReviewedRule => ({
			id: "fixture-size-catalog",
			model: "fixture",
			source: "catalog",
			schemaSha256,
			field: "size",
			constructs: [],
			quote,
			check: (value) => (value === "auto" || value === "1:1" ? null : "is not a listed size"),
			values: ["auto", "1:1"],
			combinations: [{ when: { size: "auto" }, refuses: { resolution: ["2K"] } }],
		});
		const derived = (rule: ReviewedRule) =>
			deriveRow(ledgerRow, "fixture", entry(prose), { ...none, rules: [rule] });
		const row = derived(typing("auto always uses 1K"));
		expect(row.options.find((option) => option.field === "size")).toMatchObject({
			kind: "rule",
			domain: { values: ["auto", "1:1"] },
		});
		expect(row.combinations).toEqual([{ when: { size: "auto" }, refuses: { resolution: ["2K"] } }]);
		// A changed hash binds nothing: the field is prose again and nothing is combined.
		const stale = derived(typing("auto always uses 1K", "0".repeat(64)));
		expect(stale.options.find((option) => option.field === "size")?.kind).toBe("prose");
		expect(stale.combinations).toBeUndefined();
		expect(() => derived(typing("auto never uses 1K"))).toThrow(
			"fixture-size-catalog quotes text its field's description lacks",
		);
		// Constraints the check applies from a model page bind to the page's pinned digest and text.
		const url = "https://docs.poyo.ai/fixture.md";
		const paged = (quote: string, sha256 = "b".repeat(64)) =>
			deriveRow(ledgerRow, "fixture", entry(prose), {
				...none,
				rules: [{ ...typing("auto always uses 1K"), page: { url, sha256, quotes: [quote] } }],
				pages: {
					[url]: {
						sha256: "b".repeat(64),
						outputs: {},
						constraints: { fixture: { size: "Both dimensions must be divisible by 16" } },
					},
				},
			});
		expect(paged("divisible by 16").options.find((option) => option.field === "size")?.kind).toBe(
			"rule",
		);
		expect(() => paged("divisible by 32")).toThrow(
			"fixture-size-catalog quotes page text its pinned review lacks",
		);
		expect(() => paged("divisible by 16", "c".repeat(64))).toThrow(
			"fixture-size-catalog quotes page text its pinned review lacks",
		);
	});
	test("a reviewed count note whose description changed fails derivation", () => {
		const counted = (description: string) =>
			deriveRow(
				ledgerRow,
				"kling-4.0-image",
				entry({
					...declared,
					properties: {
						...declared.properties,
						n: { type: "integer", minimum: 1, maximum: 10, description },
					},
				}),
				none,
			);
		expect(counted(countNotes["kling-4.0-image n"]).options[0]).toMatchObject({
			field: "n",
			kind: "count",
		});
		expect(() => counted("Number of images, from 1 to 10.")).toThrow(
			"The kling-4.0-image n count note no longer matches its description",
		);
	});
	test("an output format Gallery cannot save, or one without a typed enum, is pending with its reason", () => {
		const formatted = (output_format: Schema) =>
			deriveRow(
				ledgerRow,
				"fixture",
				entry({ ...declared, properties: { ...declared.properties, output_format } }),
				none,
			).options.find((option) => option.field === "output_format")?.gap;
		expect(formatted({ type: "string", enum: ["gif"] })).toEqual({
			state: "pending",
			reason: "Gallery saves none of its output formats",
		});
		expect(formatted({ type: "integer", enum: [1, 2] })).toEqual({
			state: "pending",
			reason: "output format is not a typed enum",
		});
		expect(formatted({ type: "string", enum: ["png", "gif"] })).toBeUndefined();
	});
	describe("one output per request", () => {
		const counted = {
			...declared,
			properties: {
				...declared.properties,
				n: { type: "integer", minimum: 1, maximum: 4, description: "Number of output images." },
			},
		};
		const info = "The Fixture API generates one image from text.";
		const sources = (outputNotes: RowSources["outputNotes"], extra: Partial<RowSources> = {}) => ({
			...withApi(declared),
			descriptions: { "/fixture.json": info },
			manifest: { "/fixture.json": "a".repeat(64) },
			pages: { "https://docs.poyo.ai/fixture.md": { sha256: "b".repeat(64), outputs: {} } },
			outputNotes,
			...extra,
		});
		const infoNote = (
			quote = "generates one image from text",
			sha256 = "a".repeat(64),
			operation = "text-to-image",
		) => ({
			model: "fixture",
			operation,
			quote,
			source: { kind: "openapi-info" as const, spec: "/fixture.json", sha256 },
		});
		const both = { ...ledgerRow, operations: ["text-to-image", "reference-image-edit"] };
		test("a count field that accepts 1 sends n: 1 on each evaluated operation", () => {
			const row = deriveRow(both, "fixture", entry(counted), withApi(counted));
			expect(row.counts).toEqual({ "text-to-image": 1, "reference-image-edit": 1 });
			expect(row.outputPending).toBeUndefined();
			expect(row.pending).toEqual([]);
		});
		test("a one-output quote in the spec's info.description gives count null", () => {
			const row = deriveRow(ledgerRow, "fixture", entry(declared), sources([infoNote()]));
			expect(row.counts).toEqual({ "text-to-image": null });
			expect(row.pending).toEqual([]);
		});
		test("a text-to-image note never qualifies an edit, which needs a note for its own operation", () => {
			const row = deriveRow(both, "fixture", entry(declared), sources([infoNote()]));
			expect(row.counts).toEqual({ "text-to-image": null });
			expect(row.outputPending).toEqual({ "reference-image-edit": "no evidence of one output" });
			// The edit's reason is its own: the row and its text-to-image stay unblocked.
			expect(row.pending).toEqual([]);
			const edit = infoNote("generates one image from text", undefined, "reference-image-edit");
			expect(
				deriveRow(both, "fixture", entry(declared), sources([infoNote(), edit])).counts,
			).toEqual({ "text-to-image": null, "reference-image-edit": null });
		});
		test("a quote the bound description lacks fails; a changed spec digest makes it stale", () => {
			expect(() =>
				deriveRow(ledgerRow, "fixture", entry(declared), sources([infoNote("one output")])),
			).toThrow("The fixture text-to-image output note quotes text its source lacks");
			const stale = deriveRow(
				ledgerRow,
				"fixture",
				entry(declared),
				sources([infoNote(undefined, "c".repeat(64))]),
			);
			expect(stale.counts).toBeUndefined();
			expect(stale.outputPending).toEqual({ "text-to-image": "no evidence of one output" });
		});
		test("a page note counts only while the page review records its quote at the bound digest", () => {
			const pageNote = (sha256: string, operation = "text-to-image") => ({
				model: "fixture",
				operation,
				quote: "Each request returns a single image.",
				source: { kind: "page" as const, url: "https://docs.poyo.ai/fixture.md", sha256 },
			});
			const reviewed = {
				"https://docs.poyo.ai/fixture.md": {
					sha256: "b".repeat(64),
					outputs: {
						fixture: {
							"text-to-image": "Each request returns a single image.",
							"reference-image-edit": "Each request returns a single image.",
						},
					},
				},
			};
			expect(
				deriveRow(
					both,
					"fixture",
					entry(declared),
					sources([pageNote("b".repeat(64)), pageNote("b".repeat(64), "reference-image-edit")], {
						pages: reviewed,
					}),
				).counts,
			).toEqual({ "text-to-image": null, "reference-image-edit": null });
			// A page whose digest differs from the pinned one qualifies nothing.
			expect(
				deriveRow(
					ledgerRow,
					"fixture",
					entry(declared),
					sources([pageNote("d".repeat(64))], { pages: reviewed }),
				).outputPending,
			).toEqual({ "text-to-image": "no evidence of one output" });
			expect(() =>
				deriveRow(ledgerRow, "fixture", entry(declared), sources([pageNote("b".repeat(64))])),
			).toThrow("The fixture text-to-image output note quotes text its source lacks");
			// A quote the review records for another operation never stands for this one.
			const textOnly = {
				"https://docs.poyo.ai/fixture.md": {
					sha256: "b".repeat(64),
					outputs: { fixture: { "text-to-image": "Each request returns a single image." } },
				},
			};
			expect(() =>
				deriveRow(
					both,
					"fixture",
					entry(declared),
					sources([pageNote("b".repeat(64), "reference-image-edit")], { pages: textOnly }),
				),
			).toThrow("The fixture reference-image-edit output note quotes text its source lacks");
		});
		test("a page reviewed and silent on one operation's count names that review in its reason", () => {
			const silent = {
				"https://docs.poyo.ai/fixture.md": {
					sha256: "b".repeat(64),
					outputs: { fixture: { "reference-image-edit": "silent" } },
				},
			};
			expect(
				deriveRow(both, "fixture", entry(declared), sources([infoNote()], { pages: silent }))
					.outputPending,
			).toEqual({ "reference-image-edit": "no evidence of one output (page reviewed, silent)" });
		});
		test("an image row without either is pending per operation, and so is a video row's text-to-video", () => {
			const row = deriveRow(ledgerRow, "fixture", entry(declared), none);
			expect(row.pending).toEqual([]);
			expect(row.outputPending).toEqual({ "text-to-image": "no evidence of one output" });
			const video = { ...ledgerRow, media: "video", operations: ["text-to-video"] };
			const clip = deriveRow(video, "fixture", entry(declared), none);
			expect(clip.pending).toEqual([]);
			// G7 evaluates text-to-video; the other video modes wait for their slices.
			expect(clip.outputPending).toEqual({ "text-to-video": "no evidence of one output" });
			expect(clip.counts).toBeUndefined();
		});
		test("closed-absent text and edits are evaluated, but a fixture has no qualified mask mode", () => {
			const closed = { ...declared, properties: { prompt }, additionalProperties: false };
			const missing = "no evidence of one output";
			expect(deriveRow(both, "fixture", entry(closed), none).outputPending).toEqual({
				"text-to-image": missing,
				"reference-image-edit": missing,
			});
			for (const operation of [
				"mask-image-edit",
				"localized-mask-image-edit",
				"sequential-image-set",
				"text-to-svg",
				"text-to-gif",
			]) {
				const later = { ...ledgerRow, operations: [operation] };
				expect(deriveRow(later, "fixture", entry(closed), none).outputPending).toBeUndefined();
				expect(deriveRow(later, "fixture", entry(declared), none).outputPending).toBeUndefined();
			}
			const removal = { ...ledgerRow, operations: ["image-background-removal"] };
			expect(deriveRow(removal, "fixture", entry(closed), none).outputPending).toEqual({
				"image-background-removal": missing,
			});
		});
		test("a schema note binds its source's top-level description at that schema's digest", () => {
			const described = { ...declared, description: "Generate one image, or edit references." };
			const digest = sha256(canonicalJson(described));
			const schemaNote = (sha: string, quote = "Generate one image", source = "catalog") => ({
				model: "fixture",
				operation: "text-to-image",
				quote,
				source: { kind: "schema" as const, source: source as "catalog" | "rest", sha256: sha },
			});
			const at = (notes: RowSources["outputNotes"]) =>
				deriveRow(both, "fixture", entry(described), { ...none, outputNotes: notes });
			// It qualifies only its own operation.
			expect(at([schemaNote(digest)]).counts).toEqual({ "text-to-image": null });
			expect(at([schemaNote(digest)]).outputPending).toEqual({
				"reference-image-edit": "no evidence of one output",
			});
			// A changed schema makes it stale; a quote the description lacks fails.
			expect(at([schemaNote("c".repeat(64))]).counts).toBeUndefined();
			expect(() => at([schemaNote(digest, "Generate two images")])).toThrow(
				"The fixture text-to-image output note quotes text its source lacks",
			);
			// A REST note binds the OpenAPI input's digest, never the catalog's.
			expect(at([schemaNote(digest, undefined, "rest")]).counts).toBeUndefined();
			const rest = deriveRow(both, "fixture", entry(declared), {
				...withApi(described),
				outputNotes: [schemaNote("api", undefined, "rest")],
			});
			expect(rest.counts).toEqual({ "text-to-image": null });
		});
		test("a billing note binds the catalog entry's billing statement at the row's price basis", () => {
			const billing = {
				type: "fixed",
				formula: "credits per request; each request returns exactly one image",
			};
			const basis = sha256(canonicalJson({ billing, input_schema: declared }));
			const billingNote = (sha: string, quote = "each request returns exactly one image") => ({
				model: "fixture",
				operation: "text-to-image",
				quote,
				source: { kind: "billing" as const, sha256: sha },
			});
			const at = (notes: RowSources["outputNotes"], extra: Partial<CatalogEntry> = { billing }) =>
				deriveRow(ledgerRow, "fixture", entry(declared, extra), { ...none, outputNotes: notes });
			expect(at([billingNote(basis)]).counts).toEqual({ "text-to-image": null });
			expect(at([billingNote(basis)]).basis).toBe(basis);
			// A changed billing record changes the basis, so the note is stale.
			expect(
				at([billingNote(basis)], { billing: { ...billing, credits: 2 } }).outputPending,
			).toEqual({ "text-to-image": "no evidence of one output" });
			expect(() => at([billingNote(basis, "returns two images")])).toThrow(
				"The fixture text-to-image output note quotes text its source lacks",
			);
		});
	});
	test("a field only one source owns is never found on the other's prototype", () => {
		const closed = { ...declared, additionalProperties: false };
		const own = (properties: string) =>
			JSON.parse(
				`{"type":"object","required":["prompt"],"properties":{"prompt":{"type":"string","maxLength":100},${properties}}}`,
			) as Schema;
		const apiOnly = deriveRow(
			ledgerRow,
			"fixture",
			entry(closed),
			withApi(own('"constructor":{"type":"string","enum":["a"]}')),
		);
		expect(apiOnly.options.find((option) => option.field === "constructor")).toMatchObject({
			kind: "enum",
			gap: { state: "unknown", question: 7 },
		});
		const catalogOnly = deriveRow(
			ledgerRow,
			"fixture",
			entry(own('"valueOf":{"type":"string","enum":["a"]}')),
			withApi({
				type: "object",
				required: ["prompt"],
				properties: { prompt },
				additionalProperties: false,
			}),
		);
		expect(catalogOnly.options.find((option) => option.field === "valueOf")).toMatchObject({
			kind: "enum",
			gap: { state: "unknown", question: 7 },
		});
	});
});

test("the pinned rows' one-output evidence, per operation: count fields, info quotes, and the pages", () => {
	const row = (model: string) => rows.find((candidate) => candidate.model === model);
	const edit = "reference-image-edit";
	for (const model of ["flux-dev", "nano-banana-2", "seedream-4.5", "wan-2.7-image"])
		expect(row(model)?.counts?.["text-to-image"]).toBe(1);
	// A count field accepting 1 serves the edit too.
	for (const model of ["flux-dev", "wan-2.7-image", "flux-3-klein-edit", "seedream-4-edit"])
		expect(row(model)?.counts?.[edit]).toBe(1);
	for (const model of ["qwen-image-2.1", "seedream-5.0-flash"]) {
		expect(row(model)?.counts?.["text-to-image"]).toBeNull();
		expect(row(model)?.pending).toEqual([]);
	}
	// "generates one image from text, combines up to 10 reference images" puts one image with
	// generation only: the edit is unknown with question 9, and the text-to-image row is unaffected.
	expect(row("qwen-image-2.1")?.outputPending).toEqual({
		[edit]: "no evidence of one output: question 9",
	});
	expect(row("seedream-5.0-flash-edit")?.outputPending).toEqual({
		[edit]: "no evidence of one output: question 9",
	});
	// bria-rmbg-3.0's info.description states one output, although the row is closed-absent.
	expect(row("bria-rmbg-3.0")?.counts).toEqual({ "image-background-removal": null });
	// Each conditional page was read and is silent on the output count of each operation it covers.
	const silent = "no evidence of one output (page reviewed, silent)";
	for (const model of [
		"flux-2-flex",
		"flux-2-pro",
		"flux-kontext-max",
		"flux-kontext-pro",
		"nano-banana",
		"nano-banana-2-lite",
		"nano-banana-2-new",
		"nano-banana-2-official",
	])
		expect(row(model)?.outputPending).toEqual({ "text-to-image": silent });
	expect(row("grok-imagine-image")?.outputPending).toEqual({
		"text-to-image": silent,
		[edit]: silent,
	});
	for (const model of [
		"flux-2-flex-edit",
		"flux-2-pro-edit",
		"flux-kontext-max-edit",
		"flux-kontext-pro-edit",
		"nano-banana-edit",
		"nano-banana-2-lite-edit",
		"nano-banana-2-new-edit",
		"nano-banana-2-official-edit",
	])
		expect(row(model)?.outputPending).toEqual({ [edit]: silent });
	// Seedream 5.0 Pro's API page is silent, and its model page shows one image for both modes.
	expect(row("seedream-5.0-pro")?.counts).toEqual({ "text-to-image": null });
	expect(row("seedream-5.0-pro-edit")?.counts).toEqual({ [edit]: null });
	// gpt-image-2's page states one output for both modes, and their size is typed.
	expect(row("gpt-image-2")?.counts).toEqual({ "text-to-image": null });
	expect(row("gpt-image-2-edit")?.counts).toEqual({ [edit]: null });
	for (const model of ["gpt-image-2", "gpt-image-2-edit"]) {
		expect(row(model)?.outputPending).toBeUndefined();
		expect(row(model)?.options.find((option) => option.field === "size")).toMatchObject({
			kind: "rule",
			domain: {
				values: ["auto", "1:1", "2:3", "3:2", "4:3", "3:4", "4:5", "5:4", "16:9", "9:16", "21:9"],
			},
			custom: { state: "pending", reason: "class not yet qualified: custom size" },
		});
		expect(row(model)?.options.find((option) => option.field === "size")?.gap).toBeUndefined();
		expect(row(model)?.combinations).toEqual([
			{ when: { size: "auto" }, refuses: { resolution: ["2K", "4K"] } },
			// G6: a custom size refuses 1K, and 4K unless its long edge is 3840 (R3.2).
			{ when: { size: { custom: true } }, refuses: { resolution: ["1K"] } },
			{ when: { size: { custom: true, longEdgeNot: 3840 } }, refuses: { resolution: ["4K"] } },
			// "4K applies to 16:9, 9:16, 21:9", so every other preset refuses it.
			...["1:1", "2:3", "3:2", "4:3", "3:4", "4:5", "5:4"].map((size) => ({
				when: { size },
				refuses: { resolution: ["4K"] },
			})),
		]);
	}
	for (const model of ["qwen-image-3", "qwen-image-3-pro"])
		expect(row(model)?.outputPending).toEqual({
			"text-to-image": "no evidence of one output: question 6",
			[edit]: "no evidence of one output: question 6",
		});
	// Output reasons never enter a row's own pending list.
	for (const candidate of rows) expect(candidate.pending.join()).not.toContain("one output");
	// Verified representatives keep their reviewed descriptors.
	for (const model of ["z-image", "seedream-5.5"]) {
		expect(row(model)?.outputPending).toBeUndefined();
		expect(row(model)?.counts).toBeUndefined();
	}
});

test("closed-absent image rows carry their own one-output evidence per operation (G6)", () => {
	const row = (model: string) => rows.find((candidate) => candidate.model === model);
	const edit = "reference-image-edit";
	// "Number of output images" or a reviewed count note: n: 1 on each mode.
	for (const model of ["ideogram-v4.5", "ideogram-v4.6"])
		expect(row(model)?.counts).toEqual({ "text-to-image": 1 });
	expect(row("ideogram-v4.5-edit")?.counts).toEqual({ [edit]: 1 });
	expect(row("ideogram-v4.6-edit")?.counts).toEqual({ [edit]: 1, "localized-mask-image-edit": 1 });
	expect(row("kling-4.0-image")?.counts).toEqual({ "text-to-image": 1, [edit]: 1 });
	// "generates one image from a prompt" and "Generate one image, or …": generation only. Each
	// edit is unknown with question 9.
	for (const version of [
		"2.5-flare",
		"2.5-sunburst",
		"2.6-flare",
		"2.6-sunburst",
		"2.5-fixed",
		"2.6-fixed",
	]) {
		expect(row(`gpt-image-${version}`)?.counts).toEqual({ "text-to-image": null });
		expect(row(`gpt-image-${version}`)?.outputPending).toEqual({
			[edit]: "no evidence of one output: question 9",
		});
	}
	// "Generate one [PNG] image. With image_urls, edit or combine the reference images." covers both.
	for (const model of [
		"mai-image-2.6",
		"mai-image-2.6-flash",
		"mai-image-2.7",
		"mai-image-2.7-flash",
		"minimax-h3-image",
	]) {
		expect(row(model)?.counts).toEqual({ "text-to-image": null, [edit]: null });
		expect(row(model)?.outputPending).toBeUndefined();
	}
	// MAI Image 2.6 states its PNG and has no output_format option.
	for (const model of ["mai-image-2.6", "mai-image-2.6-flash"])
		expect(row(model)?.expected).toEqual({ "text-to-image": "png", [edit]: "png" });
	expect(row("mai-image-2.7")?.expected).toBeUndefined();
	// Recraft's spec: one raster image, and the three raster models return WebP.
	for (const model of ["recraft-v4.1", "recraft-v4.1-flash", "recraft-v4.1-pro"]) {
		expect(row(model)?.counts).toEqual({ "text-to-image": null });
		expect(row(model)?.expected).toEqual({ "text-to-image": "webp" });
	}
	// Nano Banana 2.1's page was read and is silent on the count of both modes.
	const silent = "no evidence of one output (page reviewed, silent)";
	expect(row("nano-banana-2.1")?.outputPending).toEqual({
		"text-to-image": silent,
		[edit]: silent,
	});
	// Long images, SVG, GIF, masks and sets are not evaluated.
	for (const model of [
		"kling-4.0-long-image",
		"recraft-v4.1-vector",
		"ideogram-vector-1.0/text-to-vector",
	]) {
		expect(row(model)?.counts).toBeUndefined();
		expect(row(model)?.outputPending).toBeUndefined();
	}
	expect(Object.keys(row("gpt-image-2.6-flare")?.counts ?? {})).toEqual(["text-to-image"]);
});

describe("model-scoped narrowings", () => {
	const row = (model: string) => {
		const found = rows.find((candidate) => candidate.model === model);
		if (!found) throw new Error(`${model} has no derived row.`);
		return found;
	};
	const fields = (model: string) => row(model).options.map(({ field }) => field);
	const offered = (model: string, field: string, operation = row(model).operations[0]) => {
		const option = row(model).options.find((candidate) => candidate.field === field);
		if (!option) throw new Error(`${model} has no ${field}.`);
		return narrowedDomain(row(model), option, operation).values;
	};
	test("Nano Banana 2 and its edit drop the Pro-only fields and Pro's `auto`", () => {
		for (const model of ["nano-banana-2", "nano-banana-2-edit"]) {
			expect(fields(model)).not.toContain("enable_web_search");
			expect(fields(model)).not.toContain("output_format");
			expect(offered(model, "size")).not.toContain("auto");
		}
		for (const model of ["nano-banana-pro", "nano-banana-pro-edit"]) {
			expect(fields(model)).toContain("enable_web_search");
			expect(fields(model)).toContain("output_format");
			expect(offered(model, "size")).toContain("auto");
		}
	});
	test("Nano Banana 2 New and its edit drop the Official-only fields and values", () => {
		for (const model of ["nano-banana-2-new", "nano-banana-2-new-edit"]) {
			expect(fields(model)).not.toContain("seed");
			expect(fields(model)).not.toContain("output_format");
			expect(offered(model, "resolution")).toEqual(["1K", "2K", "4K"]);
			for (const size of ["auto", "4:1", "1:4", "8:1", "1:8"])
				expect(offered(model, "size")).not.toContain(size);
		}
		for (const model of ["nano-banana-2-official", "nano-banana-2-official-edit"]) {
			expect(fields(model)).toContain("seed");
			expect(offered(model, "resolution")).toContain("0.5K");
			expect(offered(model, "size")).toContain("1:8");
		}
	});
	test("`auto` leaves the text-to-image sizes that need an input image, and stays on their edits", () => {
		for (const model of ["kling-o3-image", "flux-2-flex", "flux-2-pro"])
			expect(offered(model, "size")).not.toContain("auto");
		expect(offered("qwen-image-2.1", "size", "text-to-image")).not.toContain("auto");
		expect(offered("qwen-image-2.1", "size", "reference-image-edit")).toContain("auto");
		for (const model of ["kling-o3-image-edit", "flux-2-flex-edit", "flux-2-pro-edit"])
			expect(offered(model, "size")).toContain("auto");
	});
	test("qwen-image-2.1 records its transparent and jpeg combination rule", () => {
		expect(row("qwen-image-2.1").combinations).toEqual([
			{ when: { background: "transparent" }, refuses: { output_format: ["jpeg"] } },
		]);
	});
	test("the formats projection never sees an excluded field", () => {
		for (const model of ["nano-banana-2", "nano-banana-2-edit", "nano-banana-2-new"])
			expect(row(model).options.some(({ field }) => field === "output_format")).toBe(false);
	});
	test("every only or also-supports description in a shared schema has its disposition", () => {
		expect(qualifierProblems()).toEqual([]);
	});
	test("G5 resolves the qualifiers it owned, and a disposition left waiting for a landed slice fails", () => {
		const g5 = qualifierDispositions.filter(
			(disposition) => disposition.applies.to === "slice" && disposition.applies.slice === "G5",
		);
		expect(g5).toEqual([]);
		for (const digest of [
			"cd875db0230a102f2a6c5409dc30165973e7225fc4aac8953858113aa3b859c7",
			"43b01090d5928aa2cad963a49e9a17cd4d4f8f9dccce4ceb1caefb1fbb671813",
		])
			expect(
				qualifierDispositions.find(
					(disposition) =>
						disposition.schemaSha256 === digest && disposition.path === "properties/image_urls",
				)?.applies.to,
			).toBe("every-model");
		const waiting = qualifierDispositions.map((disposition) =>
			disposition.schemaSha256.startsWith("cd875db0")
				? { ...disposition, applies: { to: "slice" as const, slice: "G5", reason: "edits" } }
				: disposition,
		);
		expect(qualifierProblems({ dispositions: waiting })).toEqual([
			expect.stringContaining("properties/image_urls waits for G5, which has landed"),
		]);
		// G6b has landed too: nothing may still wait for it.
		const g6b = qualifierDispositions.map((disposition) =>
			disposition.schemaSha256.startsWith("cd875db0")
				? { ...disposition, applies: { to: "slice" as const, slice: "G6b", reason: "references" } }
				: disposition,
		);
		expect(qualifierProblems({ dispositions: g6b })).toEqual([
			expect.stringContaining("properties/image_urls waits for G6b, which has landed"),
		]);
	});
});

describe("listed sizes and the Gallery envelope", () => {
	const row = (model: string) => {
		const found = rows.find((candidate) => candidate.model === model);
		if (!found) throw new Error(`${model} has no derived row.`);
		return found;
	};
	const option = (model: string, field: string) => {
		const found = row(model).options.find((candidate) => candidate.field === field);
		if (!found) throw new Error(`${model} has no ${field}.`);
		return found;
	};
	const offered = (model: string, field: string) =>
		offeredDomain(row(model), option(model, field), row(model).operations[0]).values;
	test("Seedream 4.5 and 5.0 Lite offer their listed sizes, 4.5's 4K tier included", () => {
		expect(option("seedream-4.5", "size")).toMatchObject({ kind: "rule" });
		expect(option("seedream-4.5", "size").gap).toBeUndefined();
		expect(offered("seedream-4.5", "size")).toEqual([
			"2K",
			"4K",
			"1:1",
			"4:3",
			"3:4",
			"16:9",
			"9:16",
			"3:2",
			"2:3",
			"21:9",
		]);
		expect(offered("seedream-5.0-lite", "size")).toEqual([
			"2K",
			"3K",
			"1:1",
			"4:3",
			"3:4",
			"16:9",
			"9:16",
			"3:2",
			"2:3",
			"21:9",
		]);
	});
	test("image rows offer their 4K tiers within G13's 20 MP, and only kling-4.0-image offers 8K (G13b)", () => {
		// Nano Banana 3 (31c3c39) lists 8K too, JPEG only, at sizes over the 20 MP any profile saves
		// as JPEG, so the tier is held as one envelope item (G13d) and never offered.
		const eightKRows = ["kling-4.0-image"];
		const nanoBanana3 = rows.find((item) => item.model === "nano-banana-3");
		expect(nanoBanana3?.options.find((item) => item.field === "resolution")?.held).toEqual({
			values: ["8K"],
			slice: "G13d",
			reason:
				"G13d: 8K is 8192 × 8192 at 1:1 and 10880 × 6120 at 16:9, both over the 20 MP Gallery saves as JPEG",
			envelope: true,
		});
		for (const candidate of rows.filter((item) => item.media === "image"))
			for (const item of candidate.options)
				for (const operation of candidate.operations)
					expect(
						(offeredDomain(candidate, item, operation).values ?? []).includes("8K"),
						`${candidate.model} ${operation} ${item.field}`,
					).toBe(eightKRows.includes(candidate.model) && item.field === "resolution");
		// Of the queued keys, only Kling's text-to-image, edit and series offer it (S9).
		const eightK = (
			queueRows as unknown as {
				key: { model: string; operation: string };
				fields: { wire: string; values?: unknown[] }[];
			}[]
		)
			.filter((entry) => entry.fields.some((field) => field.values?.includes("8K")))
			.map(({ key }) => [key.model, key.operation]);
		expect(eightK).toEqual([
			["kling-4.0-image", "text-to-image"],
			["kling-4.0-image", "reference-image-edit"],
			["kling-4.0-image", "sequential-image-set"],
		]);
		// Each text-to-image row and the edit row beside it.
		for (const [model, field] of [
			["flux-3-klein", "resolution"],
			["gpt-image-2", "resolution"],
			["kling-o3-image", "resolution"],
			["nano-banana-2", "resolution"],
			["nano-banana-pro", "resolution"],
			["seedream-4", "resolution"],
			["seedream-4.5", "size"],
		] as const) {
			expect(offered(model, field)).toContain("4K");
			expect(offered(`${model}-edit`, field)).toContain("4K");
		}
	});
	test("the 4K tiers of flux-3-klein and minimax-h3-image and Kling Image 4.0's 8K at 1:1 are documented within their rows' Gallery profiles, bound to each schema", () => {
		expect(documentedTiers.map(({ model, operation }) => [model, operation])).toEqual([
			["minimax-h3-image", "text-to-image"],
			["minimax-h3-image", "reference-image-edit"],
			["flux-3-klein", "text-to-image"],
			["flux-3-klein-edit", "reference-image-edit"],
			["kling-4.0-image", "text-to-image"],
			["kling-4.0-image", "reference-image-edit"],
			["kling-4.0-image", "sequential-image-set"],
		]);
		for (const tier of documentedTiers) {
			const kling = tier.model === "kling-4.0-image";
			expect(tier).toMatchObject({
				field: "resolution",
				value: kling ? "8K" : "4K",
				schemaSha256: row(tier.model).catalog,
			});
			expect(row(tier.model).operations).toContain(tier.operation);
			// Kling documents 8K at 1:1 only, so its tier is scoped to that size.
			expect(tier.size).toBe(kling ? "1:1" : undefined);
			// flux's long edge is 4096 px, so 4096×4096 at 1:1 is its largest output; minimax's
			// largest listed 4K size is 3:2's 5024x3360 (R2.14); Kling's 8K is 8192×8192.
			expect(tier.pixels).toBe(
				kling ? 8192 * 8192 : tier.model === "minimax-h3-image" ? 5024 * 3360 : 4096 * 4096,
			);
			// Each derived row is a Poyo.ai row, so its jobs save on that key's profile. A tier over
			// the standard 20 MP is bound to a key on the 8K profile.
			const profile = galleryProfile("poyo", tier.model, tier.operation);
			expect(tier.pixels).toBeLessThanOrEqual(profile.pngPixels);
			if (tier.pixels > galleryImageLimits.pixels) expect(profile).toBe(largeProfile);
			const entry = catalogSource.entries.find((item) => item.model_id === tier.model);
			if (!entry) throw new Error(`${tier.model} has no catalog entry.`);
			// The pinned entries are a union of every schema; read this one's resolution alone.
			const { properties } = entry.input_schema as unknown as {
				properties: Record<string, { description?: string }>;
			};
			expect(properties.resolution?.description).toContain(tier.quote);
		}
		expect(staleBindings(rows, documentedTiers)).toEqual([]);
	});
	test("flux-3-klein offers its seven ratios and no custom WIDTHxHEIGHT", () => {
		expect(offered("flux-3-klein", "size")).toEqual([
			"1:1",
			"4:3",
			"3:4",
			"16:9",
			"9:16",
			"3:2",
			"2:3",
		]);
		expect(option("flux-3-klein", "size").custom).toEqual({
			state: "pending",
			reason: "class not yet qualified: custom size",
			range: { minSide: 256, maxSide: 4096, multipleOf: 16 },
		});
	});
});

describe("narrowing fixtures", () => {
	const ledgerRow = {
		media: "image",
		route: "POST /api/generate/submit",
		operations: ["text-to-image"],
	};
	const shared = {
		type: "object",
		required: ["prompt"],
		properties: {
			prompt: { type: "string", maxLength: 100 },
			enable_safety_checker: { type: "boolean" },
			web: { type: "boolean", description: "Fixture Pro only. Search first." },
			size: {
				type: "string",
				enum: ["1:1", "auto"],
				description: "Fixture Pro also supports `auto`.",
			},
			background: { type: "string", enum: ["opaque", "transparent"] },
			output_format: { type: "string", enum: ["png", "jpeg"] },
		},
		allOf: [
			{
				not: {
					properties: { background: { enum: ["transparent"] }, output_format: { enum: ["jpeg"] } },
					required: ["background", "output_format"],
				},
			},
		],
	};
	const digest = sha256(canonicalJson(shared));
	const entry = (model: string): CatalogEntry => ({
		model_id: model,
		category: "text2img",
		status: "stable",
		service_type: "generate",
		execution_mode: "async",
		input_schema: shared,
		billing: { type: "fixed" },
	});
	const exclusion = (quote = "Fixture Pro only", schemaSha256 = digest) => ({
		model: "fixture",
		operation: "text-to-image",
		field: "web",
		schemaSha256,
		quote,
	});
	const sources = (fieldExclusions: RowSources["fieldExclusions"]): RowSources => ({
		models: {},
		schemas: {},
		rules: [],
		fieldExclusions,
	});
	test("a field exclusion removes the field; a changed hash leaves it; a missing quote fails", () => {
		const fields = (s: RowSources) =>
			deriveRow(ledgerRow, "fixture", entry("fixture"), s).options.map(({ field }) => field);
		expect(fields(sources([exclusion()]))).not.toContain("web");
		expect(fields(sources([exclusion(undefined, "0".repeat(64))]))).toContain("web");
		expect(() => fields(sources([exclusion("Fixture Max only")]))).toThrow(
			"The fixture web exclusion quotes text its field's description lacks",
		);
	});
	test("a value exclusion narrows only its own operation, and a changed hash leaves the value", () => {
		const derived = deriveRow(
			{ ...ledgerRow, operations: ["text-to-image", "reference-image-edit"] },
			"fixture",
			entry("fixture"),
			sources([]),
		);
		const size = derived.options.find(({ field }) => field === "size");
		if (!size) throw new Error("No size option.");
		const override = {
			model: "fixture",
			operation: "text-to-image",
			field: "size",
			schemaSha256: digest,
			excludes: ["auto"],
			quote: "Fixture Pro also supports `auto`.",
		};
		expect(narrowedDomain(derived, size, "text-to-image", [override]).values).toEqual(["1:1"]);
		expect(narrowedDomain(derived, size, "reference-image-edit", [override]).values).toEqual([
			"1:1",
			"auto",
		]);
		expect(
			narrowedDomain(derived, size, "text-to-image", [
				{ ...override, schemaSha256: "0".repeat(64) },
			]).values,
		).toEqual(["1:1", "auto"]);
	});
	test("a not {A, B} allOf branch projects as a combination rule", () => {
		expect(deriveRow(ledgerRow, "fixture", entry("fixture"), sources([])).combinations).toEqual([
			{ when: { background: "transparent" }, refuses: { output_format: ["jpeg"] } },
		]);
	});
	test("an unreviewed qualifier in a shared schema fails; a disposition or a changed hash decides", () => {
		const entries = [entry("fixture"), entry("fixture-pro")];
		const none = { models: {}, schemas: {} };
		const problems = (dispositions: readonly QualifierDisposition[]) =>
			qualifierProblems({ entries, openapi: none, dispositions, exclusions: [], overrides: [] });
		expect(problems([])).toEqual([
			`catalog ${digest.slice(0, 12)} properties/size (fixture, fixture-pro): "Fixture Pro also supports \`auto\`."`,
			`catalog ${digest.slice(0, 12)} properties/web (fixture, fixture-pro): "Fixture Pro only. Search first."`,
		]);
		const every = (path: string, quote: string, schemaSha256 = digest) => ({
			schemaSha256,
			path,
			quote,
			applies: { to: "every-model" as const, reason: "fixture" },
		});
		expect(
			problems([every("properties/size", "also supports"), every("properties/web", "Pro only")]),
		).toEqual([]);
		expect(
			problems([
				every("properties/size", "also supports", "0".repeat(64)),
				every("properties/web", "Pro only"),
			]),
		).toHaveLength(1);
		// A narrowing disposition holds only while each named model has an exclusion with its quote.
		const narrowed = {
			schemaSha256: digest,
			path: "properties/web",
			quote: "Fixture Pro only",
			applies: { to: "narrowed" as const, models: ["fixture"] },
		};
		expect(
			qualifierProblems({
				entries,
				openapi: none,
				dispositions: [every("properties/size", "also supports"), narrowed],
				exclusions: [],
				overrides: [],
			}),
		).toEqual([
			`catalog ${digest.slice(0, 12)} properties/web: fixture has no exclusion quoting "Fixture Pro only"`,
		]);
		expect(
			qualifierProblems({
				entries,
				openapi: none,
				dispositions: [every("properties/size", "also supports"), narrowed],
				exclusions: [exclusion()],
				overrides: [],
			}),
		).toEqual([]);
	});
});

test("an unbounded seed stays an offered integer; only coverage holds it under question 11", () => {
	for (const model of ["qwen-image-2.1", "wan-2.7-image"]) {
		const seed = rows.find((row) => row.model === model)?.options.find((o) => o.field === "seed");
		expect(seed).toMatchObject({ kind: "integer", domain: {} });
		expect(seed?.gap).toBeUndefined();
	}
});

test("an ID documented in two ledger rows fails the derivation", () => {
	const documented = ledger.providers.poyo.rows.filter((row) => row.contract === "documented");
	expect(() => deriveRows([...documented, documented[0]])).toThrow(
		`${documented[0].ids[0]} is documented in more than one ledger row.`,
	);
});

test("an array of URIs is a media input whatever its name; an array of other values is an option", () => {
	const uris = { type: "array", items: { type: "string", format: "uri" } };
	expect(isMedia("images", uris)).toBe(true);
	expect(isMedia("image_urls", { type: "array", items: { type: "string" } })).toBe(true);
	expect(isMedia("colors", { type: "array", items: { type: "object" } })).toBe(false);
});

test("a reviewed override or field exclusion that binds to no row's catalog hash fails derivation", () => {
	const rows = deriveRows();
	expect(staleBindings(rows)).toEqual([]);
	const [first] = reviewedOverrides;
	const stale = { ...first, schemaSha256: "0".repeat(64) };
	expect(staleBindings(rows, [stale])).toEqual([`${first.model} ${first.field}`]);
	expect(staleBindings(rows, [{ ...first, model: "no-such-model" }])).toEqual([
		`no-such-model ${first.field}`,
	]);
});

describe("references on edit rows", () => {
	const row = (model: string) => {
		const found = rows.find((candidate) => candidate.model === model);
		if (!found) throw new Error(`${model} has no derived row.`);
		return found;
	};
	const caveat = { caveat: true } as const;
	test("each edit row offers 1 to its documented maximum, 10 where undocumented, in a promised or caveated order", () => {
		const expected: Record<string, [min: number, max: number, documentedMax: number | null]> = {
			"flux-3-klein-edit": [1, 10, 10],
			"seedream-4.5-edit": [1, 10, 10],
			"seedream-5.0-lite-edit": [1, 10, 10],
			"seedream-4-edit": [1, 10, 10],
			"kling-o1-image-edit": [1, 10, 10],
			"kling-o3-image-edit": [1, 10, 10],
			"wan-2.7-image": [1, 4, 4],
			"wan-2.7-image-pro": [1, 4, 4],
			"grok-imagine-image-2.0": [1, 3, 3],
			"grok-imagine-image-quality": [1, 3, 3],
			"flux-dev": [1, 1, 1],
			"gpt-4o-image": [1, 10, null],
			"gpt-4o-image-edit": [1, 10, null],
			"gpt-image-1.5": [1, 10, null],
			"gpt-image-1.5-edit": [1, 10, null],
			"gpt-image-2-edit": [1, 10, null],
			"nano-banana-2-edit": [1, 10, null],
			"nano-banana-pro-edit": [1, 14, 14],
			"nano-banana-2-new-edit": [1, 14, 14],
			"nano-banana-2-official-edit": [1, 14, 14],
			"nano-banana-2-lite-edit": [1, 14, 14],
			"flux-2-flex-edit": [1, 8, 8],
			"flux-kontext-max-edit": [1, 1, 1],
			"qwen-image-2.1": [1, 10, 10],
			"minimax-h3-image": [1, 16, 16],
			// Outside G6b's slice (question 9): their max rises, and they stay out of the queue.
			"gpt-image-2.5-fixed": [1, 16, 16],
			"gpt-image-2.5-flare": [1, 16, 16],
			"gpt-image-2.5-sunburst": [1, 16, 16],
			"gpt-image-2.6-fixed": [1, 16, 16],
			"gpt-image-2.6-flare": [1, 16, 16],
			"gpt-image-2.6-sunburst": [1, 16, 16],
		};
		for (const [model, [min, max, documentedMax]] of Object.entries(expected))
			expect([model, row(model).references]).toEqual([
				model,
				{
					wire: "image_urls",
					min,
					max,
					documentedMax,
					order: expect.objectContaining({}),
				},
			]);
		expect(row("flux-3-klein-edit").references?.order).toEqual({
			promised: true,
			quote: "Reference images in prompt order",
		});
		for (const model of ["wan-2.7-image", "wan-2.7-image-pro"])
			expect(row(model).references?.order).toEqual({ promised: true, quote: "Order matters" });
		for (const model of ["seedream-4.5-edit", "gpt-4o-image", "nano-banana-pro-edit", "flux-dev"])
			expect(row(model).references?.order).toEqual(caveat);
		// A row without an edit operation has no references.
		for (const model of ["flux-3-klein", "seedream-4.5"])
			expect(row(model).references).toBeUndefined();
		// Background removal takes exactly one image.
		expect(row("bria-rmbg-3.0").references).toEqual({
			wire: "image_urls",
			min: 1,
			max: 1,
			documentedMax: 1,
			order: caveat,
		});
	});
	test("the twelve rows documented above 10 offer it; the ten outside G6b's slice stay out of the queue", () => {
		// Edit rows only: a video reference row offers at most 10 and counts the rest as its tail (G8b).
		const above = rows
			.filter(
				(candidate) =>
					candidate.media === "image" && (candidate.references?.documentedMax ?? 0) > referenceCap,
			)
			.map((candidate) => [candidate.model, candidate.references?.max]);
		expect(above).toEqual([
			["gpt-image-2.5-fixed", 16],
			["gpt-image-2.5-flare", 16],
			["gpt-image-2.5-sunburst", 16],
			["gpt-image-2.6-fixed", 16],
			["gpt-image-2.6-flare", 16],
			["gpt-image-2.6-sunburst", 16],
			["minimax-h3-image", 16],
			["nano-banana-2-lite-edit", 14],
			["nano-banana-2-new-edit", 14],
			["nano-banana-2-official-edit", 14],
			// 31c3c39: its schema's maxItems states the 14.
			["nano-banana-3", 14],
			["nano-banana-pro-edit", 14],
		]);
		const queued = queueProjection(rows).rows.filter(({ key }) =>
			above.some(([model]) => model === key.model),
		);
		// Only minimax's, Nano Banana 3's (2026-12-10) and Pro's edits queue; the others' keys are
		// text-to-image or absent.
		const edits = ["minimax-h3-image", "nano-banana-3", "nano-banana-pro-edit"];
		expect(
			queued
				.filter((entry) => entry.references)
				.map(({ key, references }) => [key.model, references?.max]),
		).toEqual([
			["minimax-h3-image", 16],
			["nano-banana-3", 14],
			["nano-banana-pro-edit", 14],
		]);
		for (const entry of queued)
			if (!edits.includes(entry.key.model) || entry.key.operation !== "reference-image-edit")
				expect([entry.key.model, entry.key.operation, entry.references]).toEqual([
					entry.key.model,
					"text-to-image",
					undefined,
				]);
	});
	test("the documented maximum of 14 binds to nano-banana-pro-edit only; nano-banana-2-edit stays undocumented", () => {
		expect(row("nano-banana-pro-edit").catalog).toBe(row("nano-banana-2-edit").catalog);
		expect(row("nano-banana-pro-edit").references?.documentedMax).toBe(14);
		expect(row("nano-banana-2-edit").references?.documentedMax).toBeNull();
	});
	test("seedream-4-edit's rule binds image_urls: 10 references with n: 6 are refused, with n: 1 accepted", () => {
		const edit = row("seedream-4-edit");
		expect(edit.options.find((option) => option.field === "n")?.kind).toBe("count");
		const schemas = {
			catalog: {
				schema: catalogSchemaOf("seedream-4-edit"),
				sha256: edit.catalog as string,
			},
			rest: { schema: catalogSchemaOf("seedream-4-edit"), sha256: edit.rest as string },
		};
		const urls = Array.from({ length: 10 }, (_, i) => `https://media.example/${i}.png`);
		const body = (n: number) => ({ prompt: "A heron", image_urls: urls, n });
		expect(validateBody(schemas, body(1), reviewedRules)).toEqual([]);
		expect(validateBody(schemas, body(6), reviewedRules)).toEqual([
			"catalog: image_urls with n exceeds the documented total of 15",
			"API: image_urls with n exceeds the documented total of 15",
		]);
		const stale = reviewedRules
			.filter((rule) => rule.model === "seedream-4-edit")
			.map((rule) => ({ ...rule, schemaSha256: "0".repeat(64) }));
		expect(stale).toHaveLength(2);
		expect(staleBindings(rows, [], [], stale)).toEqual([
			"seedream-4-edit image_urls (catalog rule)",
			"seedream-4-edit image_urls (rest rule)",
		]);
	});
	test("a note binds its source, digest, model and operation; any other note is stale", () => {
		expect(staleBindings(rows)).toEqual([]);
		const [klein] = reviewedReferenceNotes.filter((note) => note.model === "flux-3-klein-edit");
		const other = (patch: Partial<ReferenceNote>) =>
			staleBindings(rows, [], [{ ...klein, ...patch }]);
		expect(other({ operation: "text-to-image" })).toEqual([
			"flux-3-klein-edit image_urls (catalog note)",
		]);
		expect(other({ model: "flux-3-klein" })).toEqual(["flux-3-klein image_urls (catalog note)"]);
		// A REST note never binds the catalog digest.
		expect(other({ source: "rest" })).toEqual(["flux-3-klein-edit image_urls (rest note)"]);
	});
});

describe("Ideogram's second-role references (G6b)", () => {
	const row = (model: string) => rows.find((candidate) => candidate.model === model) as DerivedRow;
	const page = "https://docs.poyo.ai/api-manual/image-series/ideogram-v4-6-edit.md";
	const model = "ideogram-v4.6-edit";
	const ledgerRow = ledger.providers.poyo.rows.find((candidate) => candidate.ids.includes(model));
	const entry = catalogSource.entries.find(
		(candidate) => candidate.model_id === model,
	) as unknown as CatalogEntry;
	if (!ledgerRow || !entry) throw new Error("Missing Ideogram edit evidence");
	const derive = (sources: RowSources, catalog = entry) =>
		deriveRow(ledgerRow, model, catalog, sources);

	test("the localized minimal request checks a distinct source and mask in automatic context", () => {
		const operation = "localized-mask-image-edit";
		const checked = derive({
			...pinned,
			rules: [
				...pinned.rules,
				{
					id: "localized-probe",
					model,
					operations: [operation],
					source: "rest",
					schemaSha256: pinned.models[model].input,
					field: null,
					constructs: [],
					quoteAt: "mask_url",
					quote: "Optional mask",
					check: (_, body) =>
						Array.isArray(body.image_urls) &&
						body.image_urls.length === 1 &&
						typeof body.mask_url === "string" &&
						isPublicReferenceUrl(body.mask_url) &&
						isPublicReferenceUrl(body.image_urls[0]) &&
						body.mask_url !== body.image_urls[0] &&
						body.edit_precision === "high" &&
						body.context_window === "auto" &&
						body.size === "auto"
							? null
							: "missing localized inputs",
				},
			],
		});
		expect(checked.operationPending).toBeUndefined();
	});

	test("localized edits alone require the reviewed mask roles, guide limit and large-mask fallback", () => {
		const manual = pinned.pages?.[page];
		if (!manual) throw new Error("Missing Ideogram edit manual");
		const { input, spec } = pinned.models[model];
		const stale = (pin: string) => pin.slice(0, -1) + (pin.endsWith("0") ? "1" : "0");
		const changed = { description: "changed" };
		const held = { "localized-mask-image-edit": ["Ideogram mask evidence changed"] };
		expect(derive(pinned).operationPending).toBeUndefined();
		for (const updated of [
			derive(pinned, { ...entry, input_schema: { ...entry.input_schema, ...changed } }),
			derive({
				...pinned,
				schemas: { ...pinned.schemas, [input]: { ...pinned.schemas[input], ...changed } },
			}),
			derive({ ...pinned, manifest: { [spec]: stale(pinned.manifest?.[spec] ?? "") } }),
			derive({ ...pinned, pages: {} }),
			derive({ ...pinned, pages: { [page]: { ...manual, sha256: stale(manual.sha256) } } }),
		])
			expect(updated.operationPending).toEqual(held);
		for (const [section, wire] of [
			["roles", "image_urls"],
			["roles", "mask_url"],
			["roles", "reference_image_urls"],
			["constraints", "reference_image_urls"],
			["constraints", "context_window"],
			["constraints", "edit_precision"],
			["constraints", "size"],
		] as const) {
			const review = {
				...manual,
				[section]: { [model]: { ...manual[section]?.[model], [wire]: "changed" } },
			};
			const updated = derive({ ...pinned, pages: { [page]: review } });
			expect(updated.operationPending).toEqual(held);
			if (section !== "roles" || wire !== "reference_image_urls")
				expect(updated.guides).toEqual(row(model).guides);
		}
	});

	test("guides appear on both Ideogram edit IDs only, 0–4 with the order caveat", () => {
		expect(rows.filter((candidate) => candidate.guides).map(({ model }) => model)).toEqual([
			"ideogram-v4.5-edit",
			"ideogram-v4.6-edit",
		]);
		const guides = {
			wire: "reference_image_urls" as const,
			min: 0,
			max: 4,
			order: { caveat: true as const },
		};
		expect(row("ideogram-v4.5-edit").guides).toEqual(guides);
		// Only v4.6-edit's page states the role.
		expect(row("ideogram-v4.6-edit").guides).toEqual({
			...guides,
			role: "Reference images guide the style or content",
		});
		// Their one source image stays in image_urls.
		expect(row("ideogram-v4.6-edit").references).toMatchObject({ min: 1, max: 1 });
	});
	test("a stale or unbound role note, a re-pinned page or another page sentence stales the input", () => {
		expect(staleBindings(rows)).toEqual([]);
		const [note] = reviewedRoleNotes.filter(
			(entry) => entry.model === "ideogram-v4.6-edit" && entry.source === "catalog",
		);
		const stale = (patch: Partial<RoleNote>) =>
			staleBindings(rows, [], [], [], [], undefined, [{ ...note, ...patch }]);
		const named = ["ideogram-v4.6-edit reference_image_urls (catalog role note)"];
		expect(stale({})).toEqual([]);
		expect(stale({ schemaSha256: "0".repeat(64) })).toEqual(named);
		expect(stale({ model: "ideogram-v4.6" })).toEqual([
			"ideogram-v4.6 reference_image_urls (catalog role note)",
		]);
		const pages = pinned.pages ?? {};
		const record = pages[page];
		// The page's record re-pinned to another digest, or its sentence changed, stales the note.
		const repinned = { ...pages, [page]: { ...record, sha256: "1".repeat(64) } };
		expect(staleBindings(rows, [], [], [], [], repinned, [note])).toEqual(named);
		const reworded = {
			...pages,
			[page]: {
				...record,
				roles: { "ideogram-v4.6-edit": { reference_image_urls: "Reference images set the style" } },
			},
		};
		expect(staleBindings(rows, [], [], [], [], reworded, [note])).toEqual(named);
		// Derived from that page, the row carries no guides.
		expect(derive(pinned).guides).toBeDefined();
		expect(derive({ ...pinned, pages: repinned }).guides).toBeUndefined();
		expect(derive({ ...pinned, roleNotes: [] }).guides).toBeUndefined();
		// A note whose quote its field's description lacks fails derivation.
		expect(() =>
			derive({
				...pinned,
				roleNotes: reviewedRoleNotes.map((entry) =>
					entry.model === "ideogram-v4.6-edit" ? { ...entry, quote: "Guides the style" } : entry,
				),
			}),
		).toThrow("The ideogram-v4.6-edit role note quotes text its field's description lacks.");
	});
});

const catalogSchemaOf = (model: string) =>
	(
		JSON.parse(readFileSync(new URL("./sources/poyo-51e1b35.json", import.meta.url), "utf8")) as {
			entries: { model_id: string; input_schema: Schema }[];
		}
	).entries.find((entry) => entry.model_id === model)?.input_schema as Schema;

describe("reference note fixtures", () => {
	const ledgerRow = {
		media: "image",
		route: "POST /api/generate/submit",
		operations: ["reference-image-edit"],
	};
	const urls = (description: string, maxItems?: number) => ({
		type: "object",
		required: ["prompt"],
		properties: {
			prompt: { type: "string", maxLength: 100 },
			enable_safety_checker: { type: "boolean" },
			n: { type: "integer", minimum: 1, maximum: 1, description: "Number of output images." },
			image_urls: {
				type: "array",
				minItems: 1,
				...(maxItems && { maxItems }),
				items: { type: "string", format: "uri" },
				description,
			},
		},
	});
	const entry = (input_schema: Schema): CatalogEntry => ({
		model_id: "fixture",
		category: "img2img",
		status: "stable",
		service_type: "generate",
		execution_mode: "async",
		input_schema,
		billing: { type: "fixed" },
	});
	const catalogSide = urls("Reference images in prompt order.", 10);
	const restSide = urls("Reference images in prompt order. Public URLs.", 10);
	const sources = (rest: Schema, referenceNotes: ReferenceNote[]): RowSources => ({
		models: { fixture: { input: sha256(canonicalJson(rest)), spec: "/fixture.json" } },
		schemas: { [sha256(canonicalJson(rest))]: rest },
		rules: [],
		referenceNotes,
	});
	const note = (
		source: "catalog" | "rest",
		schema: Schema,
		extra: Partial<ReferenceNote> = {},
	) => ({
		source,
		schemaSha256: sha256(canonicalJson(schema)),
		model: "fixture",
		operation: "reference-image-edit",
		quote: "Reference images in prompt order",
		order: true as const,
		...extra,
	});
	const derived = (rest: Schema, notes: ReferenceNote[]) =>
		deriveRow(ledgerRow, "fixture", entry(catalogSide), sources(rest, notes));
	test("order is promised only with a bound quote on each source; otherwise the caveat applies", () => {
		const both = [note("catalog", catalogSide), note("rest", restSide)];
		expect(derived(restSide, both).references?.order).toEqual({
			promised: true,
			quote: "Reference images in prompt order",
		});
		// A quote missing from either source's description fails derivation.
		expect(() =>
			derived(restSide, [
				note("catalog", catalogSide),
				note("rest", restSide, { quote: "Order matters" }),
			]),
		).toThrow("The fixture reference note quotes text its field's description lacks");
		// A note promising order without a quote fails.
		expect(() => derived(restSide, [note("catalog", catalogSide, { quote: "" })])).toThrow(
			"The fixture reference note quotes text its field's description lacks",
		);
		// Only the REST digest changes: its note goes stale and the row stops promising order.
		const changed = urls("Reference images in prompt order. Public HTTPS URLs.", 10);
		const row = derived(changed, both);
		expect(row.catalog).toBe(sha256(canonicalJson(catalogSide)));
		expect(row.references?.order).toEqual({ caveat: true });
		expect(staleBindings([row], [], both, [], [], undefined, [], [], [], [])).toEqual([
			"fixture image_urls (rest note)",
		]);
		expect(derived(restSide, []).references?.order).toEqual({ caveat: true });
	});
	test("an edit's reference notes bind only on a row that has the edit operation", () => {
		const both = [note("catalog", catalogSide), note("rest", restSide)];
		const removal = deriveRow(
			{ ...ledgerRow, operations: ["image-background-removal"] },
			"fixture",
			entry(catalogSide),
			sources(restSide, both),
		);
		expect(removal.references?.order).toEqual({ caveat: true });
		expect(staleBindings([removal], [], both, [], [], undefined, [], [], [], [])).toEqual([
			"fixture image_urls (catalog note)",
			"fixture image_urls (rest note)",
		]);
	});
	test("a documented maximum comes from maxItems or a bound note; none keeps the cap of 10", () => {
		const open = urls("Reference images. Pro edit supports up to 14 images.");
		const fourteen = note("catalog", open, {
			quote: "Pro edit supports up to 14 images",
			order: undefined,
			documentedMax: 14,
		});
		const references = (notes: ReferenceNote[]) =>
			deriveRow(ledgerRow, "fixture", entry(open), {
				models: {},
				schemas: {},
				rules: [],
				referenceNotes: notes,
			}).references;
		expect(references([])).toEqual({
			wire: "image_urls",
			min: 1,
			max: 10,
			documentedMax: null,
			order: { caveat: true },
		});
		expect(references([fourteen])).toMatchObject({ max: 14, documentedMax: 14 });
		// A note for another operation or digest qualifies nothing.
		expect(references([{ ...fourteen, operation: "text-to-image" }])?.documentedMax).toBeNull();
		expect(references([{ ...fourteen, schemaSha256: "0".repeat(64) }])?.documentedMax).toBeNull();
		expect(
			deriveRow(ledgerRow, "fixture", entry(urls("Up to 4.", 4)), {
				models: {},
				schemas: {},
				rules: [],
			}).references,
		).toMatchObject({ max: 4, documentedMax: 4 });
		// A documented maximum above 10 is offered whole, up to the 16 ordinary positions Siluet allows.
		const plain = { models: {}, schemas: {}, rules: [] };
		expect(
			deriveRow(ledgerRow, "fixture", entry(urls("Up to 16.", 16)), plain).references,
		).toMatchObject({
			max: 16,
			documentedMax: 16,
		});
		expect(() => deriveRow(ledgerRow, "fixture", entry(urls("Up to 17.", 17)), plain)).toThrow(
			`fixture documents up to 17 references, above the ${maxReferenceSlots} ordinary positions Siluet allows.`,
		);
	});
	test("a documented-max disposition holds only while each named model has a bound note quoting it", () => {
		const shared = urls("Reference images. Fixture Pro edit supports up to 14 images.");
		const digest = sha256(canonicalJson(shared));
		const entries = ["fixture-edit", "fixture-pro-edit"].map((model) => ({
			...entry(shared),
			model_id: model,
		}));
		const operations = {
			"fixture-edit": ["reference-image-edit"],
			"fixture-pro-edit": ["reference-image-edit"],
		};
		const disposition: QualifierDisposition = {
			schemaSha256: digest,
			path: "properties/image_urls",
			quote: "Fixture Pro edit supports up to 14 images",
			applies: { to: "documented-max", models: ["fixture-pro-edit"] },
		};
		const proNote: ReferenceNote = {
			source: "catalog",
			schemaSha256: digest,
			model: "fixture-pro-edit",
			operation: "reference-image-edit",
			quote: "Fixture Pro edit supports up to 14 images",
			documentedMax: 14,
		};
		const problems = (notes: ReferenceNote[], dispositions = [disposition]) =>
			qualifierProblems({
				entries,
				openapi: { models: {}, schemas: {} },
				dispositions,
				exclusions: [],
				overrides: [],
				notes,
				operations,
			});
		const missing = `catalog ${digest.slice(0, 12)} properties/image_urls: fixture-pro-edit has no reference note quoting "Fixture Pro edit supports up to 14 images"`;
		expect(problems([])).toEqual([missing]);
		expect(problems([proNote])).toEqual([]);
		expect(problems([{ ...proNote, operation: "text-to-image" }])).toEqual([missing]);
		expect(problems([{ ...proNote, source: "rest" }])).toEqual([missing]);
		expect(problems([{ ...proNote, documentedMax: undefined }])).toEqual([missing]);
		// The widened check flags "supports up to" until a disposition exists.
		expect(problems([proNote], [])).toEqual([
			`catalog ${digest.slice(0, 12)} properties/image_urls (fixture-edit, fixture-pro-edit): "Reference images. Fixture Pro edit supports up to 14 images."`,
		]);
	});
	test("the widened qualifier check surfaces the five shared descriptions until each has its disposition", () => {
		const five = ["08d83407", "5d0437e8", "ee910181"];
		const remaining = qualifierDispositions.filter(
			(disposition) =>
				!five.some((digest) => disposition.schemaSha256.startsWith(digest)) ||
				![
					"properties/image_urls",
					"properties/reference_audio_urls",
					"properties/reference_image_urls",
					"properties/reference_video_urls",
				].includes(disposition.path),
		);
		expect(
			qualifierProblems({ dispositions: remaining }).map((problem) => problem.split(" (")[0]),
		).toEqual([
			"catalog+rest 08d834071d42 properties/image_urls",
			"catalog+rest 5d0437e8c9ea properties/image_urls",
			"catalog+rest ee9101813868 properties/reference_audio_urls",
			"catalog+rest ee9101813868 properties/reference_image_urls",
			"catalog+rest ee9101813868 properties/reference_video_urls",
		]);
	});
});

describe("the shared engine pieces G6 lands", () => {
	const row = (model: string) => {
		const found = rows.find((candidate) => candidate.model === model);
		if (!found) throw new Error(`${model} has no derived row.`);
		return found;
	};
	const option = (model: string, field: string) => {
		const found = row(model).options.find((candidate) => candidate.field === field);
		if (!found) throw new Error(`${model} has no ${field}.`);
		return found;
	};
	test("a construct-less rule keeps a typed kind, and types a prose field as a rule", () => {
		// gpt-image-2's size is prose; its construct-less rule types it (G5, unchanged).
		expect(option("gpt-image-2", "size").kind).toBe("rule");
		expect(option("minimax-h3-image", "size")).toMatchObject({
			kind: "rule",
			domain: {
				values: ["auto", "1:1", "5:4", "4:5", "4:3", "3:4", "3:2", "2:3", "16:9", "9:16", "21:9"],
			},
			custom: { state: "pending", reason: "class not yet qualified: custom size" },
		});
		expect(option("minimax-h3-image", "size").gap).toBeUndefined();
		expect(option("mai-image-2.7", "background").kind).toBe("enum");
		expect(option("gpt-image-2.6-flare", "output_compression").kind).toBe("integer");
		expect(option("ideogram-v4.6", "quality").kind).toBe("enum");
		// A rule that replaces the size pattern types it on both sources.
		expect(option("gpt-image-2.5-flare", "size")).toMatchObject({ kind: "rule" });
		expect(option("gpt-image-2.5-flare", "size").gap).toBeUndefined();
	});
	test("narrowedDomain overlays a REST-bound rule's values before the overrides", () => {
		const fixture = {
			model: "fixture",
			catalog: "c".repeat(64),
			rest: "r".repeat(64),
		};
		const enumOption = {
			field: "quality",
			kind: "enum" as const,
			domain: { values: ["low", "medium", "high"] },
			default: { state: "unresolved" as const, reason: "missing" },
		};
		const restRule: ReviewedRule = {
			id: "fixture-quality-rest",
			model: "fixture",
			source: "rest",
			schemaSha256: "r".repeat(64),
			field: "quality",
			constructs: [],
			quote: "quality",
			check: () => null,
			values: ["medium", "high"],
		};
		expect(narrowedDomain(fixture, enumOption, "text-to-image", [], [restRule]).values).toEqual([
			"medium",
			"high",
		]);
		// A rule bound to another hash narrows nothing.
		expect(
			narrowedDomain(
				{ ...fixture, rest: "x".repeat(64) },
				enumOption,
				"text-to-image",
				[],
				[restRule],
			).values,
		).toEqual(["low", "medium", "high"]);
	});
	test("a boolean's domain is both values; one narrowed to one value is fixed per operation", () => {
		const sequential = option("kling-4.0-image", "enable_sequential");
		const kling = row("kling-4.0-image");
		expect(narrowedDomain(kling, sequential, "text-to-image").values).toEqual([false]);
		expect(narrowedDomain(kling, sequential, "reference-image-edit").values).toEqual([false]);
		// The series always sends true (S9).
		expect(narrowedDomain(kling, sequential, "sequential-image-set").values).toEqual([true]);
	});
	test("Kling 4.0's n = 10 belongs to the series: text and edit narrow to 1–9", () => {
		const count = option("kling-4.0-image", "n");
		const kling = row("kling-4.0-image");
		expect(count.domain).toEqual({ minimum: 1, maximum: 10 });
		for (const operation of ["text-to-image", "reference-image-edit"])
			expect([operation, narrowedDomain(kling, count, operation)]).toEqual([
				operation,
				{ minimum: 1, maximum: 9 },
			]);
		expect(narrowedDomain(kling, count, "sequential-image-set")).toEqual(count.domain);
		// Only the reviewed rule narrows it.
		const others = reviewedRules.filter(({ id }) => !id.startsWith("kling-4.0-image-independent"));
		expect(narrowedDomain(kling, count, "text-to-image", reviewedOverrides, others)).toEqual(
			count.domain,
		);
	});
	test("a partial-operation exclusion keeps the field on the other operations", () => {
		expect(fieldsOf("minimax-h3-image")).toContain("enable_prompt_expansion");
		expect([...excludedOn(row("minimax-h3-image"), "reference-image-edit")]).toEqual([
			"enable_prompt_expansion",
		]);
		expect(excludedOn(row("minimax-h3-image"), "text-to-image").size).toBe(0);
		for (const model of ["mai-image-2.6", "mai-image-2.6-flash"]) {
			expect(fieldsOf(model)).toEqual(expect.arrayContaining(["size", "resolution"]));
			expect([...excludedOn(row(model), "reference-image-edit")].sort()).toEqual([
				"resolution",
				"size",
			]);
		}
	});
	const fieldsOf = (model: string) => row(model).options.map(({ field }) => field);
	test("optional comes from the rule, per operation", () => {
		expect(option("gpt-image-2.6-flare", "output_compression").optional).toEqual([
			"reference-image-edit",
			"text-to-image",
		]);
		expect(option("ideogram-v4.6", "background").optional).toEqual(["text-to-image"]);
		expect(option("ideogram-v4.6-edit", "background").optional).toEqual(["reference-image-edit"]);
		expect(option("mai-image-2.7", "size").optional).toEqual(["reference-image-edit"]);
		expect(option("mai-image-2.7", "background").optional).toBeUndefined();
	});
	test("complexity and moderation preselect their documented defaults", () => {
		for (const model of ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"]) {
			expect(option(model, "complexity").preselect).toBe("high");
			expect(option(model, "moderation").preselect).toBe("auto");
		}
	});
	test("each narrowing removes only what its quote says does not apply", () => {
		const offered = (model: string, field: string, operation: string) =>
			offeredDomain(row(model), option(model, field), operation).values;
		expect(offered("minimax-h3-image", "size", "text-to-image")).not.toContain("auto");
		expect(offered("minimax-h3-image", "size", "reference-image-edit")).toContain("auto");
		expect(offered("nano-banana-2.1", "size", "text-to-image")).not.toContain("auto");
		expect(offered("nano-banana-2.1", "size", "reference-image-edit")).toContain("auto");
		expect(offered("ideogram-v4.6-edit", "context_window", "reference-image-edit")).toEqual([
			"none",
		]);
		expect(offered("ideogram-v4.6-edit", "context_window", "mask-image-edit")).toEqual(["none"]);
		const localized = "localized-mask-image-edit";
		expect(offered("ideogram-v4.6-edit", "context_window", localized)).toEqual(["auto"]);
		expect(offered("ideogram-v4.6-edit", "edit_precision", localized)).toEqual(["high"]);
		expect(offered("ideogram-v4.6-edit", "size", localized)).toEqual(["auto"]);
	});
	test("the gpt Flare and Sunburst auto pair carries the disputed form with both quotes", () => {
		for (const model of [
			"gpt-image-2.5-flare",
			"gpt-image-2.5-sunburst",
			"gpt-image-2.6-flare",
			"gpt-image-2.6-sunburst",
		]) {
			const [pair, ...others] = option(model, "size").disputedCombinations ?? [];
			expect(others).toEqual([]);
			expect(pair).toMatchObject({
				when: { size: "auto" },
				refuses: { resolution: ["2K", "4K"] },
				question: 8,
			});
			expect(pair.quotes[0]).toBe(
				"schema: auto lets the model choose the size at any resolution and is billed at 1K",
			);
			expect(pair.quotes[1]).toBe("billing: auto size only supports 1K");
			expect(pair.quotes.join(" ")).toContain("works with any `resolution`");
			// The pair stays refused, without its disputed record, in the row's combinations.
			expect(row(model).combinations).toContainEqual({
				when: { size: "auto" },
				refuses: { resolution: ["2K", "4K"] },
			});
		}
		expect(option("gpt-image-2.5-fixed", "size").disputedCombinations).toBeUndefined();
	});
	test("the disputed billing quote goes stale with the basis, and the schema quote with the description", () => {
		const entry = catalogSource.entries.find((item) => item.model_id === "gpt-image-2.5-flare");
		if (!entry) throw new Error("no gpt-image-2.5-flare entry");
		const ledgerRow = {
			media: "image",
			route: "POST /api/generate/submit",
			operations: ["text-to-image"],
		};
		const changedBilling = {
			...entry,
			billing: { ...entry.billing, credits: 1 },
		} as unknown as CatalogEntry;
		expect(() => deriveRow(ledgerRow, "gpt-image-2.5-flare", changedBilling)).toThrow(
			"gpt-image-2.5-flare-size-catalog disputed combination binds a stale billing basis",
		);
		// Without the billing quote in the entry, derivation fails too (the basis is re-bound here).
		const rules = reviewedRules.map((rule) =>
			rule.id === "gpt-image-2.5-flare-size-catalog"
				? {
						...rule,
						combinations: rule.combinations?.map((pair) => ({
							...pair,
							disputed: pair.disputed && { ...pair.disputed, schema: "auto is billed at 2K" },
						})),
					}
				: rule,
		);
		const sources = { ...pinnedSources(), rules };
		expect(() =>
			deriveRow(ledgerRow, "gpt-image-2.5-flare", entry as unknown as CatalogEntry, sources),
		).toThrow(
			"gpt-image-2.5-flare-size-catalog disputed combination quotes text its field's description lacks",
		);
	});
	test("an exclusion's quote binds the property quoteAt names, and a moved quote fails", () => {
		const entry = catalogSource.entries.find((item) => item.model_id === "mai-image-2.6");
		if (!entry) throw new Error("no mai-image-2.6 entry");
		const ledgerRow = {
			media: "image",
			route: "POST /api/generate/submit",
			operations: ["text-to-image", "reference-image-edit"],
		};
		const moved = {
			...pinnedSources(),
			fieldExclusions: [
				{
					model: "mai-image-2.6",
					operation: "reference-image-edit",
					field: "resolution",
					schemaSha256: sha256(canonicalJson(entry.input_schema)),
					quote: "Ignored when image_urls is provided.",
					quoteAt: "resolution",
				},
			],
		};
		expect(() =>
			deriveRow(ledgerRow, "mai-image-2.6", entry as unknown as CatalogEntry, moved),
		).toThrow("The mai-image-2.6 resolution exclusion quotes text its field's description lacks");
		const atSize = {
			...moved,
			fieldExclusions: [{ ...moved.fieldExclusions[0], quoteAt: "size" }],
		};
		expect(() =>
			deriveRow(ledgerRow, "mai-image-2.6", entry as unknown as CatalogEntry, atSize),
		).not.toThrow();
	});
	test("minimax-h3-image size has left the prose-only domains", () => {
		expect(option("minimax-h3-image", "size").gap).toBeUndefined();
		expect(row("minimax-h3-image").references?.order).toEqual({
			promised: true,
			quote: "Images are numbered by their order in the array",
		});
		expect(row("kling-4.0-image").references?.order).toMatchObject({ promised: true });
	});
});

test("G6 color rules go stale if even one raster sibling changes its schema", () => {
	for (const model of ["recraft-v4.1", "recraft-v4.1-pro", "recraft-v4.1-flash"]) {
		for (const source of ["catalog", "rest"] as const) {
			const changed = rows.map((row) =>
				row.model === model ? { ...row, [source]: "drift" } : row,
			);
			expect(staleBindings(changed)).toContain(`${model} colors (${source} rule)`);
			expect(staleBindings(changed)).toContain(`${model} background_color (${source} rule)`);
		}
	}
	const verified = optionsOf(rows).find(({ key }) => key.model === "recraft-v4.1");
	if (!verified) throw new Error("Missing Recraft representative");
	const wrong = {
		...verified,
		offered: { ...verified.offered, colors: { minimum: 0, maximum: 255 } },
	};
	expect(() => crossCheck(rows, [wrong])).toThrow("recraft-v4.1 colors");
});
