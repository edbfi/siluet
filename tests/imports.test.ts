import { expect, test } from "bun:test";
import { posix } from "node:path";

// The direction of imports that AGENTS.md describes, checked by the file that each import leads to.

const pages = "activity|assets|components|composer|jobs|media|session|styles";
const serverRoute = /^src\/(?:routes\/(?:.*\/)?(?:.*\.server|\+server)|hooks\.server)$/;
const rules: { in: RegExp; except?: RegExp; never: RegExp; why: string }[] = [
	{
		in: /^src\/lib\/core\//,
		never: /^(?!src\/lib\/core\/)/,
		why: "core/ imports nothing outside itself",
	},
	{
		in: /^src\/lib\/server\//,
		never: new RegExp(`^src/(?:routes|lib/(?:${pages}))(?:/|$)`),
		why: "the server imports no page folder",
	},
	{
		in: new RegExp(`^src/lib/(?:${pages})/`),
		never: /^src\/(?:routes|lib\/server)(?:\/|$)/,
		why: "a page folder reaches the server only by its routes",
	},
	{
		in: /^src\/(?:routes\/|service-worker\/|hooks(?:\.client)?$)/,
		except: serverRoute,
		never: /^src\/lib\/server(?:\/|$)/,
		why: "browser code reaches the server only by its routes",
	},
	{
		in: serverRoute,
		never: new RegExp(`^src/lib/(?:${pages})(?:/|$)`),
		why: "server routes and hooks import no page folder",
	},
	{
		in: /^src\/lib\/composer\//,
		never: /^src\/lib\/jobs(?:\/|$)/,
		why: "the composer does not know the job pages",
	},
	{
		in: /^src\//,
		except: /^src\/lib\/providers\/[^/]+\/source$/,
		never: /^(?:pipeline\/|src\/lib\/providers\/[^/]+\/source$)/,
		why: "the app never loads the pipeline",
	},
	{
		in: /^src\/lib\/providers\//,
		never: new RegExp(`^src/(?:routes|lib/(?:server|${pages}))(?:/|$)`),
		why: "a driver reaches the network only by the fetch it is given",
	},
];
const provider = (path: string) => /^src\/lib\/providers\/([^/]+)\//.exec(path)?.[1];

/** Every import in a source text, unless its path is built at run time. Types are gone by then. */
const importsIn = (code: string) =>
	[
		...code.matchAll(
			/(?:\b(?:import|export)\s+(type\s)?(?:\/\*[\s\S]*?\*\/|\/\/.*\n|[^;"'`/])*?\bfrom\s*|\bimport\s*\(?\s*(?:\/\*[\s\S]*?\*\/\s*|\/\/.*\n\s*)*)["'`]([^"'`{]+)["'`]/g,
		),
	].map(([, type, name = ""]) => ({ name, runs: !type }));
const builtIn = /^(?:node:|bun(?::|$))/;
const bare = (path: string) => path.replace(/\.[jt]s$/, "");
/** The file an import leads to, without its extension, or `package` and its name. */
function target(from: string, name: string) {
	if (name.startsWith("#lib/") || name.startsWith("$lib/"))
		return bare(posix.join("src/lib", name.slice(5)));
	if (name.startsWith(".")) return bare(posix.join(posix.dirname(from), name));
	return builtIn.test(name) ? name : `package ${name}`;
}

/** What breaks a rule in these files, given by path. */
function broken(files: Map<string, string>) {
	const found: string[] = [];
	const loaded = new Map<string, string[]>();
	for (const [path, code] of files) {
		const from = bare(path);
		const imports = importsIn(code).map((entry) => ({ ...entry, to: target(from, entry.name) }));
		for (const { name, to } of imports)
			if (provider(from) && provider(to) && provider(from) !== provider(to))
				found.push(`${path} imports ${name}: providers never import each other`);
		loaded.set(
			from,
			imports.flatMap(({ name, to, runs }) => (runs ? [name.startsWith("$lib/") ? name : to] : [])),
		);
		for (const { in: source, except, never, why } of rules)
			if (source.test(from) && !except?.test(from))
				for (const { name, to } of imports)
					if (never.test(to)) found.push(`${path} imports ${name}: ${why}`);
	}
	// The daily jobs that build the catalog install no packages. They find each source.ts by its folder.
	const reached = new Set(
		[...loaded.keys()].filter((path) => /^pipeline\/|\/providers\/[^/]+\/source$/.test(path)),
	);
	for (const path of reached)
		for (const to of loaded.get(path) ?? []) {
			const file = [to, `${to}/index`].find((name) => loaded.has(name));
			if (file) reached.add(file);
			else if (to.startsWith("$lib/"))
				found.push(`${path} loads ${to}, but the pipeline runs without SvelteKit`);
			else if (to.startsWith("package "))
				found.push(`${path} loads ${to}, but the pipeline runs without packages`);
			else if (!builtIn.test(to) && !to.endsWith(".json"))
				found.push(`${path} loads ${to}, which leads nowhere`);
		}
	return found;
}

test("imports go only in the direction that AGENTS.md describes", async () => {
	const files = new Map<string, string>();
	for await (const path of new Bun.Glob("{src,pipeline}/**/*.{ts,svelte}").scan())
		if (!/\.(?:test|fixture)(?:\.svelte)?\.ts$/.test(path))
			files.set(path, await Bun.file(path).text());
	expect(files.size).toBeGreaterThan(200);
	expect(broken(files)).toEqual([]);
});

test("a forbidden import is found however it is written", () => {
	const count = (path: string, code: string) => broken(new Map([[path, code]])).length;
	for (const [path, code] of [
		["src/lib/core/form/fields.ts", 'import { ageText } from "../../jobs/words";'],
		["src/lib/core/json.ts", 'export * from "svelte";'],
		["src/lib/core/json.ts", "const fs = await import('node:fs');"],
		["src/lib/core/json.ts", "await import(/* later */ `../jobs/words.ts`);"],
		["src/lib/server/pages.ts", 'import {\n\ttype Value,\n} from "../composer/values";'],
		[
			"src/lib/server/pages.ts",
			'import {\n\ta, // the page\'s; "a"\n\tb,\n} from "../jobs/words";',
		],
		["src/lib/core/json.ts", 'await import(\n\t// later\n\t"../jobs/words.ts"\n);'],
		["src/lib/server/jobs/send.ts", 'import type { Page } from "#lib/jobs/words.ts";'],
		["src/lib/composer/controls/List.svelte", 'import { ageText } from "../../jobs/words.ts";'],
		["src/lib/session/upload.ts", 'import "#lib/server/pages.ts";'],
		["src/routes/settings/Switch.svelte", 'import type { Option } from "#lib/server/options.ts";'],
		["src/routes/+page.ts", 'import { read } from "$lib/server";'],
		["src/routes/jobs/+page.server.ts", 'import { ageText } from "#lib/jobs/words.ts";'],
		["src/routes/+server.ts", 'import "#lib/jobs";'],
		["src/routes/jobs/+server.ts", 'import "#lib/jobs";'],
		["src/hooks.client.ts", 'import "./lib/server/door";'],
		["src/service-worker/index.ts", 'import "../lib/server/door";'],
		["src/lib/providers/poyo/driver.ts", 'import "./source.js";'],
		["src/lib/providers/poyo/driver.ts", 'import { driver } from "../siray/driver";'],
		["src/lib/providers/http.ts", 'import { network } from "../server/net/network";'],
		["src/lib/composer/values.ts", 'import { ageText } from "#lib//jobs/words.ts";'],
		["src/lib/media/preview.ts", 'import { get } from "../../../pipeline/get";'],
		["pipeline/build.ts", 'import sharp from "sharp";'],
	] as const)
		expect([path, code, count(path, code)]).toEqual([path, code, 1]);
	for (const [path, code] of [
		["src/lib/server/jobs/save.ts", 'import { createMedia } from "../media/media";'],
		["src/routes/+page.server.ts", 'import { read } from "#lib/server/pages.ts";'],
		["src/routes/jobs/+server.ts", 'import { read } from "#lib/server/pages.ts";'],
		["src/routes/jobs/+page.svelte", 'import { key } from "#lib/core/contract.ts";'],
		["src/lib/providers/index.ts", 'import { driver } from "./poyo/driver";'],
		["src/lib/providers/poyo/source.ts", 'import type { Get } from "../../../../pipeline/source";'],
		["pipeline/build.ts", 'import { rm } from "node:fs/promises";\nimport { $ } from "bun";'],
	] as const)
		expect([path, code, count(path, code)]).toEqual([path, code, 0]);
});

test("the pipeline and its dependencies load no packages or SvelteKit aliases", () => {
	const files = new Map([
		["pipeline/copy.ts", 'import { a } from "../src/lib/server/a";'],
		["pipeline/list.ts", 'import { drivers } from "../src/lib/providers";'],
		["src/lib/providers/index.ts", 'import { driver } from "./poyo/driver";'],
		["src/lib/providers/poyo/driver.ts", 'import ky from "ky";\nimport "./gone";'],
		[
			"src/lib/server/a.ts",
			'import "$lib/core/model.ts"; import { b } from "./net/b";\nimport type { C } from "./c";',
		],
		["src/lib/core/model.ts", "export {};"],
		["src/lib/server/net/b.ts", 'import sharp from "sharp";'],
		["src/lib/server/c.ts", 'import { sql } from "drizzle-orm";'],
	]);
	expect(broken(files).sort()).toEqual([
		"src/lib/providers/poyo/driver loads package ky, but the pipeline runs without packages",
		"src/lib/providers/poyo/driver loads src/lib/providers/poyo/gone, which leads nowhere",
		"src/lib/server/a loads $lib/core/model.ts, but the pipeline runs without SvelteKit",
		"src/lib/server/net/b loads package sharp, but the pipeline runs without packages",
	]);
});
