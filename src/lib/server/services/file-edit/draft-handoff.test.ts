import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { miniImageAudioKey } from "../../../shared/media-catalog/toapis-video-rows";
import { h3LocalReferenceKey } from "../../../shared/video-studio/h3-local-references";
import { claimDraftMember, draftAssignments } from "../../db/draft-batch";
import { endDraftUpload, grantDraftCopy, startDraftUpload } from "../../db/draft-copy";
import { reconcileDraftDispatch } from "../../db/draft-dispatch";
import { imageJobStore } from "../../db/image-job-store";
import {
	type Installation,
	type InstallationTransaction,
	openInstallation,
} from "../../db/installation";
import { claimOwner } from "../../db/owner-session.fixture";
import type { CheckFetch } from "../../providers/connection-check";
import { sendFileVideo } from "../../providers/poyo/file-edit";
import { poyoVideoSubmitUrl } from "../../providers/poyo/video";
import { sendToapisFileVideo } from "../../providers/toapis/file-edit";
import { videoJobContract } from "../queue/contract";
import { poyoBinding, videoInputGuard } from "../queue/contracts/poyo-input";
import { derivedVideoRows } from "../queue/derived-video";
import { reviewSigner } from "../queue/review-signature";
import { throttleAfterCommit } from "../queue/submit-hold.fixture";
import { createFileReplayer } from "./admission/replay";
import { createDraftBatches } from "./draft-batches";
import { createDraftHandoff } from "./draft-handoff";
import { draftIdentity, type ResolvedDraft } from "./draft-identity";
import { miniWavSend, parseMiniWav, resolveMiniWav } from "./mini-wav";
import type { Receipt } from "./numbered-copies";
import { accepted, frameDispatch, openingFrame, receipt } from "./poyo-handoff.fixture";
import type { FileDispatch } from "./request";
import { orderedBody, parsedRequest } from "./request.fixture";
import { sendFileEdit } from "./submission";

const owner = "runtime";
const scope = { owner: "owner", session: "session", composer: "studio", revision: 1 };
const link = "https://example.org/a?sig=Keep%2F";
const hosted = "https://storage.example.org/b";
const ready: Receipt = { kind: "ready", url: hosted };
const stage = {
	draft: crypto.randomUUID(),
	handle: crypto.randomUUID(),
	size: 3,
	digest: "a".repeat(64),
	mime: "image/png",
	transform: "none",
	deadline: 100,
} as const;
let db: Installation;
let batches: ReturnType<typeof createDraftBatches>;
let time: number;
const now = () => time;
const write = <T>(run: (tx: InstallationTransaction) => Promise<T>) =>
	db.use((c) => c.transaction(run, { behavior: "immediate" }));
const jobs = () => imageJobStore(db);
let posts: { authorization: string | null; body: unknown }[];
const read: CheckFetch = async (url, init) => {
	posts.push({
		authorization: new Headers(init.headers).get("authorization"),
		body: JSON.parse(String(init.body)),
	});
	if (url === poyoVideoSubmitUrl) return Response.json({ code: 200, data: { task_id: "task" } });
	if (url.endsWith("/videos/generations"))
		return Response.json({
			id: "task",
			object: "generation.task",
			model: miniImageAudioKey.model,
			client_business_id: "business",
		});
	return Response.json({ id: "task" });
};
const send = (options: Parameters<typeof createDraftHandoff>[3] = {}) =>
	createDraftHandoff(db, owner, batches, { now, pin: async () => read, ...options });

beforeEach(async () => {
	time = 10;
	posts = [];
	db = await openInstallation(await createOwnerDirectory());
	batches = createDraftBatches(2, now);
	await write(async (tx) => {
		await tx.run(
			sql`UPDATE provider_credential SET revision=1,ciphertext='fixture',verified_at=1,seedream=1`,
		);
	});
});
afterEach(async () => {
	batches.shutdown();
	await db.close();
	await rm(db.directory, { recursive: true, force: true });
});

function image(provider: "toapis" | "poyo" = "toapis") {
	const prompt = "a garden";
	const live = parsedRequest(
		orderedBody({ ...createSeedreamDraft(provider, "edit"), prompt }, [link, stage]),
	);
	return {
		live,
		draft: {
			...live.entry.key,
			credentialRevision: 1,
			contract: null,
			prompt,
			options: {},
			cleaning: { enabled: true, revision: 1 },
			slots: [
				{ kind: "url", role: "reference", url: link },
				{
					kind: "file",
					role: "reference",
					attachment: "attachment",
					stage,
					mode: { revision: 1, rotated: false, width: 10, height: 20 },
					profile: "still",
					uploadContract: "image",
				},
			],
		} satisfies ResolvedDraft,
	};
}

async function claim(
	job: string,
	{ draft, live }: { draft: ResolvedDraft; live: FileDispatch } = image(),
	binding = job,
) {
	const review = batches.review(scope, draft);
	if (typeof review === "string") throw new Error(review);
	const { terms } = review;
	const plan = batches.prepare(scope, draft, terms, job, true);
	if (typeof plan === "string") throw new Error(plan);
	const batch = terms.batch;
	const seconds =
		draft.model === "h3-max" || draft.model === miniImageAudioKey.model
			? 15
			: draft.model === "pixverse-v7"
				? 60
				: null;
	await write(async (tx) => {
		await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,operation,created_at,file_phase,file_owner,file_references,business_id,contract,video_terms,save_seconds)
			VALUES (${job},${binding},${draft.provider},1,'{}','submitting',${draft.model},${draft.operation},10,'waiting',${owner},${live.slots.length},${live.video === "toapis" ? "business" : null},${draft.contract},${live.video === undefined ? null : "[]"},${seconds})`);
		await claimDraftMember(tx, owner, job, batch, plan.assignments, () => time);
	});
	plan.commit();
	return { job, batch, key: "fixture", draft, live, fingerprint: draftIdentity(draft).fingerprint };
}
async function store(
	{ job, batch }: { job: string; batch: string },
	receipt = ready,
	file = 2,
	copy = 1,
) {
	const key = { batch, file, copy };
	await write(async (tx) => {
		expect(await grantDraftCopy(tx, owner, key, time)).toBe(job);
		const attempt = await startDraftUpload(tx, owner, key, time);
		if (!attempt) throw new Error("Missing attempt");
		expect(
			await endDraftUpload(
				tx,
				owner,
				attempt,
				receipt.invalidExpiry ? "first-use" : "stored",
				time,
				{ expiresAt: receipt.expiresAt },
			),
		).toBeTrue();
	});
	expect(batches.store(key, job, receipt)).toBeTrue();
	return key;
}

test("a model-only member uses an assigned no-expiry receipt once, even across competing handoffs", async () => {
	const first = await claim("first");
	await store(first);
	const share = await claim("share");
	time += 3_700_000;
	await Promise.all([send()(share), send()(share)]);
	expect(posts).toEqual([
		{
			authorization: "Bearer fixture",
			body: expect.objectContaining({ image_urls: [link, hosted] }),
		},
	]);
	expect(await jobs().get("share")).toMatchObject({
		state: "waiting",
		task_id: "task",
		file_phase: "edit-recorded",
	});
	expect(await db.use((tx) => draftAssignments(tx, "share"))).toMatchObject([
		{ used: 1, authorized: 0 },
	]);
});

const assigned = (id: string) => db.use((tx) => draftAssignments(tx, id));
const starts = () => db.use((tx) => tx.all(sql`SELECT * FROM provider_start WHERE kind='submit'`));

test.each([
	"role",
	"prompt",
	"descriptor",
	"url",
	"filled",
	"builder",
	"other-request",
	"missing",
] as const)("a changed %s stops before pinning", async (change) => {
	const member = await claim("job");
	const key = await store(member);
	const { draft, live } = member;
	switch (change) {
		case "role":
			draft.slots[1].role = "other";
			break;
		case "prompt":
			draft.prompt = "other";
			break;
		case "descriptor":
			member.live = {
				...live,
				slots: [live.slots[0], { kind: "file", stage: { ...stage, digest: "b".repeat(64) } }],
			};
			break;
		case "url":
			member.live = { ...live, slots: [{ kind: "url", url: link.toLowerCase() }, live.slots[1]] };
			break;
		case "filled":
			member.live = { ...live, build: () => null };
			break;
		case "builder":
			member.live = {
				...live,
				build: () => {
					throw new Error("invalid template");
				},
			};
			break;
		case "other-request":
			member.live = parsedRequest(
				orderedBody({ ...createSeedreamDraft("toapis", "edit"), prompt: "changed" }, [link, stage]),
			);
			break;
		case "missing":
			batches.retire(key, "unreadable");
			break;
	}
	let pins = 0;
	await send({
		pin: async () => {
			pins++;
			return read;
		},
	})(member);
	expect(pins).toBe(0);
	expect(await jobs().get("job")).toMatchObject({ file_stop: "unusable", file_phase: "unsent" });
	expect(await starts()).toEqual([]);
});

test.each([
	link,
	" http://example.org/a",
	"http://example.org/a",
	"https://127.0.0.1/a",
	"https://example.org:8080/a",
	"https://upload-placeholder.example.org/reference",
	"bad",
])("a colliding or malformed receipt %s cannot fill a slot", async (url) => {
	const member = await claim("job");
	await store(member, { ...ready, url });
	await send()(member);
	expect(await jobs().get("job")).toMatchObject({
		file_stop: url === link ? "duplicate" : "unusable",
		file_stop_slot: 2,
		file_other_slot: url === link ? 1 : null,
	});
	expect(posts).toEqual([]);
});

test("only the grant owner may use a first-use-only receipt", async () => {
	const grant = await claim("grant"),
		share = await claim("share");
	await store(grant, { ...ready, invalidExpiry: true });
	await send()(share);
	await send()(grant);
	expect(posts).toHaveLength(1);
	expect(await jobs().get("grant")).toMatchObject({ state: "waiting" });
	expect(await jobs().get("share")).toMatchObject({ file_stop: "unusable" });
});

test("a credential change during pin stops a waiter but the grant keeps its captured key", async () => {
	const grant = await claim("grant");
	await store(grant);
	const share = await claim("share");
	await send({
		pin: async () => {
			await db.use((tx) => tx.run(sql`UPDATE provider_credential SET revision=2`));
			return read;
		},
	})(share);
	await send()(grant);
	expect(posts.map((p) => p.authorization)).toEqual(["Bearer fixture"]);
	expect(await jobs().get("grant")).toMatchObject({ state: "waiting" });
	expect(await jobs().get("share")).toMatchObject({ file_stop: "key-changed" });
});

test.each(["leave", "retire", "deadline", "shutdown", "gate"] as const)(
	"%s wins during pin, before the fenced POST",
	async (change) => {
		const grant = await claim("grant");
		const key = await store(grant, { ...ready, expiresAt: 100 });
		const share = await claim("share");
		const shutdown = new AbortController();
		await send({
			shutdown: shutdown.signal,
			pin: async () => {
				switch (change) {
					case "leave":
						await write((tx) =>
							reconcileDraftDispatch(tx, owner, time, {
								kind: "stop",
								job: "share",
								reason: "cancelled",
							}),
						);
						break;
					case "retire":
						await write((tx) =>
							reconcileDraftDispatch(tx, owner, time, { kind: "unreadable", key }),
						);
						break;
					case "deadline":
						time = 100;
						break;
					case "shutdown":
						shutdown.abort();
						break;
					case "gate":
						await db.use((tx) => tx.run(sql`UPDATE provider_gate SET submit_after=100`));
						break;
				}
				return read;
			},
		})(share);
		const stops = {
			leave: "cancelled",
			retire: "unusable",
			deadline: "expired-link",
			shutdown: "interrupted",
			gate: "cooldown",
		};
		expect(await jobs().get("share")).toMatchObject({
			file_stop: stops[change],
			retry_at: change === "gate" ? 100 : null,
		});
		expect(await assigned("share")).toMatchObject([{ used: 0 }]);
		expect(await starts()).toEqual([]);
		expect(posts).toEqual([]);
	},
);

test("retirement after transport starts leaves an acknowledged job tracking", async () => {
	const grant = await claim("grant");
	const key = await store(grant);
	const share = await claim("share");
	const started = Promise.withResolvers<void>(),
		finish = Promise.withResolvers<void>();
	const pending = send({
		pin: async () => async (url, init) => {
			started.resolve();
			await finish.promise;
			return read(url, init);
		},
	})(share);
	await started.promise;
	const changes = await write((tx) =>
		reconcileDraftDispatch(tx, owner, time, { kind: "unreadable", key }),
	);
	finish.resolve();
	await pending;
	expect(changes.stopped).toEqual(["grant"]);
	expect(await jobs().get("share")).toMatchObject({ state: "waiting", task_id: "task" });
	expect(posts).toHaveLength(1);
});

test.each(["expired", "retired"] as const)(
	"a receipt %s after the marker but before transport withdraws the start",
	async (reason) => {
		const member = await claim("job");
		const key = await store(member, { ...ready, expiresAt: 100 });
		const result = await send({
			edit: (...args) => {
				if (reason === "expired") time = 100;
				else batches.retire(key, "unreadable");
				return sendFileEdit(...args);
			},
		})(member);
		expect(posts).toEqual([]);
		expect(await starts()).toEqual([]);
		expect(await assigned("job")).toMatchObject([{ used: 0 }]);
		expect(result).toMatchObject({
			state: "rejected",
			file_stop: reason === "expired" ? "expired-link" : "unusable",
		});
	},
);

test.each(["throw", "reject", "unknown", "throttled"] as const)(
	"a submission that ends in %s is recorded once without retiring the receipt",
	async (outcome) => {
		const member = await claim("job");
		const key = await store(member);
		let calls = 0;
		const handoff = send({
			edit: () => {
				calls++;
				if (outcome === "throw") throw new Error("transport");
				if (outcome === "reject") return Promise.reject(new Error("lost"));
				return Promise.resolve(
					outcome === "unknown" ? { kind: "unknown" } : { kind: "throttled", retryAfter: "60" },
				);
			},
		});
		await handoff(member);
		await handoff(member);
		expect(calls).toBe(1);
		expect(await starts()).toHaveLength(1);
		expect(await assigned("job")).toMatchObject([{ used: 1, retired: null }]);
		expect(batches.read("job", key)).toEqual(ready);
		expect(await jobs().get("job")).toMatchObject({ state: "unknown", file_phase: "edit-unknown" });
		if (outcome === "throttled") {
			await send()(await claim("later"));
			expect(await jobs().get("later")).toMatchObject({ file_stop: "cooldown" });
			expect(posts).toEqual([]);
		}
	},
);

function references(reorder = false) {
	const { draft, live } = image("poyo");
	const repeated: FileDispatch = {
		input: { provider: "poyo" },
		slots: [...live.slots, live.slots[1]],
		files: [...live.files, { position: 3, stage }],
		uploads: [{ position: 2, positions: [2, 3], handle: 0 }],
		video: true,
		referenceFiles: true,
		validateTemplate: () => true,
		build: (urls) => ({
			url: poyoVideoSubmitUrl,
			body: {
				model: h3LocalReferenceKey.model,
				input: { prompt: draft.prompt, reference_image_urls: reorder ? urls.toReversed() : urls },
			},
		}),
	};
	return {
		live: repeated,
		draft: {
			...draft,
			...h3LocalReferenceKey,
			contract: videoJobContract(h3LocalReferenceKey, "a".repeat(64), {
				references: 3,
				shared: { 3: 2 },
			}),
			slots: [...draft.slots, draft.slots[1]],
		},
	};
}

test.each(["missing-expiry", "refused-slot", "reordered", "valid"] as const)(
	"H3 references validate the deadline and every repeated position (%s)",
	async (condition) => {
		const fixture = references(condition === "reordered");
		const member = await claim(
			"h3",
			{
				...fixture,
				live: {
					...fixture.live,
					accepts: (position) => condition !== "refused-slot" || position !== 3,
				},
			},
			accepted,
		);
		await store(
			member,
			condition === "missing-expiry"
				? { ...ready, invalidExpiry: true }
				: { ...ready, expiresAt: 100 },
		);
		if (condition === "reordered") {
			await expect(send()(member)).rejects.toThrow("Poyo video inputs changed.");
			expect(posts).toEqual([]);
			expect(await jobs().get("h3")).toMatchObject({ binding: accepted, file_phase: "claimed" });
			expect(await assigned("h3")).toMatchObject([{ used: 0 }, { used: 0 }]);
			return;
		}
		await send()(member);
		if (condition === "valid") {
			expect(await jobs().get("h3")).toMatchObject({
				state: "waiting",
				task_id: "task",
				binding: poyoBinding(await reviewSigner(db), "h3", fixture.draft.contract, accepted, [
					link,
					hosted,
					hosted,
				]),
			});
			expect(posts[0].body).toMatchObject({
				input: { reference_image_urls: [link, hosted, hosted] },
			});
			expect(await assigned("h3")).toMatchObject([{ used: 1 }, { used: 1 }]);
		} else {
			expect(posts).toEqual([]);
			expect(await jobs().get("h3")).toMatchObject({
				file_stop: "unusable",
				file_stop_slot: condition === "refused-slot" ? 3 : 2,
			});
		}
	},
);

test("H3 collision with a repeated public URL identifies its first position", async () => {
	const { draft, live } = references();
	const repeated = { ...live, slots: [...live.slots, live.slots[0]] };
	const member = await claim("job", {
		draft: { ...draft, slots: [...draft.slots, draft.slots[0]] },
		live: repeated,
	});
	await store(member, { ...ready, url: link, expiresAt: 100 });
	await send()(member);
	expect(posts).toEqual([]);
	expect(await jobs().get("job")).toMatchObject({
		file_stop: "duplicate",
		file_stop_slot: 2,
		file_other_slot: 1,
	});
});

test("a replacement cannot displace its predecessor at the first-use handoff", async () => {
	const first = await claim("first");
	await store(first, { ...ready, invalidExpiry: true });
	const later = await claim("later");
	expect(await send()(later)).toBeUndefined();
	await store(later, { ...ready, url: `${hosted}2` }, 2, 2);
	const stale = createDraftHandoff(db, "stale", batches, { now, pin: async () => read });
	expect(await stale(first)).toBeUndefined();
	await send()(later);
	await send()(first);
	expect(posts.map((p) => p.body)).toMatchObject([
		{ image_urls: [link, `${hosted}2`] },
		{ image_urls: [link, hosted] },
	]);
	expect(await assigned("first")).toMatchObject([{ copy: 1, used: 1 }]);
	expect(await assigned("later")).toMatchObject([{ copy: 2, used: 1 }]);
});

test.each(["collision", "late-expiry"] as const)(
	"recheck a second distinct receipt for %s",
	async (change) => {
		const { live, draft } = image();
		const second = { ...stage, digest: "c".repeat(64), handle: crypto.randomUUID() };
		const extra = draft.slots[1];
		if (extra.kind !== "file") throw new Error("Missing file");
		const multiple = parsedRequest(
			orderedBody({ ...createSeedreamDraft("toapis", "edit"), prompt: draft.prompt }, [
				link,
				stage,
				second,
			]),
		);
		const member = await claim("job", {
			draft: {
				...draft,
				slots: [...draft.slots, { ...extra, stage: second, attachment: "second" }],
			},
			live: multiple,
		});
		await store(member);
		await store(
			member,
			change === "collision" ? ready : { ...ready, url: `${hosted}2`, expiresAt: 100 },
			live.slots.length + 1,
		);
		await send({
			pin: async () => {
				time = 100;
				return read;
			},
		})(member);
		expect(posts).toEqual([]);
		expect(await jobs().get("job")).toMatchObject({
			file_stop: change === "collision" ? "duplicate" : "expired-link",
			file_stop_slot: 3,
		});
	},
);

/** Reference images by link with one local WAV, as Queue accepts them. */
function miniWav(images: readonly string[]) {
	const { draft } = image();
	const audio = { ...stage, mime: "audio/wav", size: 32000 } as const;
	const options = { resolution: "720p", duration: 4, aspect_ratio: "16:9", generate_audio: true };
	const live = parseMiniWav(
		{
			operationKey: miniImageAudioKey,
			draft: {
				model: miniImageAudioKey.model,
				operation: miniImageAudioKey.operation,
				prompt: draft.prompt,
				options,
				references: [...images, { kind: "file", stage: audio }],
			},
			count: 1,
			retryLimit: 0,
			acceptUnknown: false,
		},
		"review",
	);
	const resolved = live && resolveMiniWav(live, derivedVideoRows);
	const file = draft.slots[1];
	if (!live || !resolved || file.kind !== "file") throw new Error("Missing WAV");
	return {
		draft: {
			...draft,
			...miniImageAudioKey,
			options,
			slots: [
				...images.map((url) => ({ kind: "url" as const, role: "reference_image", url })),
				{
					...file,
					role: "reference_audio",
					stage: audio,
					profile: "wav",
					uploadContract: "audio",
				},
			],
		},
		live: miniWavSend(live, resolved.row, "business"),
	};
}

test.each(["unchanged", "collision", "role"] as const)(
	"Mini WAV handoff checks the stored receipt and filled image roles (%s)",
	async (change) => {
		const images = [
			link,
			change === "collision" ? "https://STORAGE.example.org:443/b" : `${link}2`,
		];
		const wav = miniWav(images);
		const member = await claim("wav", wav, accepted);
		await store(member, ready, 3);
		if (change === "role") {
			if (member.live.video !== "toapis") throw new Error("Missing WAV dispatch");
			const { build } = member.live;
			member.live = {
				...member.live,
				build(urls) {
					const request = build(urls);
					if (request)
						Object.assign(request.body, {
							image_with_roles: images.map((url) => ({ url, role: "first_frame" })),
						});
					return request;
				},
			};
		}
		await send()(member);
		if (change !== "unchanged") {
			expect(posts).toHaveLength(0);
			expect(await jobs().get("wav")).toMatchObject({ file_stop: "unusable" });
			return;
		}
		expect(posts[0].body).toMatchObject({
			client_business_id: "business",
			image_with_roles: images.map((url) => ({ role: "reference_image", url })),
			audio_with_roles: [{ role: "reference_audio", url: hosted }],
		});
		expect(await jobs().get("wav")).toMatchObject({ state: "waiting", task_id: "task" });
	},
);

test("a synchronous pin failure stops without a start or a second dispatch", async () => {
	const member = await claim("job");
	await store(member);
	const stopped = await send({
		pin: () => {
			throw new Error("unavailable");
		},
	})(member);
	expect(stopped).toMatchObject({ state: "rejected", file_stop: "destination" });
	expect(await send()(member)).toBeUndefined();
	expect(posts).toEqual([]);
	expect(await starts()).toEqual([]);
});

test("a confirmed model rejection preserves a usable copy for the next fresh claim", async () => {
	const member = await claim("job");
	const key = await store(member);
	const result = await send({ edit: async () => ({ kind: "rejected", reason: "media-input" }) })(
		member,
	);
	expect(result).toMatchObject({ state: "rejected", file_phase: "edit-recorded" });
	expect(batches.read("job", key)).toEqual(ready);
	expect(await send()(member)).toBeUndefined();
	const next = await claim("next");
	expect(await send()(next)).toMatchObject({ state: "waiting" });
	expect(await assigned("next")).toMatchObject([{ copy: 1, authorized: 0, used: 1 }]);
	expect(posts).toHaveLength(1);
});

test.each([
	["pixverse-v7", "sent"],
	["pixverse-v7", "expire"],
	["pixverse-v7", "no signer"],
	["pixverse-v7", "failed write"],
	["h3-max", "sent"],
	["h3-max", "expire"],
] as const)(
	"Poyo video handoff for %s with a reused receipt and outcome %s",
	async (model, outcome) => {
		const { draft } = image("poyo");
		const opening = openingFrame(model);
		const frame = {
			draft: { ...draft, ...opening, slots: [{ ...draft.slots[1], role: "start" }] },
			live: frameDispatch(stage, draft.prompt, model),
		};
		const grant = await claim("grant", frame, "a".repeat(64));
		await store(grant, receipt, 1);
		const share = await claim("share", frame, accepted);
		await claimOwner(db, scope.owner, scope.session, now());
		const replay = createFileReplayer(db, now)(scope, "share", accepted, undefined, opening);
		const lookup = async () => {
			const stored = await replay.lookup();
			if (!stored) throw new Error("Missing file claim");
			return stored;
		};
		expect(replay.replay(await lookup())).toEqual({ jobId: "share" });
		if (outcome === "no signer") await write((tx) => tx.run(sql`DELETE FROM image_review_key`));
		if (outcome === "failed write")
			await write((tx) =>
				tx.run(
					sql`CREATE TRIGGER refused BEFORE UPDATE OF binding ON image_job BEGIN SELECT RAISE(IGNORE); END`,
				),
			);
		const run = send({
			video: (...args) => {
				if (outcome === "expire") time = receipt.expiresAt;
				return sendFileVideo(...args);
			},
		});
		if (outcome === "failed write") await expect(run(share)).rejects.toThrow();
		else await run(share);
		const row = await jobs().get("share");
		expect(row?.contract).toBe(opening.contract);
		if (outcome === "sent") {
			await run(share);
			expect(row?.binding).toBe(
				poyoBinding(await reviewSigner(db), "share", opening.contract, accepted, [receipt.url]),
			);
			expect(posts).toHaveLength(1);
			expect(posts[0].body).toMatchObject({ input: { image_urls: [receipt.url] } });
			const previous = await lookup();
			expect(replay.replay(previous)).toEqual({ jobId: "share" });
			expect(replay.replay({ ...previous, active: 0 })).toEqual({ error: "invalid" });
			expect(createFileReplayer(db, now)(scope, "share", "c".repeat(64)).replay(previous)).toEqual({
				error: "invalid",
			});
			expect(await assigned("share")).toMatchObject([{ authorized: 0, used: 1 }]);
			await run(grant);
			expect((await jobs().get("grant"))?.binding).toBe(
				poyoBinding(await reviewSigner(db), "grant", opening.contract, "a".repeat(64), [
					receipt.url,
				]),
			);
			expect((await claim("later", frame, "c".repeat(64))).batch).toBe(share.batch);
			await write((tx) => tx.run(sql`UPDATE image_job SET contract=NULL WHERE id='share'`));
			expect(replay.replay(await lookup())).toEqual({ jobId: "share" });
			const swapped = model === "h3-max" ? "h3-max-turbo" : "h3-max";
			await write((tx) => tx.run(sql`UPDATE image_job SET model=${swapped} WHERE id='share'`));
			expect(replay.replay(await lookup())).toEqual({ error: "invalid" });
		} else {
			expect(row).toMatchObject({
				binding: accepted,
				file_phase: outcome === "failed write" ? "waiting" : "unsent",
			});
			expect(posts).toEqual([]);
			expect(await assigned("share")).toMatchObject([{ used: 0 }]);
			expect(await starts()).toEqual([]);
		}
	},
);

test.each([
	"sent",
	"expire",
	"no signer",
	"failed write",
	"changed limit",
	"changed business",
	"no terms",
] as const)(
	"a Mini handoff signs the filled links only when the request is sent (%s)",
	async (outcome) => {
		const wav = miniWav([link]);
		const member = await claim("wav", wav, accepted);
		await store(member, { ...ready, expiresAt: 100 }, 2);
		await claimOwner(db, scope.owner, scope.session, now());
		const { provider, model, operation } = wav.draft;
		const key = { provider, model, operation, route: "POST /v1/videos/generations" } as const;
		const replay = createFileReplayer(db, now)(scope, "wav", accepted, undefined, key);
		const lookup = async () => {
			const stored = await replay.lookup();
			if (!stored) throw new Error("Missing file claim");
			return replay.replay(stored);
		};
		// A stop between the upload and the send leaves the claim as it was accepted.
		expect(await jobs().get("wav")).toMatchObject({ binding: accepted });
		expect(await lookup()).toEqual({ jobId: "wav" });
		if (outcome === "no signer") await write((tx) => tx.run(sql`DELETE FROM image_review_key`));
		if (outcome === "failed write")
			await write((tx) =>
				tx.run(
					sql`CREATE TRIGGER refused BEFORE UPDATE OF binding ON image_job BEGIN SELECT RAISE(IGNORE); END`,
				),
			);
		const changes = {
			"changed limit": sql`save_seconds=30`,
			"changed business": sql`business_id='other'`,
			"no terms": sql`video_terms=NULL`,
		};
		const refused = !["sent", "expire", "no signer"].includes(outcome);
		if (outcome in changes)
			await write((tx) =>
				tx.run(
					sql`UPDATE image_job SET ${changes[outcome as keyof typeof changes]} WHERE id='wav'`,
				),
			);
		const run = send({
			toapisVideo: (...args) => {
				if (outcome === "expire") time = 100;
				return sendToapisFileVideo(...args);
			},
		});
		if (outcome === "changed business") await run(member);
		else if (refused) await expect(run(member)).rejects.toThrow();
		else await run(member);
		const row = await jobs().get("wav");
		if (!row) throw new Error("Missing WAV job");
		expect(row.contract).toBe(wav.draft.contract);
		if (outcome !== "sent") {
			expect(row.binding).toBe(accepted);
			expect(posts).toEqual([]);
			return;
		}
		expect(posts).toHaveLength(1);
		const guard = videoInputGuard(row, await reviewSigner(db));
		for (const [url, distinct] of [
			[hosted, false],
			[`${hosted}?sig=again`, false],
			[link, false],
			["https://storage.example.org/other", true],
		] as const)
			expect(guard?.distinctOutput?.(url)).toBe(distinct);
		expect(guard?.submittedFile?.(hosted)).toBe(true);
		expect(guard?.submittedFile?.(link)).toBe(false);
		expect(row.binding).not.toContain("example");
		for (const change of [
			{ business_id: "other" },
			{ save_seconds: 30 },
			{ contract: "{}" },
			{ operation: "video-reference-to-video" },
		] as const)
			expect(
				videoInputGuard({ ...row, ...change }, await reviewSigner(db))?.distinctOutput,
			).toBeUndefined();
		expect(await lookup()).toEqual({ jobId: "wav" });
	},
);

test("a cooldown after commit returns the draft copy and records the deadline", async () => {
	const member = await claim("job");
	await store(member);
	const until = now() + 90_000;
	using _hold = await throttleAfterCommit(
		db,
		"toapis",
		sql`SELECT 1 FROM draft_member WHERE handoff_at IS NOT NULL`,
		until,
	);
	expect(await send()(member)).toMatchObject({
		state: "rejected",
		file_stop: "cooldown",
		file_phase: "unsent",
		retry_at: until,
	});
	expect(posts).toBeEmpty();
	expect(await starts()).toBeEmpty();
	expect(await assigned("job")).toMatchObject([{ used: 0 }]);
});
