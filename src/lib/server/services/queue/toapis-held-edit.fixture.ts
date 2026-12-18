import { expect } from "bun:test";
import { createHash } from "node:crypto";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import type { StageDescriptor } from "../../../shared/image-studio/file-edit";
import type { ToapisImageRow } from "../../../shared/media-catalog/queue-row";
import { imageJobStore } from "../../db/image-job-store";
import { providerStore } from "../../db/provider-store";
import { fileDispatcher } from "../file-edit/dispatch";
import type { ImageFileOptions } from "../file-edit/image/queue";
import { createFileQueue } from "../file-edit/queue";
import { parseFileRequest } from "../file-edit/request";
import { orderedBody } from "../file-edit/request.fixture";
import { openTestStages } from "../file-edit/stages.fixture";
import { nanoHarness } from "./toapis-nano.fixture";

export async function checkHeldFileEdit(
	{ row, options }: { row: ToapisImageRow; options: ImageFileOptions },
	prompt: string,
	reference?: string,
) {
	const h = await nanoHarness(row.key.model);
	const { scope, clock: now, loadFeeds } = h;
	let stages = await openTestStages(h.db, { now });
	const edited = Promise.withResolvers<void>();
	const calls: string[] = [];
	const dispatch = fileDispatcher(h.db, "before", () => {}, {
		now,
		pin: async () => async () => {
			throw new Error("Unexpected transport.");
		},
		upload: async () => {
			calls.push("upload");
			return { kind: "ready", url: "https://cdn.example.net/kite.png" };
		},
		edit: async () => {
			calls.push("edit");
			edited.resolve();
			return { kind: "accepted", taskId: "tsk_img_kite_local" };
		},
	});
	const before = await createFileQueue(
		h.db,
		"before",
		stages,
		providerStore(h.db).credential,
		dispatch,
		{ now, loadFeeds, ...options },
	);
	const current = async () =>
		createFileQueue(
			h.db,
			"after",
			stages,
			providerStore(h.db).credential,
			async () => {
				calls.push("unexpected");
				throw new Error("Unexpected dispatch.");
			},
			{ now, loadFeeds },
		);
	let after = await current();
	try {
		const bytes = new Uint8Array(referencePng);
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
		const request = (file: StageDescriptor = stage, token?: string) => {
			const raw = orderedBody(
				createDerivedDraft(row, prompt),
				reference ? [reference, file] : [file],
				{
					operationKey: row.key,
					acceptUnknown: !!token,
					token,
				},
			);
			const parsed = parseFileRequest(raw, token ? "submit" : "review");
			if (!parsed || "error" in parsed || !("derived" in parsed))
				throw new Error("Invalid file fixture.");
			return parsed;
		};
		const first = await before.review(scope, request());
		if (!("token" in first)) throw new Error(`Missing file Review: ${JSON.stringify(first)}`);
		const click = request(first.files[0].stage, first.token);
		expect(await after.review(scope, request())).toEqual({ error: "invalid" });
		expect(await after.submit(scope, click)).toEqual({ error: "stale" });
		expect(await imageJobStore(h.db).list()).toHaveLength(0);
		expect(calls).toEqual([]);
		const claimed = await before.submit(scope, click);
		if (!("jobId" in claimed)) throw new Error(`No claim: ${JSON.stringify(claimed)}`);
		await edited.promise;
		await before.close();
		await after.close();
		await stages.close();
		await h.restart();
		stages = await openTestStages(h.db, { now });
		after = await current();
		expect(await after.submit(scope, click)).toEqual(claimed);
		expect(await after.submit(scope, { ...click, acceptUnknown: false })).toEqual({
			error: "invalid",
		});
		expect(await h.finish(claimed.jobId)).toMatchObject({ state: "completed", library: "saved" });
		expect(calls).toEqual(["upload", "edit"]);
		expect(h.downloads).toHaveLength(1);
	} finally {
		await before.close();
		await after.close();
		await stages.close();
		await h.close();
	}
}
