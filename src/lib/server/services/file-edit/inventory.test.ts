// A ToAPIs Seedream file edit queues only on a fresh listing (docs/SPEC-catalog-engine.md, Check 11).
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { installLegacyToapis } from "../../../../../tests/fixtures/legacy-toapis";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { inventoryFreshMs, staleText } from "../../../shared/providers/inventory";
import * as snapshots from "../../db/inventory-store";
import { claimOwner } from "../../db/owner-session.fixture";
import * as gate from "../../db/provider-gate";
import { providerStore } from "../../db/provider-store";
import type { RuntimeInstallation } from "../../db/runtime-installation";
import { openRuntimeInstallation } from "../../db/runtime-installation";
import { createInventory } from "../providers/inventory";
import { fileDispatcher } from "./dispatch";
import { createFileQueue } from "./queue";
import { clickFor, orderedBody, parsedRequest } from "./request.fixture";
import { openTestStages } from "./stages.fixture";

let root: string;
let db: RuntimeInstallation;
let stages: Awaited<ReturnType<typeof openTestStages>>;
let clock: number;
let reply: () => Promise<Response>;
let sent: string[];
const scope = { owner: "creator", session: "session-digest", draft: crypto.randomUUID() };
const listing = (...ids: string[]) =>
	Response.json({ success: true, object: "list", data: ids.map((id) => ({ id })) });

beforeEach(async () => {
	root = await createOwnerDirectory();
	db = await openRuntimeInstallation(root);
	stages = await openTestStages(db);
	clock = Date.now();
	sent = [];
	reply = async () => listing("doubao-seedream-5-5");
	await claimOwner(db, scope.owner, scope.session, clock);
});
afterEach(async () => {
	await stages.close();
	await db.close();
	await rm(root, { recursive: true, force: true });
});

async function setup(seedream: boolean | "legacy" = false) {
	const credentials = providerStore(db);
	if (seedream === "legacy") await installLegacyToapis(db, "fixture-toapis", clock);
	else
		await credentials.save(
			"toapis",
			"fixture-toapis",
			clock,
			seedream,
			0,
			false,
			seedream ? ["doubao-seedream-5-5"] : [],
		);
	const inventory = createInventory(db, credentials, { read: () => reply(), now: () => clock });
	const dispatch = fileDispatcher(db, "runtime", () => {}, {
		pin: async () => async () => {
			throw new Error("unexpected transport");
		},
		balance: async () => "12",
		async upload(_provider, key) {
			sent.push(`upload ${key}`);
			return { kind: "ready", url: "https://storage.example.org/ref" };
		},
		async edit(_provider, key) {
			sent.push(`edit ${key}`);
			return { kind: "accepted", taskId: "fixture-id" };
		},
	});
	const api = await createFileQueue(db, "runtime", stages, credentials.credential, dispatch, {
		loadFeeds: async () => ({}),
		now: () => clock,
		inventory,
	});
	const bytes = new Uint8Array([4, 2]);
	const stage = await stages.put(scope, {
		bytes,
		digest: createHash("sha256").update(bytes).digest("hex"),
		size: bytes.length,
		mime: "image/png",
		transform: "none",
		revision: 0,
		rotated: false,
		width: 1,
		height: 1,
	});
	const draft = { ...createSeedreamDraft("toapis", "edit"), prompt: "Draw a quiet harbour" };
	const request = parsedRequest(orderedBody(draft, [stage]));
	const reviewed = async () => {
		const review = await api.review(scope, request);
		if (!("token" in review) || !("access" in review)) throw new Error("Missing file Review");
		return { review, click: () => api.submit(scope, clickFor(request, review)) };
	};
	return { api, inventory, reviewed, credentials, request };
}

const settle = async () => {
	for (let attempt = 0; attempt < 50 && sent.length < 2; attempt++) await Bun.sleep(10);
};

test("a listed key without the Seedream flag reviews its access line and queues the file edit", async () => {
	const { api, inventory, reviewed } = await setup();
	await inventory.check("image");
	const { review, click } = await reviewed();
	expect(review.access).toEqual({
		state: "listed",
		text: expect.stringMatching(/^ToAPIs listed doubao-seedream-5-5 for this key at /),
	});
	expect(review.blockers).toEqual([]);
	expect(await click()).toHaveProperty("jobId");
	await settle();
	expect(sent).toEqual(["upload fixture-toapis", "edit fixture-toapis"]);
	await api.close();
});

test.each([
	["absent", async () => listing("doubao-seedream-5-0"), 0],
	["failed", async () => new Response(null, { status: 503 }), 0],
	["stale", async () => listing("doubao-seedream-5-5"), inventoryFreshMs],
] as const)("an %s snapshot uploads zero bytes and sends nothing", async (_, response, age) => {
	const { api, inventory, reviewed } = await setup(true);
	reply = response;
	await inventory.check("image");
	const { review, click } = await reviewed();
	clock += age;
	expect(await click()).toEqual({ error: "stale" });
	if (age === 0) expect(review.blockers).toEqual([String(review.access?.text)]);
	expect(sent).toEqual([]);
	await api.close();
});

test("file Review uses the listing saved while a local reference was checked", async () => {
	const { api, inventory, reviewed } = await setup(true);
	const validate = stages.reviewAll;
	stages.reviewAll = async (...args) => {
		const result = await validate(...args);
		reply = async () => listing("another-model");
		await inventory.check("image");
		return result;
	};
	const { review } = await reviewed();
	expect(review.access?.state).toBe("absent");
	expect(review.blockers).toEqual([String(review.access?.text)]);
	await api.close();
});

test("file Review binds a stale listing after stage validation crosses expiry", async () => {
	const { api, inventory, reviewed } = await setup();
	await inventory.check("image");
	clock += inventoryFreshMs - 1;
	const validate = stages.reviewAll;
	stages.reviewAll = async (...args) => {
		const result = await validate(...args);
		clock++;
		return result;
	};
	const { review, click } = await reviewed();
	expect(review.access).toEqual({ state: "stale", text: staleText });
	expect(review.blockers).toEqual([staleText]);
	expect(await click()).toEqual({ error: "stale" });
	expect(sent).toEqual([]);
	await api.close();
});

test("expiry during the cooldown read makes a signed file Review stale", async () => {
	const { api, reviewed } = await setup(true);
	clock += inventoryFreshMs - 1;
	const { click } = await reviewed();
	await db.use((tx) =>
		tx.run(sql`UPDATE provider_gate SET submit_after=${clock + 5000} WHERE provider='toapis'`),
	);
	const cooldown = gate.submitCooldown;
	using _gate = spyOn(gate, "submitCooldown").mockImplementationOnce(async (...args) => {
		const until = await cooldown(...args);
		clock++;
		return until;
	});
	expect(await click()).toEqual({ error: "stale" });
	expect(await db.use((tx) => tx.all(sql`SELECT id FROM image_job`))).toEqual([]);
	expect(sent).toEqual([]);
	await api.close();
});

test("expiry during the listing read precedes missing file price consent", async () => {
	const { api, reviewed, request } = await setup(true);
	clock += inventoryFreshMs - 1;
	const { review } = await reviewed();
	expect(review.requiresConsent).toBe(true);
	const click = { ...clickFor(request, review), acceptUnknown: false };
	expect(await api.submit(scope, click)).toEqual({ error: "invalid" });
	const read = snapshots.inventoryAccess;
	using _read = spyOn(snapshots, "inventoryAccess").mockImplementationOnce(async (...args) => {
		const access = await read(...args);
		clock++;
		return access;
	});
	expect(await api.submit(scope, click)).toEqual({ error: "stale" });
	expect(await db.use((tx) => tx.all(sql`SELECT id FROM image_job`))).toEqual([]);
	expect(sent).toEqual([]);
	await api.close();
});

test("a Check again between Review and Queue makes the file Review stale", async () => {
	const { api, inventory, reviewed } = await setup();
	await inventory.check("image");
	const { click } = await reviewed();
	clock += 1000;
	await inventory.check("image");
	expect(await click()).toEqual({ error: "stale" });
	expect(sent).toEqual([]);
	await api.close();
});

test("the Seedream flag and an old-origin listing cannot authorize a file edit", async () => {
	const { api, reviewed } = await setup(true);
	const current = await reviewed();
	await db.use((tx) => tx.run(sql`UPDATE provider_inventory SET origin='https://toapis.com'`));
	expect(await current.click()).toEqual({ error: "stale" });
	const { review, click } = await reviewed();
	expect(review.access?.state).toBe("unchecked");
	expect(await click()).toEqual({ error: "stale" });
	expect(sent).toEqual([]);
	await api.close();
});

test("a legacy key needs a reconnect before file Review, even for the same key value", async () => {
	const { api, reviewed, credentials, request } = await setup("legacy");
	expect(await api.review(scope, request)).toEqual({ error: "unavailable" });
	expect(sent).toBeEmpty();
	expect(
		await credentials.save(
			"toapis",
			"fixture-toapis",
			clock,
			true,
			1,
			false,
			["doubao-seedream-5-5"],
			0,
		),
	).toBe(true);
	const { click } = await reviewed();
	expect(await click()).toHaveProperty("jobId");
	await settle();
	expect(sent).toEqual(["upload fixture-toapis", "edit fixture-toapis"]);
	await api.close();
});

test("a stale successful snapshot gets one automatic check when the file Review opens", async () => {
	const { api, inventory, reviewed } = await setup();
	let reads = 0;
	reply = async () => {
		reads++;
		return listing("doubao-seedream-5-5");
	};
	await inventory.check("image");
	clock += inventoryFreshMs;
	const { review, click } = await reviewed();
	expect(reads).toBe(2);
	expect(review.access?.state).toBe("listed");
	expect(await click()).toHaveProperty("jobId");
	await api.close();
});
