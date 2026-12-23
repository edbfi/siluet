import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { open, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { fileUploadRoutes } from "../../../shared/image-studio/file-edit";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import { flashEditOperation, seedanceEditOperation } from "../../../shared/media-catalog/registry";
import { miniTextKey } from "../../../shared/media-catalog/toapis-mini";
import { extensionMp4Profile } from "../../../shared/media-staging/descriptor";
import { seedanceRequest } from "../../../shared/video-studio/seedance";
import type { ExtensionModel } from "../../../shared/video-studio/seedance-extension";
import { draftAssignments } from "../../db/draft-batch";
import { openExtensionFixture } from "../../db/extension-trial.fixture";
import { fileAttemptStore } from "../../db/file-attempt";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { openRuntimeInstallation, type RuntimeInstallation } from "../../db/runtime-installation";
import { sendToapisFileVideo } from "../../providers/toapis/file-edit";
import { toapisVideoSubmitUrl } from "../../providers/toapis/video";
import { extensionBody } from "../../providers/toapis/video/extension";
import { toapisVideoQueueRowFor } from "../../providers/toapis/video-rows";
import { summarizeJob } from "../jobs/summary";
import { createJobTracking } from "../jobs/tracking";
import { createScratchPool } from "../media-staging/scratch";
import { createStages } from "../media-staging/stages";
import { bodySnapshot } from "../prompts/snapshot";
import { flashEditRevision, toapisVideoJobContract } from "../queue/contract";
import { extensionDistinctOutput } from "../queue/contracts/seedance-extension";
import { reviewSigner } from "../queue/review-signature";
import { createDraftBatches, type DraftScope } from "./draft-batches";
import { createDraftClaims } from "./draft-claim";
import { matchesDraft } from "./draft-handoff";
import { draftIdentity, type ResolvedDraft } from "./draft-identity";
import { createDraftLine } from "./draft-line";
import { insertExtension } from "./extension-claim.fixture";
import type { FileDispatch } from "./request";
import { orderedBody, parsedRequest } from "./request.fixture";
import { matchesSourceUpload } from "./source-upload";
import type { PinPost } from "./upload-attempts";
import { frameHandles, frameUploads } from "./video-frames";

const scope = { owner: "owner", session: "session", composer: "studio", revision: 1 };
const owner = "runtime";
const url = "https://storage.example.org/source.mp4?sig=private";
const upload = "https://api.toapis.com/v1/uploads/videos";
const options = { resolution: "720p", generate_audio: false };
let db: RuntimeInstallation;
let stages: ReturnType<typeof createStages>;
let line: ReturnType<typeof createDraftLine>;
let time: number;
const now = () => time;
const calls: string[] = [];
const authorizations: (string | null)[] = [];
const posts: unknown[] = [];
let tamper: boolean;
type Receipt = {
	url?: string;
	id?: string | undefined;
	mime_type?: string;
	size?: number;
	expires_at?: string;
};
const receipts: (Receipt | Response)[] = [];
const streamedValues: number[] = [];
let submission: Response | Error | undefined;
let business: string;
let draft: ResolvedDraft;
let live: FileDispatch;
let batches: ReturnType<typeof createDraftBatches>;
let claims: ReturnType<typeof createDraftClaims>;

async function stageClip(size: number, value: number, flash = false, extension?: ExtensionModel) {
	const mode = {
		revision: 1,
		rotated: false,
		width: 854,
		height: 480,
		mp4: {
			duration: 4,
			width: 854,
			height: 480,
			codec: "avc1" as const,
			...(flash && { flash: true as const }),
			...(extension && {
				audio: "aac-lc" as const,
				extension: {
					profile: extensionMp4Profile,
					model: extension,
					counted: { numerator: "4", denominator: "1" },
					displayRatio: { numerator: "427", denominator: "240" },
				} as const,
			}),
		},
	};
	const stage = await stages.put(
		{ ...scope, draft: crypto.randomUUID() },
		{
			...mode,
			mime: "video/mp4",
			transform: "none",
			size,
			async write(file) {
				const hash = createHash("sha256");
				const block = new Uint8Array(Math.min(size, 1_000_000)).fill(value);
				for (let offset = 0; offset < size; offset += block.length) {
					const bytes = block.subarray(0, size - offset);
					await file.writeFile(bytes);
					hash.update(bytes);
				}
				return hash.digest("hex");
			},
		},
		extension ? { generation: 1 } : {},
	);
	return {
		kind: "file",
		stage,
		role: "reference_video",
		attachment: "source",
		mode,
		profile: "mp4",
		uploadContract: "mp4",
	} as const;
}

type Transport = Parameters<typeof createDraftLine>[5] & {
	extension?: ExtensionModel;
	onPin?: (endpoint: string) => void | Promise<void>;
};

async function setup(
	size = 65_537,
	buffers = 1,
	{ onPin, extension, ...transport }: Transport = {},
	operation: typeof seedanceEditOperation | typeof flashEditOperation = seedanceEditOperation,
) {
	time = Date.now();
	receipts.length = streamedValues.length = 0;
	tamper = false;
	submission = undefined;
	calls.length = posts.length = authorizations.length = 0;
	db = await (extension ? openExtensionFixture : openRuntimeInstallation)(
		await createOwnerDirectory(),
	);
	await providerStore(db).save("toapis", "fixture", time, false, 0);
	await providerStore(db).save("poyo", "fixture", time, true, 0);
	const scratch = createScratchPool(db);
	await scratch.reclaim();
	const streamed = await scratch.streamed();
	stages = createStages(await scratch.scope("image"), { streamed, now, buffers });
	batches = createDraftBatches(2, now);
	claims = createDraftClaims(db, stages, owner, batches, now);
	// Synthetic stage after admission. The dispatch buffer cannot hold even one pull.
	const flash = operation === flashEditOperation;
	const clip = await stageClip(size, 7, flash, extension);
	const profile = "flash-mp4-avc1-video-only-v1";
	const slot = flash ? { ...clip, profile, uploadContract: profile } : clip;
	const { stage } = slot;
	draft = {
		...operation.key,
		credentialRevision: 1,
		contract: flash
			? toapisVideoJobContract(flashEditOperation.key, "a".repeat(64), flashEditRevision, "mp4")
			: null,
		prompt: "Change the sky",
		options,
		cleaning: { enabled: true, revision: 1 },
		slots: [slot],
	};
	live = {
		input: { provider: "toapis" },
		slots: [slot],
		files: [{ position: 1, stage }],
		video: "toapis",
		save: 15,
		accepts: (position) => position === 1,
		build: ([source]) => {
			const request = seedanceRequest(
				operation,
				{ ...options, frames: [{ role: "reference_video", url: source }] },
				draft.prompt,
			);
			return request && { url: toapisVideoSubmitUrl, body: request.body, business };
		},
	};
	const path = join(streamed.directory, stage.handle);
	const pin: PinPost = async (endpoint) => {
		await onPin?.(endpoint);
		return async (target, init) => {
			calls.push(target);
			authorizations.push(new Headers(init.headers).get("authorization"));
			if (endpoint !== target || init.method !== "POST") throw new Error("Unexpected POST");
			if (target === upload) {
				if (tamper) await writeFile(path, new Uint8Array(size));
				const data = Buffer.from(await new Response(init.body).arrayBuffer());
				const header = data.indexOf("\r\n\r\n");
				expect(data.toString("utf8", 0, header)).toContain(
					'filename="source.mp4"\r\nContent-Type: video/mp4',
				);
				if (flash || extension) {
					const bytes = data.subarray(header + 4, data.lastIndexOf("\r\n--"));
					expect(createHash("sha256").update(bytes).digest("hex")).toBe(stage.digest);
				}
				streamedValues.push(data[header + 4]);
				const receipt = receipts.shift();
				if (receipt instanceof Response) return receipt;
				return Response.json({
					success: true,
					data: { id: "stored", mime_type: stage.mime, size: stage.size, url, ...receipt },
				});
			}
			posts.push(JSON.parse(String(init.body)));
			if (submission instanceof Error) throw submission;
			return (
				submission ??
				Response.json({
					id: `task-${business}`,
					object: "generation.task",
					model: draft.model,
					client_business_id: business,
				})
			);
		};
	};
	line = createDraftLine(db, owner, batches, claims, () => {}, { now, pin, ...transport });
	return path;
}

afterEach(async () => {
	await line?.close();
	await stages?.close();
	await db.close();
	await rm(db.directory, { recursive: true, force: true });
});

function review(draftToReview = draft, context = scope) {
	const plan = batches.review(context, draftToReview);
	if (typeof plan === "string") throw new Error(plan);
	return plan;
}

async function enqueue(
	job: string,
	draft: ResolvedDraft,
	live: FileDispatch,
	scope: DraftScope,
	reserved = job,
	evidence: "current" | "previous" = "current",
) {
	const extension = draft.operation === "video-extension";
	if (draft.provider === "toapis") business = extension ? `siluet-${job}` : reserved;
	let dispatched = draft;
	const { terms } = review(draft, scope);
	const claimed = await claims.claim(
		{ scope, draft, terms, job, binding: job, acceptUploadCost: true },
		async (tx) => {
			if (extension) {
				const contract = await insertExtension(tx, job, owner, draft.model, time, evidence);
				dispatched = { ...draft, contract };
				return true;
			}
			await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,operation,created_at,file_phase,file_owner,file_references,business_id,contract,video_terms,save_seconds)
			VALUES (${job},${"c".repeat(64)},${draft.provider},1,'{}','submitting',${draft.model},${draft.operation},${time},'waiting',${owner},${draft.slots.length},${draft.provider === "toapis" ? reserved : null},${draft.contract},${live.video === "toapis" ? "[]" : null},${live.video === "toapis" ? live.save : null})`);
			return true;
		},
	);
	expect(claimed).toHaveProperty("position");
	await line.add({
		job,
		batch: terms.batch,
		key: "fixture",
		draft: dispatched,
		live,
		fingerprint: draftIdentity(dispatched).fingerprint,
	});
}

async function run(job: string, reserved = job) {
	const id = draft.operation === "video-extension" ? crypto.randomUUID() : job;
	await enqueue(id, draft, live, scope, reserved);
	return settled(id);
}

async function settled(job: string) {
	for (let i = 0; i < 500; i++) {
		if (
			!(await db.use((tx) =>
				tx.get(sql`SELECT 1 FROM draft_member WHERE live=1 AND job_id=${job}`),
			))
		)
			return imageJobStore(db).get(job);
		await Bun.sleep(2);
	}
	throw new Error("Dispatch did not settle");
}

async function extend(model: ExtensionModel, transport?: Transport) {
	const path = await setup(undefined, undefined, { ...transport, extension: model });
	const slot = draft.slots[0];
	if (slot.kind !== "file" || live.video !== "toapis") throw Error("Missing clip");
	const selected = { ...options, prompt: draft.prompt, duration: 5, watermark: false, seed: 0 };
	const body = extensionBody(model, selected);
	if (!body) throw Error("Missing template");
	draft = {
		...draft,
		model,
		operation: "video-extension",
		slots: [{ ...slot, profile: extensionMp4Profile, uploadContract: upload }],
		options: bodySnapshot("video", draft, body).draft.options,
	};
	live = {
		...live,
		matchesExtension: () => true,
		build: (urls) => {
			const filled = extensionBody(model, selected, urls);
			return filled && { url: toapisVideoSubmitUrl, body: filled, business };
		},
	};
	return path;
}

test.each(["seedance-2-5", "seedance-2-5-flash"] as const)(
	"%s extends only with the assigned MP4 and refuses an expired URL on replacement",
	async (model) => {
		await extend(model);
		const deadline = time + 60_000;
		const literal = url.padEnd(2048, "a");
		receipts.push({ url: literal, expires_at: new Date(deadline).toISOString() }, { url: literal });
		expect(matchesSourceUpload(live, model, draft.operation)).toBeFalse();
		const first = await run("extend");
		expect(first).toMatchObject({ state: "waiting" });
		expect(posts).toEqual([
			{
				...draft.options,
				model,
				prompt: draft.prompt,
				disable_nsfw: false,
				client_business_id: `siluet-${first?.id}`,
				video_with_roles: [{ role: "reference_video", url: literal }],
			},
		]);
		const prior = review();
		time = deadline;
		expect(batches.prepare(scope, draft, prior.terms, "stale", true)).toBe("changed");
		expect(review().terms.slots).toEqual([{ position: 1, copy: 2, transfer: "expired" }]);
		expect(await run("replacement")).toMatchObject({ file_stop: "unusable" });
		receipts.push({ url: secondUrl });
		submission = new Error("Lost acknowledgement");
		expect(await run("fresh")).toMatchObject({ state: "unknown", file_phase: "edit-unknown" });
		await line.wake();
		expect(calls).toEqual([upload, toapisVideoSubmitUrl, upload, upload, toapisVideoSubmitUrl]);
		expect(streamedValues).toEqual([7, 7, 7]);
	},
);

test.each(["current", "previous"] as const)(
	"a proven unsent extension restores its exact claim with %s evidence",
	async (evidence) => {
		const deadline = Date.now() + 60_000;
		let initial: string | null = null;
		await extend("seedance-2-5", {
			async onPin(endpoint) {
				if (endpoint === toapisVideoSubmitUrl && !initial)
					initial = (await imageJobStore(db).list())[0].contract;
			},
			toapisVideo(...args) {
				time = deadline;
				return sendToapisFileVideo(...args);
			},
		});
		const replacement = "https://replacement.example.org/second.mp4";
		receipts.push({ expires_at: new Date(deadline).toISOString() }, { url: replacement });
		const id = crypto.randomUUID();
		await enqueue(id, draft, live, scope, id, evidence);
		const stopped = await settled(id);
		if (!initial || !stopped) throw Error("Missing claim");
		expect(stopped).toMatchObject({ file_stop: "expired-link", contract: initial, task_id: null });
		expect(await db.use((tx) => draftAssignments(tx, stopped.id))).toMatchObject([{ used: 0 }]);
		const fresh = await run("fresh");
		if (!fresh) throw Error("Missing replacement");
		expect(fresh.state).toBe("waiting");
		const distinct = extensionDistinctOutput(fresh, await reviewSigner(db));
		expect(distinct?.(replacement)).toBeFalse();
		expect(distinct?.(url)).toBeTrue();
		expect(calls).toEqual([upload, upload, toapisVideoSubmitUrl]);
	},
);

test("only the measured extension stage and closed options can authorize a transfer", async () => {
	await extend("seedance-2-5");
	const slot = draft.slots[0];
	if (slot.kind !== "file" || !slot.mode.mp4) throw Error("Missing clip");
	expect(matchesDraft(live, draft)).toBeTrue();
	for (const change of [
		{ provider: "poyo" as const },
		{ route: "POST /v1/videos" },
		{ operation: "video-edit" },
		{ model: "seedance-2-5-flash" },
		{ slots: [slot, slot] },
		{ slots: [{ ...slot, role: "reference_audio" }] },
		{ slots: [{ ...slot, profile: "mp4" }] },
		{ slots: [{ ...slot, mode: { ...slot.mode, revision: 2 } }] },
		{ slots: [{ ...slot, mode: { ...slot.mode, mp4: undefined } }] },
		{ slots: [{ ...slot, stage: { ...slot.stage, generation: 2 } }] },
	])
		expect(matchesDraft(live, { ...draft, ...change })).toBeFalse();
	for (const patch of [
		{ duration: 3 },
		{ duration: 4 },
		{ duration: 4.5 },
		{ trace_id: "foreign" },
		{ video_operation: "edit" },
		{ aspect_ratio: "1:1" },
	])
		expect(matchesDraft(live, { ...draft, options: { ...draft.options, ...patch } })).toBeFalse();
});

test.each(["grant", "stream"])("extension checks the digest at %s", async (phase) => {
	const job = crypto.randomUUID();
	const path = await extend("seedance-2-5-flash");
	if (phase === "grant") {
		await db.use((tx) =>
			tx.run(sql`UPDATE provider_gate SET submit_after=${time + 10_000} WHERE provider='toapis'`),
		);
		await enqueue(job, draft, live, scope);
		await writeFile(path, new Uint8Array(live.files[0].stage.size));
		time += 10_000;
		await line.wake();
	} else {
		tamper = true;
		await enqueue(job, draft, live, scope);
	}
	expect(await settled(job)).toMatchObject({ file_stop: "stage-changed" });
	expect(await db.use((tx) => draftAssignments(tx, job))).toMatchObject([
		{ granted_to: tamper ? job : null, attempts: Number(tamper), used: 0 },
	]);
	expect(calls).toEqual(tamper ? [upload] : []);
});

const flash = (transport?: Transport) => setup(undefined, undefined, transport, flashEditOperation);

test("Flash streams one MP4 and reuses its signed receipt only within the open batch", async () => {
	await flash();
	expect(matchesSourceUpload(live, draft.model, draft.operation)).toBe(false);
	expect(await run("edit")).toMatchObject({ state: "waiting", task_id: "task-edit" });
	expect(review()).toMatchObject({
		status: ["no-expiry"],
		terms: { requiresUploadConsent: false },
	});
	expect(await run("reuse")).toMatchObject({ state: "waiting", task_id: "task-reuse" });
	expect(calls).toEqual([upload, toapisVideoSubmitUrl, toapisVideoSubmitUrl]);
	expect(streamedValues).toEqual([7]);
	expect(posts).toEqual(
		["edit", "reuse"].map((client_business_id) => ({
			model: "seedance-2-5-flash",
			prompt: "Change the sky",
			video_operation: "edit",
			duration: -1,
			aspect_ratio: "adaptive",
			resolution: "720p",
			generate_audio: false,
			output_format: "mp4",
			return_last_frame: false,
			disable_nsfw: false,
			video_with_roles: [{ role: "reference_video", url }],
			client_business_id,
		})),
	);
});

test.each([
	{ problem: "missing ID", receipt: { id: undefined }, outcome: "unknown" },
	{ problem: "blank ID", receipt: { id: " \t" }, outcome: "unknown" },
	{ problem: "wrong MIME", receipt: { mime_type: "video/quicktime" }, outcome: "unusable" },
	{ problem: "wrong size", receipt: { size: 65_536 }, outcome: "unusable" },
	{
		problem: "insecure URL",
		receipt: { url: "http://storage.example.org/source.mp4" },
		outcome: "unusable",
	},
])("Flash sends no edit for an upload receipt with $problem", async ({ receipt, outcome }) => {
	await flash();
	receipts.push(receipt);
	expect(await run("edit")).toMatchObject(
		outcome === "unknown"
			? { state: "unknown", file_phase: "upload-unknown" }
			: { state: "rejected", file_stop: "unusable" },
	);
	expect(await db.use((tx) => draftAssignments(tx, "edit"))).toMatchObject([
		{ outcome, attempts: 1, used: 0 },
	]);
	expect(streamedValues).toEqual([7]);
	expect(calls).toEqual([upload]);
});

test.each([5, 6])("Flash retries only the upload after %i transient failures", async (failures) => {
	await flash({
		random: () => 0,
		sleep: async (ms) => {
			time += ms;
		},
	});
	for (let i = 0; i < failures; i++) receipts.push(new Response(null, { status: 503 }));
	const job = await run("edit");
	const recovered = failures === 5;
	expect(streamedValues).toEqual(Array(6).fill(7));
	expect(calls).toEqual([...Array(6).fill(upload), ...(recovered ? [toapisVideoSubmitUrl] : [])]);
	expect(job).toMatchObject(
		recovered
			? { state: "waiting", task_id: "task-edit" }
			: { state: "unknown", file_phase: "upload-unknown" },
	);
	expect(await db.use((tx) => draftAssignments(tx, "edit"))).toMatchObject([
		{ attempts: 6, retries_used: 5, uncertain: failures, used: Number(recovered) },
	]);
});

test.each(["Flash edit", "extension"])(
	"%s stops when the stored receipt expires during pin",
	async (operation) => {
		const transport = {
			onPin(endpoint: string) {
				if (endpoint === toapisVideoSubmitUrl) time = deadline;
			},
		};
		if (operation === "extension") await extend("seedance-2-5-flash", transport);
		else await flash(transport);
		const deadline = time + 60_000;
		receipts.push({ expires_at: new Date(deadline).toISOString() });
		const expired = await run("edit");
		if (!expired) throw new Error("Missing claim");
		expect(expired).toMatchObject({ state: "rejected", file_stop: "expired-link" });
		expect(await db.use((tx) => draftAssignments(tx, expired.id))).toMatchObject([
			{ outcome: "stored", expires_at: deadline, used: 0 },
		]);
		expect(calls).toEqual([upload]);
		expect(review()).toMatchObject({ status: ["replace"], terms: { requiresUploadConsent: true } });
	},
);

async function rotateKey() {
	await db.use((tx) =>
		tx.run(
			sql`UPDATE provider_credential SET revision=2,ciphertext='replacement' WHERE provider='toapis'`,
		),
	);
	await line.credentialsChanged();
}

test("a Flash clip changed during the granted upload cannot reach the edit", async () => {
	await flash();
	tamper = true;
	expect(await run("edit")).toMatchObject({ file_stop: "stage-changed" });
	expect(calls).toEqual([upload]);
	expect(stages.buffered).toBe(0);
});

test("a key change before the Flash upload grant stops the waiting claim", async () => {
	await flash();
	await db.use((tx) =>
		tx.run(sql`UPDATE provider_gate SET submit_after=${time + 10_000} WHERE provider='toapis'`),
	);
	await enqueue("edit", draft, live, scope);
	await rotateKey();
	time += 10_000;
	await line.wake();
	expect(await settled("edit")).toMatchObject({ state: "rejected", file_stop: "key-changed" });
	expect(await db.use((tx) => draftAssignments(tx, "edit"))).toMatchObject([
		{ attempts: 0, granted_to: null, used: 0 },
	]);
	expect(calls).toEqual([]);
});

test("a granted Flash upload and edit keep the captured key but the next key cannot reuse the copy", async () => {
	await flash({
		async onPin(endpoint) {
			if (endpoint === upload) await rotateKey();
		},
	});
	const { batch } = review().terms;
	expect(await run("edit")).toMatchObject({ state: "waiting", task_id: "task-edit", revision: 1 });
	expect(calls).toEqual([upload, toapisVideoSubmitUrl]);
	expect(authorizations).toEqual(["Bearer fixture", "Bearer fixture"]);
	expect(batches.preview(scope, batch)).toBeNull();
	expect(review({ ...draft, credentialRevision: 2 })).toMatchObject({
		status: ["upload"],
		terms: { requiresUploadConsent: true },
	});
});

test("Flash accepts only its exact route, sole video role and measured video-only profile", async () => {
	await flash();
	const slot = draft.slots[0];
	if (slot.kind !== "file" || !slot.mode.mp4) throw Error("Missing clip");
	const { mode } = slot;
	const miniDuration = { numerator: "4", denominator: "1" };
	expect(matchesDraft(live, draft)).toBe(true);
	expect(matchesDraft(live, { ...draft, route: "POST /v1/videos/edits" })).toBe(false);
	for (const changed of [
		{ ...slot, role: "reference_audio" },
		{ ...slot, profile: "mp4-avc1-video-only-v1" },
		{ ...slot, profile: "mini-mp4-avc1-optional-aac-lc-v1" },
		{ ...slot, mode: { ...mode, mp4: undefined } },
		{ ...slot, mode: { ...mode, mp4: { ...slot.mode.mp4, audio: "aac-lc" as const } } },
		{ ...slot, mode: { ...mode, mp4: { ...slot.mode.mp4, miniDuration } } },
	])
		expect(matchesDraft(live, { ...draft, slots: [changed] })).toBe(false);
	const stage = { ...slot.stage, mime: "audio/wav", transform: "none" } as const;
	expect(
		matchesDraft(
			{ ...live, slots: [{ kind: "file", stage }], files: [{ position: 1, stage }] },
			{ ...draft, slots: [{ ...slot, stage }] },
		),
	).toBe(false);
	expect(
		matchesDraft(
			{ ...live, slots: [slot, slot], files: [...live.files, { position: 2, stage: slot.stage }] },
			{ ...draft, slots: [slot, slot] },
		),
	).toBe(false);
});

test.each([
	...["receipt", "business ID", "extra field"].map((change) => ({
		operation: "Flash edit",
		change,
	})),
	...["receipt", "duration", "extra field"].map((change) => ({ operation: "extension", change })),
])("$operation revalidates the $change before handoff", async ({ operation, change }) => {
	if (operation === "extension") await extend("seedance-2-5");
	else await flash();
	if (live.video !== "toapis") throw Error("Missing video dispatch");
	const build = live.build;
	live = {
		...live,
		build: (urls) => {
			const request = build(change === "receipt" ? [secondUrl] : urls);
			if (!request) return null;
			if (change === "business ID") return { ...request, business: "another" };
			if (change === "duration") return { ...request, body: { ...request.body, duration: 6 } };
			if (change === "extra field")
				return { ...request, body: { ...request.body, audio_with_roles: [] } };
			return request;
		},
	};
	expect(await run("invalid")).toMatchObject({ state: "rejected", file_stop: "unusable" });
	expect(calls).toEqual([upload]);
});

test.each(["wrong role", "wrong model", "wrong source", "wrong kind"])(
	"an MP4 with the %s cannot reach the edit",
	async (change) => {
		await setup();
		if (change === "wrong role") draft.slots[0].role = "reference_audio";
		if (change === "wrong model") draft.model = "seedance-2-5-flash";
		if (change === "wrong kind") {
			draft.operation = "multimodal-reference-to-video";
			draft.model = "seedance-2-mini";
			const stage = { ...live.files[0].stage, mime: "audio/wav", transform: "none" } as const;
			live = { ...live, files: [{ position: 1, stage }] };
		}
		if (change === "wrong source" && live.video === "toapis") {
			const build = live.build;
			live = { ...live, build: () => build(["https://example.org/another.mp4"]) };
		}
		expect(await run("edit")).toMatchObject({ state: "rejected", file_stop: "unusable" });
		expect(calls).toEqual(change === "wrong source" ? [upload] : []);
	},
);

test.each([
	{ model: "standard", status: 400 },
	{ model: "standard", status: 503 },
	{ model: "Flash", status: 400 },
	{ model: "Flash", status: 503 },
])(
	"a $status $model edit response leaves the MP4 eligible without resubmitting",
	async ({ model, status }) => {
		if (model === "Flash") await flash();
		else await setup();
		submission = Response.json({ error: { code: "invalid_private_assets" } }, { status });
		expect(await run("edit")).toMatchObject(
			status === 400 ? { state: "rejected", rejection: "media-input" } : { state: "unknown" },
		);
		await line.wake();
		expect(calls).toEqual([upload, toapisVideoSubmitUrl]);
		expect(review().status).toEqual(["no-expiry"]);
	},
);

test("Flash recovers a lost edit acknowledgement only on an exact business ID echo", async () => {
	await flash();
	const reserved = "siluet-00000000-0000-4000-8000-000000000001";
	submission = new Error("Connection closed after the edit POST");
	expect(await run("edit", reserved)).toMatchObject({
		state: "unknown",
		file_phase: "edit-unknown",
		task_id: null,
		business_id: reserved,
	});
	expect(posts).toMatchObject([{ client_business_id: reserved, video_with_roles: [{ url }] }]);
	const reads: string[] = [];
	const echoes = [undefined, reserved.toUpperCase(), reserved];
	const tracking = createJobTracking(db, providerStore(db), {
		now,
		random: () => 0,
		scheduleRead: () => () => {},
		fetch: async (target, init) => {
			reads.push(`${init.method} ${target}`);
			return Response.json({
				object: "generation.task",
				model: "seedance-2-5-flash",
				id: "recovered",
				status: "queued",
				client_business_id: echoes[reads.length - 1],
			});
		},
	});
	try {
		for (const echo of echoes) {
			time += 6000;
			await tracking.lookup("edit");
			expect(await imageJobStore(db).get("edit")).toMatchObject(
				echo === reserved
					? { state: "waiting", task_id: "recovered", file_phase: "edit-recorded" }
					: { state: "unknown", task_id: null, file_phase: "edit-unknown" },
			);
		}
		expect(reads).toEqual(echoes.map(() => `GET ${toapisVideoSubmitUrl}/${reserved}`));
		expect(calls).toEqual([upload, toapisVideoSubmitUrl]);
	} finally {
		await tracking.close();
	}
});

async function reportUnreadable(job: string) {
	time += 5000;
	const reads: string[] = [];
	const tracking = createJobTracking(db, providerStore(db), {
		now,
		commitUnreadable: line.commitUnreadable,
		scheduleRead: () => () => {},
		fetch: async (target) => {
			reads.push(target);
			return Response.json({
				id: `task-${job}`,
				object: "generation.task",
				model: draft.model,
				client_business_id: job,
				status: "failed",
				error: { reason: "reference_media_unreadable" },
			});
		},
	});
	try {
		await tracking.refresh(job);
	} finally {
		await tracking.close();
	}
	expect(reads).toEqual([`https://api.toapis.com/v1/videos/generations/task-${job}`]);
}

test.each(["intact", "changed"])(
	"a verified unreadable source needs a fresh grant for its %s replacement",
	async (condition) => {
		await setup();
		expect(await run("edit")).toMatchObject({ state: "waiting", task_id: "task-edit" });
		expect(calls).toEqual([upload, toapisVideoSubmitUrl]);
		expect(posts).toMatchObject([
			{
				client_business_id: "edit",
				duration: -1,
				video_with_roles: [{ role: "reference_video", url }],
			},
		]);
		expect(review().status).toEqual(["no-expiry"]);
		await reportUnreadable("edit");
		expect(await db.use((tx) => draftAssignments(tx, "edit"))).toMatchObject([
			{ used: 1, copy: 1, retired: "unreadable" },
		]);
		expect(review()).toMatchObject({
			status: ["replace"],
			terms: {
				requiresUploadConsent: true,
				slots: [{ position: 1, copy: 2, transfer: "unreadable" }],
			},
		});
		tamper = condition === "changed";
		const replacement = await run("replacement");
		if (tamper) {
			expect(replacement).toMatchObject({ file_stop: "stage-changed" });
			expect(calls).toEqual([upload, toapisVideoSubmitUrl, upload]);
		} else {
			expect(replacement).toMatchObject({ state: "waiting", task_id: "task-replacement" });
			expect(calls).toEqual([upload, toapisVideoSubmitUrl, upload, toapisVideoSubmitUrl]);
			expect(await db.use((tx) => draftAssignments(tx, "replacement"))).toMatchObject([
				{ used: 1, copy: 2, retired: null },
			]);
		}
		expect(stages.buffered).toBe(0);
	},
);

test("Flash recovery after storage and before handoff sends no edit or business-ID lookup", async () => {
	await flash({
		onPin: async (target) => {
			if (target === toapisVideoSubmitUrl) {
				// Run startup recovery while the old runtime is still outside the send fence.
				await fileAttemptStore(db, "next").recover(time);
			}
		},
	});
	const job = await run("interrupted");
	expect(job).toMatchObject({
		state: "rejected",
		file_stop: "interrupted",
		file_phase: "stored",
		task_id: null,
	});
	const slots = await db.use((tx) => draftAssignments(tx, "interrupted"));
	expect(slots).toMatchObject([{ outcome: "stored", attempts: 1, used: 0 }]);
	expect(JSON.stringify([job, slots])).not.toContain(url);
	const tracking = createJobTracking(db, providerStore(db), {
		now,
		fetch: async (target) => {
			calls.push(target);
			return new Response(null, { status: 404 });
		},
	});
	try {
		await tracking.resume();
		await tracking.refresh("interrupted");
		expect(calls).toEqual([upload]);
	} finally {
		await tracking.close();
	}
});

test("Flash requires fresh consent and a new URL after a verified unreadable source", async () => {
	await flash();
	expect(await run("edit")).toMatchObject({ state: "waiting" });
	await reportUnreadable("edit");
	const { terms } = review();
	expect(terms).toMatchObject({
		requiresUploadConsent: true,
		slots: [{ position: 1, copy: 2, transfer: "unreadable" }],
	});
	expect(batches.prepare(scope, draft, terms, "no-consent", false)).toBe("changed");
	expect(calls).toEqual([upload, toapisVideoSubmitUrl]);
	expect(await run("retired")).toMatchObject({ state: "rejected", file_stop: "unusable" });
	expect(calls).toEqual([upload, toapisVideoSubmitUrl, upload]);
	expect(await db.use((tx) => draftAssignments(tx, "retired"))).toMatchObject([
		{ copy: 2, outcome: "unusable", used: 0 },
	]);
	receipts.push({ url: secondUrl });
	expect(await run("replacement")).toMatchObject({ state: "waiting" });
	expect(posts).toMatchObject([
		{ video_with_roles: [{ url }] },
		{ video_with_roles: [{ url: secondUrl }] },
	]);
});

async function enqueueImage(bytes: Uint8Array<ArrayBuffer>) {
	const mode = { revision: 1, rotated: false, width: 256, height: 256 };
	const stage = await stages.put(
		{ ...scope, draft: crypto.randomUUID() },
		{
			...mode,
			bytes,
			size: bytes.length,
			digest: createHash("sha256").update(bytes).digest("hex"),
			mime: "image/png",
			transform: "none",
		},
	);
	const prompt = "Change the sky";
	const request = parsedRequest(
		orderedBody({ ...createSeedreamDraft("poyo", "edit"), prompt }, [stage]),
	);
	const still: ResolvedDraft = {
		...request.entry.key,
		credentialRevision: 1,
		contract: null,
		prompt,
		options: {},
		cleaning: { enabled: true, revision: 1 },
		slots: [
			{
				kind: "file",
				role: "reference",
				attachment: "image",
				stage,
				mode,
				profile: "still",
				uploadContract: "image",
			},
		],
	};
	await enqueue("image", still, request, { ...scope, composer: "image" });
}

test("a queued 50 MB MP4 streams beside a buffered image and stops if changed between attempts", async () => {
	const bytes = new Uint8Array(32_000);
	const imageStarted = Promise.withResolvers<void>();
	const releaseImage = Promise.withResolvers<void>();
	const chunks: number[] = [];

	const reservations: number[] = [];
	const path = await setup(50_000_000, bytes.length, {
		balance: async () => null,
		pin: async () => {
			return async (target, init) => {
				calls.push(target);
				if (target === fileUploadRoutes.poyo) {
					imageStarted.resolve();
					await releaseImage.promise;
					return Response.json({ success: false, code: 400 }, { status: 400 });
				}
				if (target !== upload || !(init.body instanceof ReadableStream))
					throw Error("Unexpected POST");
				reservations.push(stages.buffered);
				for await (const chunk of init.body) chunks.push(chunk.byteLength);
				return new Response(null, { status: 503 });
			};
		},
		sleep: async (ms) => {
			// The first POST has drained. Change one byte without changing the file size.
			const file = await open(path, "r+");
			try {
				await file.write(new Uint8Array([0]));
			} finally {
				await file.close();
			}
			time += ms;
		},
	});
	try {
		await enqueueImage(bytes);
		await imageStarted.promise;
		expect(stages.buffered).toBe(bytes.length);
		await db.use((tx) =>
			tx.run(sql`UPDATE provider_gate SET submit_after=${time + 10_000} WHERE provider='toapis'`),
		);
		await enqueue("edit", draft, live, scope);
		expect(await db.use((tx) => draftAssignments(tx, "edit"))).toMatchObject([
			{ outcome: "reserved", granted_to: null, attempts: 0 },
		]);
		expect(calls).toEqual([fileUploadRoutes.poyo]);
		time += 10_000;
		await line.wake();
		expect(await settled("edit")).toMatchObject({ file_stop: "stage-changed" });
		expect(stages.buffered).toBe(bytes.length);
		expect(reservations).toEqual([bytes.length]);
		expect(calls).toEqual([fileUploadRoutes.poyo, upload]);
		const payload = chunks.slice(1, -1); // Exclude the multipart header and trailer.
		expect(payload.reduce((sum, size) => sum + size, 0)).toBe(50_000_000);
		expect(Math.max(...payload)).toBe(65_536);
		expect(await db.use((tx) => draftAssignments(tx, "edit"))).toMatchObject([
			{ granted_to: "edit", attempts: 1, uncertain: 1, used: 0 },
		]);
	} finally {
		releaseImage.resolve();
	}
	await settled("image");
	expect(stages.buffered).toBe(0);
});

const miniOptions = { ...options, duration: 7, aspect_ratio: "9:16" };
const secondUrl = "https://storage.example.org/second.mp4?sig=private";
const miniBody = (urls: readonly string[]) => ({
	...miniOptions,
	model: miniTextKey.model,
	prompt: "Change the sky",
	return_last_frame: false,
	disable_nsfw: false,
	video_with_roles: urls.map((url) => ({ url, role: "reference_video" as const })),
});

async function mini(order: readonly number[]) {
	await setup();
	const first = draft.slots[0];
	if (first.kind !== "file") throw new Error("Missing first stage");
	const clips = [first];
	for (let i = 1; i <= Math.max(...order); i++)
		clips.push(await stageClip(first.stage.size, 7 + i));
	const slots = order.map((index) => ({ ...clips[index], attachment: String(index) }));
	const key = { ...miniTextKey, operation: "video-reference-to-video" } as const;
	const row = toapisVideoQueueRowFor(key);
	if (!row) throw new Error("Missing Mini row");
	draft = {
		...draft,
		...key,
		options: miniOptions,
		slots,
		contract: toapisVideoJobContract(key, row.contract, row.basis, undefined, {
			references: slots.length,
		}),
	};
	const files = slots.map(({ stage }, index) => ({ stage, position: index + 1 }));
	const handles = frameHandles(files);
	if (!handles) throw new Error("Missing Mini file group");
	live = {
		input: { provider: "toapis" },
		slots,
		files,
		uploads: frameUploads(files, handles),
		video: "toapis",
		save: 15,
		accepts: (position) => position >= 1 && position <= slots.length,
		build: (urls) => ({ url: toapisVideoSubmitUrl, body: miniBody(urls), business }),
	};
}

test.each([
	{ order: [0], values: [7], urls: [url] },
	{ order: [1, 0], values: [8, 7], urls: [secondUrl, url] },
	{ order: [0, 1, 0], values: [7, 8], urls: [url, secondUrl, url] },
	{
		order: [2, 0, 1],
		values: [9, 7, 8],
		urls: ["https://storage.example.org/third.mp4", url, secondUrl],
	},
])(
	"Mini streams each distinct MP4 once and fills the ordered G11c body for $order",
	async ({ order, values, urls }) => {
		await mini(order);
		receipts.push(...Array.from(new Set(urls), (url) => ({ url })));
		expect(await run("guide")).toMatchObject({ state: "waiting", task_id: "task-guide" });
		expect(streamedValues).toEqual([...values]);
		expect(calls).toEqual([...values.map(() => upload), toapisVideoSubmitUrl]);
		expect(posts).toEqual([{ ...miniBody(urls), client_business_id: "guide" }]);
		expect(stages.buffered).toBe(0);
	},
);

test.each(["fresh", "retired", "other file"])(
	"Mini replaces only the expired MP4 and checks the %s URL",
	async (result) => {
		await mini([0, 1, 0]);
		const deadline = time + 60_000;
		receipts.push({ url }, { url: secondUrl, expires_at: new Date(deadline).toISOString() });
		expect(await run("initial")).toMatchObject({ state: "waiting" });
		const prior = review();
		expect(prior.status).toEqual(["no-expiry", "stored", "no-expiry"]);
		time = deadline;
		const replacement = review();
		expect(replacement).toMatchObject({
			status: ["no-expiry", "replace", "no-expiry"],
			terms: {
				requiresUploadConsent: true,
				slots: [
					{ position: 1, copy: 1, transfer: "share" },
					{ position: 2, copy: 2, transfer: "expired" },
					{ position: 3, copy: 1, transfer: "share" },
				],
			},
		});
		expect(batches.prepare(scope, draft, prior.terms, "stale", true)).toBe("changed");
		expect(batches.prepare(scope, draft, replacement.terms, "no-consent", false)).toBe("changed");
		expect(calls).toEqual([upload, upload, toapisVideoSubmitUrl]);
		const fresh = "https://storage.example.org/new.mp4?sig=fresh";
		receipts.push({
			url:
				result === "fresh"
					? fresh
					: result === "retired"
						? `${secondUrl.replace("storage", "STORAGE")}#new`
						: url,
		});
		const job = await run("replacement");
		expect(streamedValues).toEqual([7, 8, 8]);
		if (result === "fresh") {
			expect(job).toMatchObject({ state: "waiting" });
			expect(posts).toEqual([
				{ ...miniBody([url, secondUrl, url]), client_business_id: "initial" },
				{ ...miniBody([url, fresh, url]), client_business_id: "replacement" },
			]);
			expect(await db.use((tx) => draftAssignments(tx, "replacement"))).toMatchObject([
				{ file: 1, copy: 1, used: 1 },
				{ file: 2, copy: 2, used: 1 },
				{ file: 1, copy: 1, used: 1 },
			]);
		} else {
			expect(job).toMatchObject({ state: "rejected", file_stop: "unusable" });
			expect(calls).toEqual([upload, upload, toapisVideoSubmitUrl, upload]);
			expect(review().status).toEqual(["no-expiry", "replace", "no-expiry"]);
		}
	},
);

test("a confirmed Mini asset refusal cannot identify the failed copy", async () => {
	await mini([0, 1, 0]);
	receipts.push({ url }, { url: secondUrl });
	submission = Response.json({ error: { code: "invalid_private_assets" } }, { status: 400 });
	const job = await run("guide");
	expect(job).toMatchObject({ state: "rejected", rejection: "media-input" });
	if (!job) throw new Error("Missing Mini job");
	expect(summarizeJob(job, true, time).message).toContain("refused the uploaded video references");
	expect(review().status).toEqual(["no-expiry", "no-expiry", "no-expiry"]);
	expect(calls).toEqual([upload, upload, toapisVideoSubmitUrl]);
});

test("Mini requires a reviewed route and at least one file", async () => {
	await mini([0]);
	expect(matchesSourceUpload(live, draft.model, draft.operation)).toBe(false);
	expect(
		matchesSourceUpload(
			{ ...live, slots: [], files: [] },
			draft.model,
			draft.operation,
			draft.route,
		),
	).toBe(false);
});

test.each([
	"role",
	"route",
	"operation",
	"missing repeat",
	"swapped files",
	"mixed sources",
	"too many",
])("Mini refuses %s before the first transfer", async (change) => {
	await mini(change === "too many" ? [0, 1, 0, 1] : [0, 1, 0]);
	if (change === "role") draft.slots[2].role = "first_frame";
	if (change === "route") draft.route = "POST /v1/videos/edits";
	if (change === "operation") draft.operation = "image-reference-to-video";
	if (change === "missing repeat") live = { ...live, files: live.files.slice(0, 2) };
	if (change === "swapped files") {
		const [a, b, c] = live.files;
		live = { ...live, files: [a, { ...b, stage: c.stage }, { ...c, stage: b.stage }] };
	}
	if (change === "mixed sources") {
		const link = { kind: "url", url: secondUrl, role: "reference_video" } as const;
		const slots = [draft.slots[0], link, draft.slots[2]];
		draft = { ...draft, slots };
		live = { ...live, slots, files: [live.files[0], live.files[2]] };
	}
	expect(await run("invalid")).toMatchObject({ state: "rejected", file_stop: "unusable" });
	expect(calls).toEqual([]);
});

test.each(["reordered", "extra media", "wrong duration"])(
	"Mini refuses a filled body with %s at handoff",
	async (change) => {
		await mini([0, 1]);
		receipts.push({ url }, { url: secondUrl });
		if (live.video !== "toapis") throw new Error("Missing Mini dispatch");
		live = {
			...live,
			build: (urls) => ({
				url: toapisVideoSubmitUrl,
				body: {
					...miniBody(change === "reordered" ? [...urls].reverse() : urls),
					...(change === "extra media" && { audio_with_roles: [] }),
					...(change === "wrong duration" && { duration: 10 }),
				},
				business,
			}),
		};
		expect(await run("invalid")).toMatchObject({ state: "rejected", file_stop: "unusable" });
		expect(calls).toEqual([upload, upload]);
	},
);
