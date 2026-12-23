import { expect, type Page } from "@playwright/test";
import { imageJobStore } from "../../src/lib/server/db/image-job-store";
import { openInstallation } from "../../src/lib/server/db/installation";
import { c2Key, c2Options, c2Profile } from "../../src/lib/server/providers/poyo/c2-qualification";
import { contractC2Colour } from "../../src/lib/server/services/queue/c2-contract";
import { reviewSigner } from "../../src/lib/server/services/queue/review-signature";
import {
	buildDerivedVideoBody,
	createDerivedVideoDraft,
} from "../../src/lib/shared/video-studio/derived-video";
import { providerFixtureKeys, startProviderFixtures } from "../fixtures/provider-connections";
import { c2AutoFixture, c2ProductionRows } from "../fixtures/video/c2-qualification";
import { c2Composer, c2Prompt as prompt } from "./c2-composer";
import { ownerRequest } from "./owner-session";
import { viewQueuedJob } from "./queued-job";

const c2Task = "poyo_c2_delivery_fixture";
export const c2Build = process.env.SILUET_C2_AUTO_BUILD;
const candidate = c2Build ? c2AutoFixture() : undefined;
const { held, qualified } = candidate ?? c2ProductionRows();

/** Read the stopped app's actual persisted claim, including the authenticated request. */
export async function checkC2Claim(directory: string, id: string) {
	const db = await openInstallation(directory);
	try {
		const job = await imageJobStore(db).get(id);
		if (!job) throw Error("Missing C2 job.");
		const sign = await reviewSigner(db);
		if (candidate) expect(contractC2Colour(sign, job)).toBeUndefined();
		expect(contractC2Colour(sign, job, candidate?.qualification.issuers)).toBe("bt709");
		expect(JSON.parse(job.contract ?? "{}")).toMatchObject({
			rowDigest: qualified.contract,
			c2: { profile: c2Profile, options: c2Options },
		});
	} finally {
		await db.close();
	}
}

// Keep the measurement path on the same HTTP routes without loading the composer into the sample.
export async function queueC2(page: Page, origin: string, journey: "delivery" | "measurement") {
	const composer = journey === "delivery" ? c2Composer(page) : null;
	if (composer) {
		await page.goto(`${origin}/video?model=poyo:seedance-2.5`);
		await composer.settings("1080p");
		await composer.prompt.fill(prompt);
	}
	const draft = createDerivedVideoDraft(qualified, prompt);
	expect(draft.options).toEqual(c2Options);
	const expected = {
		batch: { composer: crypto.randomUUID(), revision: 0, attachments: [] },
		operationKey: c2Key,
		draft,
		count: 1,
		retryLimit: 0,
		acceptUnknown: false,
	};
	// Review signs the original key and draft in browser field order. Replay that exact request.
	let payload = expected;
	if (composer) {
		await page.route(
			"**/video/review",
			async (route) => {
				payload = route.request().postDataJSON();
				await route.continue();
			},
			{ times: 1 },
		);
	}
	const client = ownerRequest(page);
	const headers = { origin };
	const response = composer
		? await composer.requestReview()
		: await client.post(`${origin}/video/review`, { headers, data: payload });
	expect(response.status()).toBe(200);
	expect(payload).toEqual({
		...expected,
		batch: {
			composer: expect.stringMatching(/^[a-f0-9-]{36}$/),
			revision: expect.any(Number),
			attachments: [],
		},
	});
	const review = await response.json();
	expect(review.batch).toEqual({
		position: 1,
		status: [],
		terms: {
			batch: expect.stringMatching(/^[a-f0-9-]{36}$/),
			revision: payload.batch.revision,
			requiresUploadConsent: false,
			slots: [],
		},
	});
	expect(review.preview).toEqual(buildDerivedVideoBody(qualified, draft));
	expect(JSON.stringify(review)).not.toContain(qualified.contract);
	if (composer) {
		await expect(composer.review).toContainText("Estimated 456 Poyo.ai credits");
		for (const text of [review.wording.samePath, review.wording.routing, review.wording.save])
			await expect(composer.review).toContainText(text);
	}
	expect(review.blockers).toEqual([]);
	expect(review.quote).toMatchObject({ status: "known", perRequest: "456" });
	expect(review.requiresAcknowledgement).toBe(true);
	const accepted = {
		...payload,
		batch: { ...payload.batch, terms: review.batch.terms, acceptUploadCost: false },
		token: review.token,
		acknowledgeD4: true,
	};
	const submit = (data: typeof accepted) => client.post(`${origin}/video/queue`, { headers, data });
	let stale: typeof accepted | undefined;
	if (composer) {
		expect(
			(await submit({ ...accepted, draft: { ...draft, prompt: "Changed after Review" } })).status(),
		).toBe(400);
		const unused = await client.post(`${origin}/video/review`, { headers, data: payload });
		expect(unused.status()).toBe(200);
		const second = await unused.json();
		expect(second.batch).toEqual(review.batch);
		stale = { ...accepted, token: second.token };
		expect(stale.token).not.toBe(accepted.token);
		// Without interception Chromium can report null for the signed Queue body below.
		await page.route("**/video/queue", (route) => route.continue(), { times: 1 });
	}
	const started = performance.now();
	const queued = composer ? await composer.queue() : await submit(accepted);
	expect(queued.status()).toBe(200);
	if ("request" in queued) expect(queued.request().postDataJSON()).toEqual(accepted);
	const { jobId } = await queued.json();
	expect(jobId).toMatch(/^[a-f0-9-]{36}$/);
	if (composer) await viewQueuedJob(page, jobId);
	else await page.goto(`${origin}/jobs/${jobId}`);
	await expect(page.getByRole("link", { name: "Open saved video" })).toHaveAttribute(
		"href",
		`/gallery/${jobId}`,
		{ timeout: 30000 },
	);
	return {
		id: String(jobId),
		saveElapsedMs: performance.now() - started,
		async checkHeldAfterRestart() {
			if (!stale) throw Error("Only delivery tests issue an unused Review.");
			client.reset();
			const expired = await submit(stale);
			expect(expired.status()).toBe(409);
			expect(await expired.json()).toEqual({ error: "stale" });
			const replay = await submit(accepted);
			expect(replay.status()).toBe(200);
			expect(await replay.json()).toEqual({ jobId });
			expect(
				(await client.post(`${origin}/video/review`, { headers, data: payload })).status(),
			).toBe(400);
			const ordinary = createDerivedVideoDraft(held, prompt);
			expect(ordinary.options).toEqual({ ...c2Options, resolution: "720p", aspect_ratio: "21:9" });
			const current = await client.post(`${origin}/video/review`, {
				headers,
				data: { ...payload, draft: ordinary },
			});
			expect((await current.json()).quote).toMatchObject({ status: "known", perRequest: "252" });
		},
	};
}

export function c2Provider(path: string) {
	const sent: string[] = [];
	let offline = false;
	const fixture = startProviderFixtures(async (request, route) => {
		if (offline) return new Response(null, { status: 503 });
		if (route === "/poyo/submit" && request.method === "POST") {
			sent.push(await request.text());
			return Response.json({ code: 200, data: { task_id: c2Task, status: "not_started" } });
		}
		if (route === `/poyo/status/${c2Task}`)
			return Response.json({
				code: 200,
				data: {
					task_id: c2Task,
					status: "finished",
					credits_amount: 456,
					files: [{ file_type: "video", file_url: "https://93.184.216.34/result/video" }],
				},
			});
		if (route === "/media/video") return new Response(Bun.file(path));
		return null;
	});
	return {
		...fixture,
		goOffline() {
			offline = true;
		},
		checkSubmission() {
			expect(fixture.requests.filter(({ method }) => method === "POST")).toEqual([
				{ path: "/poyo/submit", method: "POST", key: providerFixtureKeys.poyo },
			]);
			expect(sent).toEqual([
				JSON.stringify(
					buildDerivedVideoBody(qualified, createDerivedVideoDraft(qualified, prompt)),
				),
			]);
		},
	};
}
