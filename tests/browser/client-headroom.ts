import { readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { clientBudgetBytes } from "../../scripts/bundle-budget";

export async function checkClientHeadroom(root: string, label: string) {
	const client = join(root, ".svelte-kit/output/client");
	let bytes = 0;
	for (const path of await readdir(client, { recursive: true })) {
		if (/\.(m?js|css)$/.test(path)) bytes += (await stat(join(client, path))).size;
	}
	const headroom = clientBudgetBytes - bytes;
	if (!bytes || headroom < 2048)
		throw new Error(`${label} client has ${headroom} bytes of budget headroom.`);
	console.log(`${label} client: ${bytes} bytes, ${headroom} bytes of budget headroom.`);
}
