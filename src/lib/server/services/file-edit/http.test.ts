import { expect, test } from "bun:test";
import type { RequestEvent } from "@sveltejs/kit";
import { createSeedreamDraft } from "../../../shared/image-studio/seedream";
import type { CleaningSetting } from "../../../shared/media-staging/cleaning";
import type { PreparationStop, PreparedMedia } from "../media-cleanup/preparation";
import { PreparationError } from "../media-cleanup/preparation-bytes";
import { stageFile } from "../media-staging/http";
import { CleaningChangedError, StageError } from "../media-staging/stages";
import { fileAction } from "./http";

const draft = crypto.randomUUID();
const descriptor = {
	mime: "image/png",
	transform: "original",
	draft,
	handle: crypto.randomUUID(),
	digest: "a".repeat(64),
	size: 3,
	deadline: 1_800_000_000_000,
};

function event(
	outcome: () => Promise<unknown>,
	{
		admitted = { enabled: false, revision: 4 },
		current = { enabled: true, revision: 5 },
		media = { width: 30, height: 20 } as PreparedMedia,
	} = {},
) {
	const request = new Request(`https://studio.test/image/files/${draft}`, {
		method: "POST",
		headers: { "content-type": "application/octet-stream" },
		body: new Uint8Array([1, 2, 3]),
	});
	const studio = {
		access: { live: async () => "creator" },
		cleaning: { read: async () => current },
		stages: {
			put: async (_scope: unknown, _media: unknown, { generation }: { generation?: number }) =>
				generation === undefined ? descriptor : { ...descriptor, generation },
		},
		async prepareMedia(
			_body: unknown,
			_signal: AbortSignal,
			commit: (media: PreparedMedia, stop: PreparationStop) => Promise<unknown>,
			noted?: (setting: CleaningSetting | null) => void,
		) {
			noted?.(admitted);
			const result = await outcome();
			return result === "commit"
				? commit(media, { signal: request.signal, deadline: Infinity })
				: result;
		},
	};
	return {
		request,
		params: { draft },
		locals: {
			owner: "creator",
			session: { username: "creator", digest: "d".repeat(64) },
			studio,
		},
	} as unknown as RequestEvent;
}

test("a staged copy carries the admission setting beside its seven-key descriptor", async () => {
	const response = await stageFile(event(async () => "commit"));
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({
		stage: descriptor,
		shape: { width: 30, height: 20 },
		enabled: false,
		revision: 4,
	});
});

test("the staging header binds the preparation and rejects malformed values before reading media", async () => {
	let preparations = 0;
	const post = (value: string) => {
		const input = event(async () => {
			preparations++;
			return "commit";
		});
		input.request.headers.set("x-siluet-stage-generation", value);
		return stageFile(input);
	};
	for (const value of ["", "0", "01", "-1", "1.5", "2e1", "1, 2", "9007199254740992", "private"]) {
		const response = await post(value);
		expect(response.status).toBe(400);
		expect(await response.json()).toEqual({ error: "Unavailable." });
	}
	expect(preparations).toBe(0);
	expect(await (await post("12")).json()).toMatchObject({
		stage: { ...descriptor, generation: 12 },
	});
	expect(preparations).toBe(1);
});

test("a staged copy's oriented size returns as its shape, beside the unchanged descriptor (G15)", async () => {
	// A sideways phone JPEG staged as 3024 × 4032, whether cleaned or sent as the original.
	for (const transform of ["reencoded-rotation", "original"])
		for (const [width, height] of [
			[3024, 4032],
			[30, 20],
		]) {
			const media = { transform, width, height } as unknown as PreparedMedia;
			const response = await stageFile(event(async () => "commit", { media }));
			expect(await response.json()).toEqual({
				stage: descriptor,
				shape: { width, height },
				enabled: false,
				revision: 4,
			});
		}
});

test("a refusal carries the admission setting", async () => {
	const response = await stageFile(
		event(async () => {
			throw new PreparationError("declined", ["The PNG contains trailing data.", "Export again."]);
		}),
	);
	expect(response.status).toBe(422);
	expect(await response.json()).toEqual({
		error: "The PNG contains trailing data. Export again.",
		code: "declined",
		enabled: false,
		revision: 4,
	});
});

test("a refusal before the setting was read carries the current setting", async () => {
	const response = await stageFile(
		event(
			async () => {
				throw new StageError("Local scratch full");
			},
			{ admitted: null as unknown as CleaningSetting },
		),
	);
	expect(await response.json()).toMatchObject({ code: "stage", enabled: true, revision: 5 });
});

test("a copy overtaken by a setting change answers 409 cleaning-changed", async () => {
	const response = await stageFile(
		event(async () => {
			throw new CleaningChangedError();
		}),
	);
	expect(response.status).toBe(409);
	expect(await response.json()).toMatchObject({
		code: "cleaning-changed",
		enabled: true,
		revision: 5,
	});
});

test("duplicate positions answer only the signed-in owner's session, before Queue runs", async () => {
	const calls: unknown[] = [];
	const observed: unknown[] = [];
	const action = (signedIn: boolean, references: unknown[], batch?: unknown) =>
		fileAction(
			{
				request: new Request("https://studio.test/image/file-review", {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						batch,
						draft: {
							...createSeedreamDraft("toapis", "edit"),
							prompt: "Blend them",
							references,
						},
						count: 1,
						retryLimit: 0,
						acceptUnknown: false,
					}),
				}),
				locals: {
					owner: signedIn ? "creator" : null,
					session: signedIn ? { username: "creator", digest: "d".repeat(64) } : null,
					studio: {
						queue: {
							observe: async (...args: unknown[]) => {
								observed.push(args);
								return null;
							},
						},
						files: {
							review: async (...args: unknown[]) => {
								calls.push(args);
								return { ok: true };
							},
						},
					},
				},
			} as unknown as RequestEvent,
			"review",
			"image",
		);
	const twice = [
		{ kind: "file", stage: descriptor },
		{ kind: "file", stage: descriptor },
	];
	const out = await action(false, twice);
	expect([out.status, await out.json()]).toEqual([400, { error: "invalid" }]);
	const duplicate = await action(true, twice);
	expect([duplicate.status, await duplicate.json()]).toEqual([
		400,
		{ error: "duplicate", positions: [1, 2] },
	]);
	expect(calls).toEqual([]);
	const ok = await action(true, [
		{ kind: "file", stage: descriptor },
		{ kind: "url", url: "https://images.example.com/a.png" },
	]);
	expect(ok.status).toBe(200);
	expect(calls).toHaveLength(1);
	expect((calls[0] as [{ owner: string; session: string }])[0]).toEqual({
		owner: "creator",
		session: "d".repeat(64),
	});
	const batch = { composer: crypto.randomUUID(), revision: 1, attachments: [crypto.randomUUID()] };
	const one = twice.slice(0, 1);
	expect((await action(true, one, batch)).status).toBe(200);
	expect(calls[1]).toMatchObject([
		{ owner: "creator", session: "d".repeat(64), batch },
		expect.anything(),
	]);
	expect((await action(true, twice, { ...batch, revision: 2 })).status).toBe(400);
	expect((await action(true, one, { ...batch, owner: "other" })).status).toBe(400);
	expect(observed).toEqual(
		[1, 2].map((revision) => ["creator", { ...batch, revision, session: "d".repeat(64) }]),
	);
	expect(calls).toHaveLength(2);
});

test("more local files than Poyo.ai uploads in one request answer 400 uploads with the count", async () => {
	const files = Array.from({ length: 11 }, (_, index) => ({
		kind: "file",
		stage: {
			...descriptor,
			handle: crypto.randomUUID(),
			digest: (index + 1).toString(16).padStart(64, "0"),
		},
	}));
	for (const operation of ["review", "submit"] as const) {
		const answer = { error: "uploads", provider: "poyo", files: 11, limit: 10 } as const;
		const response = await fileAction(
			{
				request: new Request(`https://studio.test/image/file-${operation}`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						draft: {
							model: "minimax-h3-image",
							operation: "reference-image-edit",
							prompt: "Blend them",
							options: {},
							references: files,
						},
						operationKey: {
							provider: "poyo",
							model: "minimax-h3-image",
							route: "POST /api/generate/submit",
							operation: "reference-image-edit",
						},
						count: 1,
						retryLimit: 0,
						acceptUnknown: false,
					}),
				}),
				locals: {
					owner: "creator",
					session: { username: "creator", digest: "d".repeat(64) },
					studio: { files: { review: async () => answer, submit: async () => answer } },
				},
			} as unknown as RequestEvent,
			operation,
			"image",
		);
		expect([operation, response.status, await response.json()]).toEqual([operation, 400, answer]);
	}
});

test("each file route accepts only its own media: video bodies on image routes and image bodies on video routes are invalid", async () => {
	const calls: unknown[] = [];
	const imageBody = {
		draft: {
			...createSeedreamDraft("toapis", "edit"),
			prompt: "Blend them",
			references: [{ kind: "file", stage: descriptor }],
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
	const videoBody = {
		draft: {
			model: "h3-max",
			operation: "first-frame-to-video",
			prompt: "The lantern drifts",
			options: { duration: 5, resolution: "768p" },
			frames: [{ kind: "file", stage: descriptor }],
		},
		operationKey: {
			provider: "poyo",
			model: "h3-max",
			route: "POST /api/generate/submit",
			operation: "first-frame-to-video",
		},
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
	const action = (path: string, body: unknown, media: "image" | "video") =>
		fileAction(
			{
				request: new Request(`https://studio.test${path}`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify(body),
				}),
				locals: {
					owner: "creator",
					session: { username: "creator", digest: "d".repeat(64) },
					studio: {
						files: {
							review: async (...args: unknown[]) => {
								calls.push(args);
								return { ok: true };
							},
							frames: {
								review: async (...args: unknown[]) => {
									calls.push(args);
									return { ok: true };
								},
							},
						},
					},
				},
			} as unknown as RequestEvent,
			"review",
			media,
		);
	const wrongImage = await action("/image/file-review", videoBody, "image");
	expect([wrongImage.status, await wrongImage.json()]).toEqual([400, { error: "invalid" }]);
	const wrongVideo = await action("/video/file-review", imageBody, "video");
	expect([wrongVideo.status, await wrongVideo.json()]).toEqual([400, { error: "invalid" }]);
	expect(calls).toEqual([]);
	expect((await action("/image/file-review", imageBody, "image")).status).toBe(200);
	expect((await action("/video/file-review", videoBody, "video")).status).toBe(200);
	expect(calls).toHaveLength(2);
});
