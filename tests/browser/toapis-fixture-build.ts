import { readdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { checkClientHeadroom } from "./client-headroom";

export async function prepareToapisFixture(media: "image" | "video") {
	const [destination, tree = "HEAD"] = Bun.argv.slice(2);
	if (!destination) throw new Error("Provide an empty directory for the ToAPIs fixture build.");
	const root = resolve(destination);
	if ((await readdir(root)).length) throw new Error("The ToAPIs fixture directory is not empty.");

	const archive = Bun.spawn(["git", "archive", tree], { stdout: "pipe", stderr: "inherit" });
	const extract = Bun.spawn(["tar", "-x", "-C", root], {
		stdin: archive.stdout,
		stderr: "inherit",
	});
	const [archived, extracted] = await Promise.all([archive.exited, extract.exited]);
	if (archived || extracted) throw new Error("Cannot extract fixture checkout.");

	async function inject(path: string, dependency: string, before: string, after: string) {
		const file = join(root, path);
		const source = await readFile(file, "utf8");
		if (source.split(before).length !== 2) throw new Error(`Unexpected fixture source in ${path}.`);
		await writeFile(file, `${dependency}\n${source.replace(before, after)}`);
	}

	// Keep the fixture offline across rebuilds. Refuse dev servers and require
	// the loopback transport before the owner runtime opens any storage.
	await inject(
		"src/hooks.server.ts",
		"",
		"if (building) return;",
		`if (building) return;
 if (dev || Reflect.get(globalThis, Symbol.for("siluet.fixture.fetch")) !== globalThis.fetch ||
     !["127.0.0.1", "::1"].includes(process.env.SILUET_SERVER_HOST ?? "")) {
   throw new Error("Offline qualification requires the loopback fixture transport.");
 }`,
	);
	async function build(projection: string) {
		await symlink(resolve("node_modules"), join(root, "node_modules"), "dir");
		for (const args of [
			["-e", projection],
			["run", "prepare"],
			["run", "build"],
		]) {
			const command = Bun.spawn([process.execPath, ...args], {
				cwd: root,
				stdout: "inherit",
				stderr: "inherit",
			});
			if (await command.exited)
				throw new Error(`ToAPIs ${media} fixture build failed during ${args.join(" ")}.`);
		}
		await checkClientHeadroom(root, `ToAPIs ${media}`);
	}
	return { inject, build };
}
