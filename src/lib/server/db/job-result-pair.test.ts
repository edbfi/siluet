import { expect, test } from "bun:test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { toapisOrigin } from "../../shared/providers/toapis-origin";
import { createToapisVideo } from "../providers/toapis/video";
import { now, openDelivery } from "../services/gallery/original-delivery.fixture";
import { pairFiles, pairObservation } from "../services/queue/happywan-pair.fixture";
import { resultLinkStore, watchWanDisclosures } from "./job-result-links";
import { observed, pairLinks } from "./job-result-pair.fixture";
import { providerKeyFilename } from "./provider-key";
import { providerStore } from "./provider-store";

const cap = now + 1000 + 30 * 86_400_000;
const slots = [
	{ position: 1, role: "primary", url: pairFiles.url },
	{ position: 1, role: "alternate", url: pairFiles.fallback_url },
	{ position: 2, role: "primary", url: pairFiles.last_frame_url },
	{ position: 2, role: "alternate", url: pairFiles.fallback_last_frame_url },
] as const;

test("all four exact links survive restart and provider removal without accepting late writes", async () => {
	await using f = await openDelivery();
	const links = await pairLinks(f);
	await links.record(await pairObservation(), true);
	const metadata = await links.metadata();
	expect(metadata).toHaveLength(4);
	expect(JSON.stringify(metadata)).not.toMatch(/cdn.example.net|QUERY_MARKER|FRAGMENT_MARKER/);
	for (const name of await readdir(f.db.directory)) {
		if (!name.startsWith("studio.db")) continue;
		const bytes = await readFile(join(f.db.directory, name));
		for (const marker of ["cdn.example.net", "QUERY_MARKER", "FRAGMENT_MARKER"])
			expect(bytes.includes(marker)).toBeFalse();
	}
	await providerStore(f.db).remove("toapis");
	await f.restart();
	await links.record(
		await pairObservation({ url: "https://cdn.example.net/late" }, observed + 1000),
	);
	expect(await links.metadata()).toEqual(metadata);
	for (const slot of slots)
		expect(await links.disclose(slot.position, slot.role)).toMatchObject({
			...slot,
			state: "available",
			watch: true,
			deadline: cap,
			kind: "retention",
		});
	expect(await links.disclose(3)).toBeNull();
	expect(f.calls).toBeEmpty();
});

test("pair writes and disclosure require the live fixture switch, even for an open store", async () => {
	await using f = await openDelivery();
	const links = await pairLinks(f);
	const closed = resultLinkStore(f.db, () => observed);
	const guarded = links.store();
	const reply = await pairObservation();
	await links.record(reply, true, closed);
	expect(await links.metadata()).toBeEmpty();
	await links.record(reply, true, guarded);
	const before = await links.metadata();
	expect(before).toHaveLength(4);
	links.state.enabled = false;
	for (const store of [closed, guarded]) {
		expect(await links.metadata(store)).toBeEmpty();
		expect(await links.disclose(2, "primary", store)).toBeNull();
	}
	await links.record(
		await pairObservation({ last_frame_url: "https://cdn.example.net/new" }),
		false,
		guarded,
	);
	links.state.enabled = true;
	expect(await links.metadata()).toEqual(before);
});

test("ordinary recording, a single-video reply, copied observations and unrelated tasks cannot issue pair links", async () => {
	await using f = await openDelivery();
	const links = await pairLinks(f);
	const { job } = links;
	await f.db.use((db) =>
		db.transaction((tx) =>
			links.store().record(tx, {
				job,
				origin: toapisOrigin,
				observedAt: observed,
				firstCompletion: true,
				links: slots,
			}),
		),
	);
	const taskId = "task_pair";
	const single = await createToapisVideo(async () =>
		Response.json({
			id: taskId,
			object: "generation.task",
			model: "happywan",
			status: "completed",
			result: { type: "video", data: [pairFiles] },
		}),
	).status({ origin: toapisOrigin, key: "fixture" }, null, taskId, "happywan", {
		strictMp4: "happywan-original",
		distinctOutput: () => true,
	});
	expect(single).toMatchObject({ kind: "observed", state: "completed" });
	await links.record(single, true);
	await links.record({ ...(await pairObservation()) }, true);
	await links.record(await pairObservation(pairFiles, undefined, "another_task"), true);
	expect(await f.db.use((db) => db.all(sql`SELECT * FROM job_result_window`))).toBeEmpty();
	expect(await links.disclose(2)).toBeNull();
});

test.each(["signer", "installation key", "task", "binding"])(
	"changed %s withholds both positions",
	async (damage) => {
		await using f = await openDelivery();
		const links = await pairLinks(f);
		await links.record(await pairObservation(), true);
		expect((await links.disclose(2))?.url).toBe(pairFiles.last_frame_url);
		if (damage === "installation key")
			await writeFile(join(f.db.directory, providerKeyFilename), Buffer.alloc(32, 7));
		else if (damage === "signer")
			await f.db.use((db) => db.run(sql`UPDATE image_review_key SET secret=${"c".repeat(64)}`));
		else if (damage === "task")
			await f.db.use((db) => db.run(sql`UPDATE image_job SET task_id='swapped'`));
		else await f.db.use((db) => db.run(sql`UPDATE image_job SET binding=${"d".repeat(64)}`));
		expect((await links.metadata()).some((row) => row.state === "available")).toBeFalse();
		for (const { position, role } of slots) expect(await links.disclose(position, role)).toBeNull();
	},
);

test("a partial Refresh changes only the new frame and revokes just its disclosure", async () => {
	await using f = await openDelivery();
	const links = await pairLinks(f);
	await links.record(await pairObservation(), true);
	const before = await links.metadata();
	const revoked: string[] = [];
	const stop = slots.map((slot) =>
		watchWanDisclosures(f.db, links.job.id, () => revoked.push(slot.url), slot),
	);
	const frame = "https://cdn.example.net/new-frame";
	links.state.time += 1000;
	try {
		await links.record(await pairObservation({ url: null, last_frame_url: frame }));
		await links.record(await pairObservation({ last_frame_url: frame }));
		expect(revoked).toEqual([pairFiles.last_frame_url]);
	} finally {
		for (const close of stop) close();
	}
	const after = await links.metadata();
	const sibling = (slot: { position: number; role: string }) =>
		slot.position !== 2 || slot.role !== "primary";
	expect(after.filter(sibling)).toEqual(before.filter(sibling));
	expect((await links.disclose(2))?.url).toBe(frame);
	expect((await links.disclose(2))?.revision).not.toBe(
		before.find((slot) => !sibling(slot))?.revision,
	);
});

test("a replaced video address cannot move to either frame role after restart", async () => {
	await using f = await openDelivery();
	const links = await pairLinks(f);
	await links.record(await pairObservation(), true);
	await links.record(await pairObservation({ url: "https://cdn.example.net/new-video" }));
	await f.restart();
	const alias = "https://CDN.example.net:443/a/../clip?sig=QUERY_MARKER%2f+1#changed";
	const nextVideo = "https://cdn.example.net/third-video";
	await links.record(await pairObservation({ url: nextVideo, last_frame_url: alias }));
	await links.record(await pairObservation({ fallback_last_frame_url: alias }));
	expect((await links.disclose(1))?.url).toBe(nextVideo);
	expect((await links.disclose(2))?.url).toBe(pairFiles.last_frame_url);
	expect((await links.disclose(2, "alternate"))?.url).toBe(pairFiles.fallback_last_frame_url);
	const distinct = alias.replace("+1", "+2");
	await links.record(await pairObservation({ fallback_last_frame_url: distinct }));
	expect((await links.disclose(2, "alternate"))?.url).toBe(distinct);
});

test("a retained alternate can become primary but never duplicate it on Refresh", async () => {
	await using f = await openDelivery();
	const links = await pairLinks(f);
	const alternate = pairFiles.fallback_last_frame_url;
	const first = observed + 10_000;
	await links.record(await pairObservation({ fallback_last_frame_url: alternate }, first), true);
	expect(await links.disclose(2)).toBeNull();
	expect((await links.disclose(2, "alternate"))?.url).toBe(alternate);
	const primary = `${alternate}#primary`;
	await links.record(await pairObservation({ last_frame_url: primary }, cap));
	expect(await links.disclose(2, "alternate")).toBeNull();
	await links.record(await pairObservation({ fallback_last_frame_url: `${alternate}#alias` }));
	await f.restart();
	expect(await links.disclose(2, "alternate")).toBeNull();
	expect(await links.disclose(2)).toMatchObject({ url: primary, deadline: first, kind: "expiry" });
});

test("only an eligible response shortens the shared deadline, which survives cleanup", async () => {
	await using f = await openDelivery();
	const links = await pairLinks(f);
	const early = observed + 3000;
	await links.record(await pairObservation(pairFiles, cap + 1000), true);
	await links.record(await pairObservation({ url: null }, observed + 1000));
	await links.record(await pairObservation({ url: pairFiles.url }, observed + 1001));
	expect((await links.disclose(1))?.deadline).toBe(cap);
	await links.record(await pairObservation({ last_frame_url: pairFiles.last_frame_url }, early));
	await links.record(await pairObservation(pairFiles, cap));
	for (const { position, role } of slots)
		expect(await links.disclose(position, role)).toMatchObject({ deadline: early, kind: "expiry" });
	links.state.time = early;
	expect(await links.disclose(2)).toBeNull();
	await links.store().sweep();
	await f.restart();
	await links.record(await pairObservation());
	expect(await links.disclose(1)).toBeNull();
	expect(await links.metadata()).toMatchObject([
		{ state: "expired", windowClosed: true, deadline: early },
	]);
});
