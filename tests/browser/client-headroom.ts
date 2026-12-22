import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { clientBudgetBytes } from "../../scripts/bundle-budget";

/** Text only test hooks contain, such as `scaleLimitsForTests`: the client must shake them out. */
const testOnly = /media limit scale/i;
/** The Settings pages' chunks, as vite.config.ts names them. */
const settingsChunks = ["settings-layout", "preferences", "providers"];
const composers = ["image", "video"];

type Manifest = Record<
	string,
	{ file: string; name?: string; imports?: string[]; css?: string[] } | undefined
>;

/** The JS and CSS one page loads at once: Kit's entries, the root layout and the page. */
async function composerLoad(root: string, client: string, route: string) {
	const manifest: Manifest = await Bun.file(join(client, ".vite/manifest.json")).json();
	for (const name of settingsChunks)
		if (!Object.values(manifest).some((chunk) => chunk?.name === name))
			throw new Error(`The client has no ${name} chunk. Update the Settings chunk names.`);
	const nodes = ".svelte-kit/generated/build/client-optimized/nodes";
	let page: string | undefined;
	for (const node of await readdir(join(root, nodes)))
		if (
			(await Bun.file(join(root, nodes, node)).text()).includes(
				`/src/routes/${route}/+page.svelte"`,
			)
		)
			page = `${nodes}/${node}`;
	const start = Object.keys(manifest).filter((key) => /\/client\/(client-)?entry\.js$/.test(key));
	if (!page || start.length !== 2) throw new Error(`The client has no ${route} page entry.`);
	const files = new Set<string>();
	const pending = [
		...start,
		".svelte-kit/generated/build/client-optimized/app.js",
		`${nodes}/0.js`,
		page,
	];
	for (const key of pending) {
		const chunk = manifest[key];
		if (!chunk) throw new Error(`The client manifest has no ${key}.`);
		if (chunk.name && settingsChunks.includes(chunk.name))
			throw new Error(`The ${route} composer loads the Settings chunk ${chunk.name}.`);
		for (const file of [chunk.file, ...(chunk.css ?? [])]) files.add(file);
		for (const next of chunk.imports ?? []) if (!pending.includes(next)) pending.push(next);
	}
	let bytes = 0;
	for (const file of files) bytes += (await stat(join(client, file))).size;
	return bytes;
}

export async function checkClientHeadroom(root: string, label: string) {
	const client = join(root, ".svelte-kit/output/client");
	let bytes = 0;
	for (const path of await readdir(client, { recursive: true })) {
		if (!/\.(m?js|css)$/.test(path)) continue;
		const file = join(client, path);
		bytes += (await stat(file)).size;
		if (path.endsWith("js") && testOnly.test(await Bun.file(file).text()))
			throw new Error(`${label} client ships a test-only hook in ${path}.`);
	}
	const headroom = clientBudgetBytes - bytes;
	if (!bytes || headroom < 2048)
		throw new Error(`${label} client has ${headroom} bytes of budget headroom.`);
	console.log(`${label} client: ${bytes} bytes, ${headroom} bytes of budget headroom.`);
	for (const route of composers)
		console.log(
			`${label} ${route} composer loads ${await composerLoad(root, client, route)} bytes.`,
		);
}
