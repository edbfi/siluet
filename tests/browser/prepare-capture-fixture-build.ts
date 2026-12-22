import { readdir, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";
import { seedanceStamp } from "../../src/lib/server/services/queue/contracts/seedance-generation-v6";
import { captureTrial } from "./gallery-capture-fixture";
import { offlineRefusal, prepareOfflineFixture } from "./prepare-offline-fixture";

const [commit, requestedMode] = Bun.argv.slice(3);
const polling = requestedMode === "pair-poll-candidate";
const linuxOnly = "Pair polling requires Linux.";
if (polling && process.platform !== "linux") throw new Error(linuxOnly);
const trial = polling ? "pair polling" : "Seedance Pro";
let wideSource: string | undefined;
if (
	requestedMode === "shared-control" ||
	requestedMode === "shared-video" ||
	requestedMode === "pair-candidate" ||
	polling ||
	requestedMode === "seedance-pro-candidate"
) {
	if (!/^[a-f0-9]{40}$/.test(commit)) throw new Error("Pass the full wide source commit.");
	const object = process.env.GITHUB_ACTIONS === "true" ? `${commit}^{commit}` : commit;
	const tree = (await Bun.$`git rev-parse --verify ${`${object}^{tree}`}`.text()).trim();
	wideSource = `${commit} ${tree} ${requestedMode}`;
}

// The checkout supplies the patchers and dependencies. A tree ID or another
// commit with the same files cannot stand in for the checked-out commit.
if (
	(polling || requestedMode === "seedance-pro-candidate") &&
	(resolve(import.meta.dir, "../..") !== process.cwd() ||
		(await Bun.$`git rev-parse --verify HEAD`.text()).trim() !== commit ||
		(await Bun.$`git status --porcelain`.text()).trim())
)
	throw new Error(`Prepare ${trial} from the matching clean checkout.`);

// Only the global trial opts into capture for every profile.
const { root, mode, replaceOnce, build } = await prepareOfflineFixture("Gallery capture");

async function stampedMarker() {
	if (
		polling
			? !wideSource || !/^[0-9a-f]{40} [0-9a-f]{40} pair-poll-candidate$/.test(wideSource)
			: !seedanceStamp(wideSource)
	)
		throw new Error(`Missing ${trial} source stamp.`);
	for (const file of [
		"prepare-capture-fixture-build.ts",
		"prepare-offline-fixture.ts",
		"client-headroom.ts",
		"gallery-capture-fixture.ts",
	]) {
		const source = await Bun.file(join(import.meta.dir, file)).bytes();
		const archived = await Bun.file(join(root, "tests/browser", file)).bytes();
		if (!Buffer.from(source).equals(archived)) throw new Error(`Mismatched ${trial} builder.`);
	}
	return `${polling ? "q15" : "s15"} ${wideSource}`;
}

// Isolate each candidate before setup, including recovery and restarts.
async function isolateStorage(candidate: "pair" | "seedance") {
	const pair = candidate === "pair";
	const installation = "src/lib/server/db/installation.ts";
	const version = pair && !polling ? "p15" : await stampedMarker();
	if (version !== "p15") {
		// ASCII version, newline and installation UUID. Refuse older markers before recovery.
		const bytes = version.length + 37;
		await replaceOnce(
			installation,
			"(info.size !== 36 && info.size !== 39 && info.size !== 40)",
			`info.size !== ${bytes}`,
		);
		await replaceOnce(installation, "Buffer.alloc(40)", `Buffer.alloc(${bytes})`);
	}
	await replaceOnce(
		installation,
		'export const markerVersion = "v15";',
		`export const markerVersion = ${JSON.stringify(version)};`,
	);
	await replaceOnce(
		installation,
		"const fresh = inspected === null;",
		`const fresh = inspected === null;
		if (fresh && (await readdir(directory)).length) throw storageError();`,
	);
	await replaceOnce(
		"src/lib/server/services/owner/data-directory.ts",
		"const home = process.env.XDG_DATA_HOME;",
		`if (!process.env.SILUET_DATA_DIR) throw new Error("${pair ? "Pair" : "Seedance"} fixtures require SILUET_DATA_DIR.");
		const home = process.env.XDG_DATA_HOME;`,
	);
	const policy = "src/lib/server/db/private-directory.ts";
	await replaceOnce(
		policy,
		"import { lstat,",
		`import { candidateDirectory, candidateRoot } from "../../../../tests/fixtures/candidate-directory";
		import { lstat,`,
	);
	await replaceOnce(
		policy,
		"requireOutsideCheckout(checkout, directory);",
		`requireOutsideCheckout(checkout, directory);
		if (!isAbsolute(candidateRoot)) throw new DirectoryPolicyError("Use an absolute temporary directory.");
		const root = await resolveStablePath(candidateRoot, readAccounts);
		await requireStableFolder(root, await lstat(root), readAccounts);
		const expected = await candidateDirectory(directory, root, "${candidate}");`,
	);
	await replaceOnce(
		policy,
		"if (!existing) await createPrivatePath(canonical, readAccounts);",
		`if (canonical !== expected) throw new DirectoryPolicyError("Unexpected ${candidate} fixture path.");`,
	);
}

async function bindPreload() {
	const bind = polling ? "bindPairPollPreload" : "bindSeedancePreload";
	// The launcher and server resolve the relative preload from their working directory.
	const register = 'Reflect.set(globalThis, Symbol.for("siluet.fixture.fetch"), globalThis.fetch);';
	await replaceOnce(
		"tests/fixtures/provider-fetch.ts",
		register,
		`${register}
 Object.defineProperty(globalThis, Symbol.for("siluet.fixture.${polling ? "pairPoll" : "seedance"}"), {
   value: Object.freeze(Object.assign(Object.create(null), {
     stamp: ${JSON.stringify(wideSource)}, fetch: globalThis.fetch
   }))
 });`,
	);
	await replaceOnce(
		"src/hooks.server.ts",
		"requireSupportedPlatform();",
		`const { ${bind} } = await import("../tests/fixtures/${polling ? "pair-poll" : "seedance"}-preload");
 ${polling ? "" : 'const { activeSeedanceStamp } = await import("#lib/server/services/queue/contracts/shared-video-binding.ts");'}
 if (${polling ? "" : `activeSeedanceStamp !== ${JSON.stringify(wideSource)} || `}!${bind}(${JSON.stringify(wideSource)}))
    throw new Error("${offlineRefusal} Load the matching ${trial} preload.");
 requireSupportedPlatform();`,
	);
}

async function isolatePolling() {
	await isolateStorage("pair");
	// A missing marker or database must fail without even probing the recovery lock.
	await replaceOnce(
		"src/lib/server/db/installation.ts",
		"if (!recovery && (await initializationInProgress(directory))) throw inUse();",
		"",
	);
	for (const [path, darwin] of [
		["scripts/start.ts", ' && process.platform !== "darwin"'],
		["src/lib/server/platform.ts", ' && platform !== "darwin"'],
	]) {
		await replaceOnce(path, darwin, "");
		await replaceOnce(path, "Siluet runs on Linux and macOS only.", linuxOnly);
	}
	await bindPreload();
}

if (mode === "h3-ordinary") {
	// Leave Seedream and all earlier claims enabled. Only new H3 Reviews use ordinary Save.
	if (!/^[a-f0-9]{40}$/.test(Bun.argv[3])) throw new Error("Pass the full H3 source object ID.");
	await replaceOnce(
		"src/lib/server/services/owner/runtime.ts",
		"const issueH3Originals = true;",
		"const issueH3Originals = false;",
	);
} else if (mode === "shared-control") {
	// Preserve earlier claims. Only new HappyWan Reviews use ordinary Save.
	await replaceOnce(
		"src/lib/server/services/owner/runtime.ts",
		"const issueSharedOriginals = true;",
		"const issueSharedOriginals = false;",
	);
} else if (mode === "shared-video") {
	// Keep production issuance unchanged under the offline transport guard.
} else if (mode === "seedance-pro-candidate") {
	await isolateStorage("seedance");
	// Derive the composer projection from the stamped archive.
	const { seedanceProComposer }: typeof import("../fixtures/seedance-pro-composer") = await import(
		join(root, "tests/fixtures/seedance-pro-composer.ts")
	);
	const { before, after, evidence } = seedanceProComposer();
	await replaceOnce(
		"src/lib/server/services/queue/contracts/shared-video-binding.ts",
		"export const activeSeedanceStamp: string | null = null;",
		`export const activeSeedanceStamp: string | null = ${JSON.stringify(wideSource)};`,
	);
	await bindPreload();
	// Uploads and file edits share one transport. Their dispatcher reads balances on its own.
	for (const [path, anchor, before] of [
		["file-post.ts", 'import { isIP } from "node:net";', "=> fetch(url, init)"],
		["poyo/image.ts", "import { type CheckFetch, isRecord }", "read: CheckFetch = fetch"],
	]) {
		const file = `src/lib/server/providers/${path}`;
		const preload = relative(dirname(file), "tests/fixtures/seedance-preload");
		await replaceOnce(
			file,
			anchor,
			`import { fetchSeedanceFixture } from "${preload}";\n${anchor}`,
		);
		await replaceOnce(file, before, before.replace("fetch", "fetchSeedanceFixture"));
	}
	const runtime = "src/lib/server/services/owner/runtime.ts";
	await replaceOnce(
		runtime,
		"import type { EventEmitter }",
		`import { fetchSeedanceFixture, seedancePreloadReady } from "../../../../../tests/fixtures/seedance-preload";
 import { seedanceMedia } from "../../../../../tests/fixtures/seedance-media";
 import { seedanceRequest, withSeedanceRequest } from "../../../../../tests/fixtures/seedance-request";
 import type { EventEmitter }`,
	);
	await replaceOnce(runtime, "checkPoyoConnection()", "checkPoyoConnection(seedanceRequest)");
	await replaceOnce(
		runtime,
		"checkToapisConnection()",
		"checkToapisConnection(fetchSeedanceFixture)",
	);
	await replaceOnce(
		runtime,
		"createInventory(installation, store)",
		"createInventory(installation, store, { read: fetchSeedanceFixture })",
	);
	const tracking = "const jobs = createJobTracking(installation, store, {";
	await replaceOnce(
		runtime,
		tracking,
		`${tracking} fetch: seedanceRequest,
 offlinePro: {
	enabled: () => !shutdown.signal.aborted && seedancePreloadReady(),
	request: withSeedanceRequest
 },`,
	);
	const save = "const autoSave = createAutoSave(installation, {";
	await replaceOnce(runtime, save, `${save} transport: seedanceMedia(shutdown.signal),`);
	await replaceOnce(
		runtime,
		"{ inventory, prompts, drafts, issueSharedOriginals }",
		`{ inventory, prompts, drafts, issueSharedOriginals,
            seedanceTrial: () => !shutdown.signal.aborted && seedancePreloadReady()
                    ? ${JSON.stringify({ stamp: wideSource, evidence })} : null }`,
	);
	await replaceOnce("src/lib/shared/media-catalog/poyo-video-queue.json", before, after);
} else if (polling || mode === "pair-candidate") {
	if (polling) {
		await isolatePolling();
		await replaceOnce(
			"src/lib/server/db/image-job-store.ts",
			"const warnForPollingPairs: boolean = false;",
			"const warnForPollingPairs: boolean = true;",
		);
	} else await isolateStorage("pair");
	const runtime = "src/lib/server/services/owner/runtime.ts";
	await replaceOnce(
		"src/routes/video/+page.server.ts",
		"const offlinePair = false;",
		"const offlinePair = true;",
	);
	await replaceOnce(
		runtime,
		"import type { EventEmitter }",
		polling
			? `import { pollingPair } from "../../../../../tests/fixtures/happywan-polling";
 import { scheduleReadTimer } from "../jobs/polling";
 import type { EventEmitter }`
			: `import { happyWanPairCallbacks, happyWanPairMedia } from "../../../../../tests/fixtures/happywan-pair-callbacks";
 import type { EventEmitter }`,
	);
	await replaceOnce(
		runtime,
		"const inventory = createInventory(installation, store);",
		"const inventory = createInventory(installation, store, {onVideoRefresh: (): void => autoSave.recheck()});",
	);
	await replaceOnce(
		runtime,
		"const jobs = createJobTracking(installation, store, {",
		`${polling ? "const { enabled, callbacks: happyWanPairCallbacks, media: happyWanPairMedia } = pollingPair(shutdown.signal);" : 'const enabled = () => !shutdown.signal.aborted && Reflect.get(globalThis, Symbol.for("siluet.fixture.fetch")) === globalThis.fetch;'}
 const jobs = createJobTracking(installation, store, {
 offlinePair: { ...happyWanPairCallbacks, enabled,${polling ? " statusTimer: scheduleReadTimer," : ""} wake: (): void => autoSave.recheck() },`,
	);
	await replaceOnce(
		runtime,
		"const autoSave = createAutoSave(installation, {",
		`const tracker = jobs.pairWorker;
 if (!tracker || !enabled()) throw new Error("Missing guarded pair worker.");
 const pairRecovery = {enabled, now: Date.now, reading: tracker.reading};
 const autoSave = createAutoSave(installation, {
 offlinePair: {tracker, transport: happyWanPairMedia},`,
	);
	await replaceOnce(
		runtime,
		"{ inventory, prompts, drafts, issueSharedOriginals }",
		"{ inventory, prompts, drafts, issueSharedOriginals, offlinePair: enabled }",
	);
	await replaceOnce(
		runtime,
		"onRemovalCommitted: autoSave.discard,",
		`onRemovalCommitted: autoSave.discard,
 offlinePair: pairRecovery,`,
	);
	await replaceOnce(
		runtime,
		"await gallery.recover();",
		"const recovered = await gallery.recover(pairRecovery);",
	);
	await replaceOnce(runtime, "await jobs.resume();", "await jobs.resume(recovered?.pairs);");

	if (!polling) await measurePairThumbnail();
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

async function measurePairThumbnail() {
	const media = "src/lib/server/services/gallery/pair-media.ts";
	await replaceOnce(
		media,
		"import { encodeThumbnail }",
		`import { timePairThumbnail } from "../../../../../tests/fixtures/pair-thumbnail-timing";
 import { encodeThumbnail }`,
	);
	await replaceOnce(
		media,
		"verification?: Slots,",
		"verification?: Slots, encode = encodeThumbnail,",
	);
	await replaceOnce(media, "encodeThumbnail(original,", "encode(original,");
	await replaceOnce(
		media,
		"const result = await thumbnails.run(",
		`const timing = timePairThumbnail(id, revision, thumbnails, reads, verification);
 const result = await timing.thumbnails.run(`,
	);
	await replaceOnce(
		media,
		"const bytes = await reads.run(",
		"const bytes = await timing.reads.run(",
	);
	await replaceOnce(
		media,
		"frameBytes(source, signal, enabled, beforeBuffer, verification)",
		"frameBytes(source, signal, enabled, beforeBuffer, timing.verification, timing.encode)",
	);
	await replaceOnce(
		media,
		"return result.bytes ?",
		`if (result.bytes) timing.record?.(result.bytes.byteLength);
 return result.bytes ?`,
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
