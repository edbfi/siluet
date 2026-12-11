import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { createDerivedDraft } from "../../../shared/image-studio/derived";
import { queueRowFor } from "../../../shared/media-catalog/image-queue";
import { openInstallation } from "../../db/installation";
import { recordSnapshot } from "../../db/inventory-store";
import { providerStore } from "../../db/provider-store";
import { derivedImageContract, derivedRows, parseDerivedRequest } from "./derived";
import { createSubmissionQueue, type DerivedQueueOptions } from "./submission";

const model = "gemini-nano-banana-3-official";
const priorPage = { accessed: "2026-12-10", sha256: "44c44d5" };
const priorContracts = {
	"text-to-image": "93bd8beda4c4ff81b2cbbecd1d727b2a59830580902a1998cba2c38dfa83461f",
	"reference-image-edit": "3a41f3994ebdcbc6db2ee5dd5f08617903e1ca99a0f34f3a4ab08218b70a6556",
};

test.each(["text-to-image", "reference-image-edit"] as const)(
	"Official Nano Banana 3 %s renews unused Reviews after the re-pin and replays claimed Reviews",
	async (operation) => {
		const key = {
			provider: "toapis",
			model,
			route: "POST /v1/images/generations",
			operation,
		} as const;
		const row = queueRowFor(key);
		if (!row) throw new Error("Missing Official Nano Banana 3 queue row.");
		const reference = "https://images.example.net/paper-kite.png";
		const edit = operation === "reference-image-edit";
		const draft = {
			...createDerivedDraft(row, "A green paper kite with a translucent tail"),
			options: {
				background: "transparent",
				size: edit ? "auto" : "4:3",
				quality: "4K",
				"metadata.grounding": "none",
			},
			...(edit && { references: [{ kind: "url", url: reference }] }),
		};
		const raw = { operationKey: key, draft, count: 1, retryLimit: 0 };
		const input = parseDerivedRequest({ ...raw, acceptUnknown: false }, "review");
		if (!input) throw new Error("The fixture draft does not review.");
		const click = (token: string, acceptUnknown = true) => {
			const parsed = parseDerivedRequest({ ...raw, token, acceptUnknown }, "submit");
			if (!parsed) throw new Error("The fixture click does not parse.");
			return parsed;
		};

		const directory = await createOwnerDirectory();
		let db = await openInstallation(directory);
		const dispatched: unknown[] = [];
		const now = Date.parse("2026-12-11T12:00:00Z");
		const queue = (options?: DerivedQueueOptions) =>
			createSubmissionQueue(
				db,
				providerStore(db).credential,
				async (_id, _provider, _key, request) => {
					dispatched.push(request);
				},
				async () => ({}),
				() => now,
				undefined,
				undefined,
				options,
			);
		try {
			await providerStore(db).save("toapis", "offline-official-nano-key", now, false, 0);
			await db.use((conn) =>
				recordSnapshot(conn, {
					origin: "https://toapis.com",
					scope: "image",
					revision: 1,
					generation: 1,
					checkedAt: now,
					result: { outcome: "succeeded", models: [model] },
				}),
			);
			const before = await queue({
				rows: { ...derivedRows, row: () => ({ ...row, page: priorPage }) },
				contracts: () => priorContracts[operation],
			});
			const claimedReview = await before.review("owner", input);
			const unusedReview = await before.review("owner", input);
			if (!("token" in claimedReview) || !("token" in unusedReview))
				throw new Error("The prior row did not produce both Reviews.");
			expect(claimedReview.wording.samePath).toContain("2026-12-10 (44c44d5)");
			const claimedClick = click(claimedReview.token);
			const claimed = await before.submit("owner", claimedClick);
			if (!("jobId" in claimed)) throw new Error("The prior Review did not claim.");
			expect(dispatched).toHaveLength(1);

			await db.close();
			db = await openInstallation(directory);
			const after = await queue();
			const stale = await after.submit("owner", click(unusedReview.token));
			expect(stale).toMatchObject({ error: "stale" });
			if (!("review" in stale)) throw new Error("The unused Review was not renewed.");
			expect(stale.review.wording.samePath).toContain("2026-12-11 (b30814b)");
			expect(stale.review.quote).toEqual(unusedReview.quote);
			expect(stale.review.acceptUnknown).toBe(false);
			expect(derivedImageContract(key)).not.toBe(priorContracts[operation]);
			expect(await after.submit("owner", claimedClick)).toEqual(claimed);
			expect(await after.submit("owner", click(stale.review.token, false))).toEqual({
				error: "invalid",
			});
			expect(dispatched).toHaveLength(1);
			expect(await db.use((conn) => conn.all(sql`SELECT id FROM image_job`))).toEqual([
				{ id: claimed.jobId },
			]);
			expect(await after.submit("owner", click(stale.review.token))).toHaveProperty("jobId");
			const expected = {
				method: "POST",
				url: "https://toapis.com/v1/images/generations",
				body: {
					model,
					prompt: draft.prompt,
					background: "transparent",
					size: draft.options.size,
					quality: "4K",
					metadata: { grounding: "none" },
					disable_nsfw: false,
					n: 1,
					...(edit && { image_urls: [reference] }),
				},
			};
			expect(dispatched).toEqual([expected, expected]);
		} finally {
			await db.close();
			await rm(directory, { recursive: true, force: true });
		}
	},
);
