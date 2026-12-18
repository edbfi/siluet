import { readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { captureTrial } from "./gallery-capture-fixture";
import { offlineRefusal, prepareOfflineFixture } from "./prepare-offline-fixture";

const [commit, requestedMode] = Bun.argv.slice(3);
let wideSource: string | undefined;
if (requestedMode === "shared-control" || requestedMode === "shared-video") {
	if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("Pass the full wide source commit.");
	const object = process.env.GITHUB_ACTIONS === "true" ? `${commit}^{commit}` : commit;
	const tree = (await Bun.$`git rev-parse --verify ${`${object}^{tree}`}`.text()).trim();
	wideSource = `${commit} ${tree} ${requestedMode}`;
}

// Only the global trial opts into capture for every profile.
const { root, mode, replaceOnce, build } = await prepareOfflineFixture("Gallery capture");
if (mode === "h3-ordinary") {
	// Leave Seedream and all earlier claims enabled. Only new H3 Reviews use ordinary Save.
	if (!/^[a-f0-9]{40}$/.test(Bun.argv[3])) throw new Error("Pass the full H3 source object ID.");
	await replaceOnce(
		"src/lib/server/services/owner/runtime.ts",
		"const issueH3Originals = true;",
		"const issueH3Originals = false;",
	);
} else if (mode === "shared-control") {
	// Run the same guarded source with the default issuance policy.
} else if (mode === "shared-video") {
	// The guarded archive opts in only the reviewed HappyWan rows. Keep global capture off.
	await replaceOnce(
		"src/lib/server/services/owner/runtime.ts",
		"const testOnlySharedOriginals = false;",
		"const testOnlySharedOriginals = true;",
	);
} else if (mode === "ordinary") {
	// Keep global capture off. Disable only new production claims in this archive.
	await replaceOnce(
		"src/lib/server/services/queue/review-binding.ts",
		": productionSeedreamContract(live);",
		": undefined;",
	);
} else {
	if (mode !== undefined) throw new Error("Unknown Gallery fixture mode.");
	await replaceOnce(
		"src/hooks.server.ts",
		"studio = await initializeOwner(dev);",
		`studio = await initializeOwner(dev, ${JSON.stringify(captureTrial)});`,
	);
}
await build();

// Exercise the compiled hook directly. With no fixture preload it must refuse
// before opening the owner directory, even on a numeric loopback listener.
const data = join(root, "guard-check");
const probe = Bun.spawn([process.execPath, join(root, "scripts/start.ts"), "--serve"], {
	cwd: root,
	env: {
		...process.env,
		BUN_OPTIONS: "",
		SILUET_SERVER_HOST: "127.0.0.1",
		SILUET_SERVER_PORT: "0",
		SILUET_SERVER_ORIGIN: "http://127.0.0.1:0",
		SILUET_DATA_DIR: data,
	},
	stdout: "ignore",
	stderr: "pipe",
	timeout: 10000,
});
const [code, error] = await Promise.all([probe.exited, new Response(probe.stderr).text()]);
if (code === 0 || !error.includes(offlineRefusal) || (await readdir(root)).includes("guard-check"))
	throw new Error(
		"The built Gallery fixture did not refuse startup without the offline transport.",
	);

if (mode === "h3-ordinary") await writeFile(join(root, "h3-source"), Bun.argv[3]);
if (wideSource) await writeFile(join(root, "wide-source"), wideSource);
