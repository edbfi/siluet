import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { clientBudgetBytes } from "../../scripts/bundle-budget";

/** Text only test hooks contain, such as `scaleLimitsForTests`: the client must shake them out. */
const testOnly = /media limit scale/i;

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
}
