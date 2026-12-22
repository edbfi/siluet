import { readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { checkClientHeadroom } from "./client-headroom";

export const offlineRefusal = "Offline qualification requires the loopback fixture transport.";

/** Extract a committed tree into an empty directory and return the only way to patch that copy. */
export async function extractCheckout(root: string, tree: string) {
	if ((await readdir(root)).length) throw new Error("The fixture directory is not empty.");
	const archive = Bun.spawn(["git", "archive", tree], { stdout: "pipe", stderr: "inherit" });
	const extract = Bun.spawn(["tar", "-x", "-C", root], {
		stdin: archive.stdout,
		stderr: "inherit",
	});
	const [archived, extracted] = await Promise.all([archive.exited, extract.exited]);
	if (archived || extracted) throw new Error("Cannot extract fixture checkout.");

	return async function replaceOnce(path: string, before: string, after: string) {
		const file = join(root, path);
		const source = await readFile(file, "utf8");
		if (source.split(before).length !== 2) throw new Error(`Unexpected fixture source in ${path}.`);
		await writeFile(file, source.replace(before, after));
	};
}

export async function prepareOfflineFixture(name: string) {
	const [destination, tree = "HEAD", mode] = Bun.argv.slice(2);
	if (!destination) throw new Error(`Provide an empty directory for the ${name} fixture build.`);
	const root = resolve(destination);
	const replaceOnce = await extractCheckout(root, tree);

	// Install the guard before any fixture changes. Never open owner storage
	// without the loopback provider transport, even if the fixture is rebuilt.
	await replaceOnce(
		"src/hooks.server.ts",
		"if (building) return;",
		`if (building) return;
 if (dev || Reflect.get(globalThis, Symbol.for("siluet.fixture.fetch")) !== globalThis.fetch ||
     !["127.0.0.1", "::1"].includes(process.env.SILUET_SERVER_HOST ?? "")) {
   throw new Error(${JSON.stringify(offlineRefusal)});
 }`,
	);
	async function build() {
		await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
		for (const step of ["prepare", "build"]) {
			const command = Bun.spawn([process.execPath, "run", step], {
				cwd: root,
				stdout: "inherit",
				stderr: "inherit",
			});
			if (await command.exited) throw new Error(`${name} fixture build failed during ${step}.`);
		}
		await checkClientHeadroom(root, name);
	}
	return { root, mode, replaceOnce, build };
}
