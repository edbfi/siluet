import { expect, test } from "bun:test";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { h3MaxShape } from "../../../../../tests/fixtures/video/real-clips";
import { seedanceProClips } from "../../../../../tests/fixtures/video/seedance-pro";
import { writeTextFrameClip } from "../../../../../tests/fixtures/video/text-frame-mp4";
import { actions } from "../../../../routes/jobs/actions.server";
import { providerStore } from "../../db/provider-store";
import { saveIntentStore } from "../../db/save-intent";
import type { DeliveryFixture } from "../gallery/original-delivery.fixture";
import { insert } from "../gallery/seedream-save.fixture";
import { tenSeconds } from "../gallery/video-limits.fixture";
import { capture } from "../queue/contracts/original-delivery";
import {
	created,
	day,
	due,
	finished,
	key,
	openDelivery,
	stampedSuite,
} from "./seedance-pro.fixture";
import { beforeCommit, completedTrial, openSave } from "./seedance-pro-save.fixture";

const saved = { save_due: null, save_attempt: null, save_hold: null, save_tries: 0 };
const linkEnd = due + day;
const resultLinks = (f: DeliveryFixture) =>
	f.db.use((db) => db.all(sql`SELECT deadline,ciphertext IS NULL AS erased FROM job_result_link`));

stampedSuite("Seedance Pro automatic Save", () => {
	const { landscape, portrait } = seedanceProClips;
	for (const restarted of [false, true])
		test.each([tenSeconds(1920, 1088), landscape, portrait])(
			`saves $width × $height for $seconds seconds, after a restart=${restarted}`,
			async (shape) => {
				await using f = await openDelivery();
				const { id, link, current, charges } = await completedTrial(f, 10);
				const path = join(f.db.directory, "fixture.mp4");
				const clip = await writeTextFrameClip(path, shape, { interleave: true });
				if (restarted) await f.restart();
				await using s = openSave(f);
				s.control.media = async () => new Response(Bun.file(path));
				await s.run(id, restarted ? undefined : link);
				expect(s.requests).toEqual(restarted ? ["status", "download"] : ["download"]);
				expect(await current()).toMatchObject(saved);
				const { width, height, seconds: duration } = shape;
				expect(await s.gallery.get(id)).toMatchObject({ width, height, duration });
				expect(await s.gallery.originals([id])).toMatchObject([
					{ classification: "verified", available: true, size: clip.bytes },
				]);
				const file = await s.gallery.exportOriginal(id, new AbortController().signal);
				if (!file) throw Error("Missing export");
				const digest = new Bun.CryptoHasher("sha256");
				digest.update(await Bun.file(file.path).arrayBuffer());
				expect(digest.digest("hex")).toBe(clip.sha256);
				expect(await charges()).toEqual([]);
			},
		);

	test("a restarted worker claims a completed trial once", async () => {
		await using f = await openDelivery();
		const { id } = await completedTrial(f);
		await f.restart();
		await f.db.use(async (db) => {
			await db.run(sql.raw("CREATE TABLE claims(id TEXT)"));
			await db.run(
				sql.raw(`CREATE TRIGGER claimed AFTER UPDATE OF save_attempt ON image_job
				WHEN OLD.save_attempt IS NULL AND NEW.save_attempt IS NOT NULL
				BEGIN INSERT INTO claims VALUES(NEW.id); END`),
			);
		});
		await using s = openSave(f);
		s.worker.start();
		// A worker that gives its claim back at once would never become idle.
		await Promise.race([s.worker.idle(), Bun.sleep(1000)]);
		expect(await f.db.use((db) => db.all(sql`SELECT id FROM claims`))).toEqual([{ id }]);
		expect(s.requests).toEqual(["status", "download"]);
	});

	test("a trial sends no input, so a damaged link history never stops its Save", async () => {
		await using f = await openDelivery();
		const { id, link, current } = await completedTrial(f);
		await f.db.use((db) => db.run(sql`UPDATE job_result_window SET cutoff=0, history='[ ]'`));
		await using s = openSave(f);
		await s.run(id, link);
		expect(s.requests).toEqual(["download"]);
		expect(await current()).toMatchObject(saved);
	});

	test("an intact stored file is never downloaded again", async () => {
		await using f = await openDelivery();
		const { id, link, current } = await completedTrial(f);
		{
			await using s = openSave(f);
			// Stop after the file commits and before anything checks it.
			using _commit = beforeCommit(() => void s.worker.close());
			await s.run(id, link);
			expect(s.requests).toEqual(["download"]);
		}
		expect(await current()).toMatchObject(saved);
		await f.restart();
		await saveIntentStore(f.db).recoverCrashed(due + 20_000);
		await using s = openSave(f);
		await s.run(id, link);
		s.worker.deliver(id, link);
		await s.later();
		expect(await s.retry(id)).toBe(false);
		await s.jobs.refresh(id, "status");
		await s.later();
		expect(s.requests).toEqual(["status"]);
		expect(await current()).toMatchObject(saved);
		expect(await s.gallery.originals([id])).toMatchObject([{ classification: "verified" }]);
		expect(await s.gallery.get(id)).not.toBeNull();
	});

	test("a damaged file is fetched again within its tries, then by Retry", async () => {
		await using f = await openDelivery();
		const { id, link, current } = await completedTrial(f);
		await using s = openSave(f);
		s.control.media = async () => new Response(h3MaxShape().subarray(0, -5000));
		await s.run(id, link);
		expect(await current()).toMatchObject({ save_tries: 1, save_hold: null });
		await s.later();
		await s.later();
		await s.later();
		expect(s.requests).toEqual(["download", "download", "download"]);
		expect(await current()).toMatchObject({ save_tries: 3, save_hold: "failed", save_due: null });
		s.control.media = async () => new Response(h3MaxShape());
		expect(await s.retry(id)).toBe(true);
		await s.worker.idle();
		expect(s.requests.slice(3)).toEqual(["status", "download"]);
		expect(await current()).toMatchObject(saved);
	});

	test("a crash during a transfer costs one try and keeps the first deadline", async () => {
		await using f = await openDelivery();
		const { id, current } = await completedTrial(f);
		const claims = saveIntentStore(f.db);
		expect(
			await claims.claimStaged(id, "crashed", {
				clock: () => due,
				bytes: capture.bytes,
				limit: capture.bytes,
				canSchedule: () => true,
			}),
		).toMatchObject({ id, save_attempt: "crashed" });
		await f.restart();
		await saveIntentStore(f.db).recoverCrashed(due + 100);
		expect(await current()).toMatchObject({
			save_attempt: null,
			save_tries: 1,
			save_hold: null,
			save_due: expect.any(Number),
			save_outcome: JSON.stringify({ retryUntil: linkEnd }),
		});
		await using s = openSave(f);
		s.control.time += 3_600_000;
		await s.run();
		expect(s.requests).toEqual(["status", "download"]);
		expect(await current()).toMatchObject(saved);
	});

	test("a trial and the next ordinary Save both finish", async () => {
		await using f = await openDelivery();
		const { id, link, job } = await completedTrial(f);
		const other = await insert(f, true);
		await f.db.use((db) =>
			db.run(
				sql`UPDATE image_job SET save_due=${due + 1},created_at=${created},submission_recorded_at=${created},revision=${job.revision} WHERE id=${other}`,
			),
		);
		const room = {
			clock: () => due + 1,
			bytes: capture.bytes,
			limit: 2 * capture.bytes,
			canSchedule: () => true,
		};
		// The trial now keeps its place in the line. Before, a held trial was passed over.
		expect(await saveIntentStore(f.db).claimStaged(other, "following", room)).toBe("refresh");
		await using s = openSave(f);
		s.control.media = async (url) =>
			new Response(url.pathname === "/other.png" ? referencePng : h3MaxShape());
		s.worker.deliver(other, { url: "https://media.example.org/other.png", fallback: null });
		await s.run(id, link);
		expect(s.requests).toEqual(["download", "download"]);
		for (const each of [id, other]) expect(await s.gallery.get(each)).not.toBeNull();
	});

	test("a removed trial downloads again only when asked", async () => {
		await using f = await openDelivery();
		const { id, link, current } = await completedTrial(f);
		await using s = openSave(f);
		await s.run(id, link);
		expect(await s.gallery.removeOriginals(id, "remove")).toBe(true);
		await s.later();
		expect(s.requests).toEqual(["download"]);
		expect(await current()).toMatchObject({ ...saved, save_hold: "removed" });
		expect(await s.retry(id)).toBe(true);
		await s.worker.idle();
		expect(s.requests).toEqual(["download", "status", "download"]);
		expect(await current()).toMatchObject(saved);
	});

	/** The Jobs page posts this form for Retry download and Download again. */
	async function button({ worker, jobs }: ReturnType<typeof openSave>, id: string) {
		const body = new FormData();
		body.set("id", id);
		const event = {
			request: new Request("http://localhost/jobs?/download", { method: "POST", body }),
			locals: { studio: { autoSave: worker, jobs } },
		};
		const answer = await actions.download(
			event as unknown as Parameters<typeof actions.download>[0],
		);
		return !(answer && "status" in answer);
	}
	const paused = { pause_reason: "authorization", save_attempt: null, save_tries: 0 };
	async function pausedSave(f: DeliveryFixture) {
		const trial = await completedTrial(f);
		await f.restart();
		const s = openSave(f);
		s.control.reply = async () => Response.json({}, { status: 401 });
		await s.run();
		expect(s.requests.splice(0)).toEqual(["status"]);
		expect(await trial.current()).toMatchObject({ ...paused, save_due: due, save_hold: null });
		s.control.reply = async () => finished();
		s.control.time += 60_000;
		return { ...trial, s };
	}

	test("before the link deadline Retry checks a paused task itself", async () => {
		await using f = await openDelivery();
		const { id, current, s } = await pausedSave(f);
		await using _s = s;
		// Refresh alone leaves the pending Save paused, and so does the storage call.
		await s.jobs.refresh(id, "status");
		expect(s.requests.splice(0)).toEqual(["status"]);
		expect(await current()).toMatchObject({ ...paused, save_hold: null });
		expect(await s.worker.retry(id)).toBe(false);
		s.control.time += 60_000;
		expect(await button(s, id)).toBe(true);
		await s.worker.idle();
		expect(s.requests).toEqual(["status", "download"]);
		expect(await current()).toMatchObject({ ...saved, pause_reason: null });
	});

	test("after the link deadline a paused task needs Refresh before Retry", async () => {
		await using f = await openDelivery();
		const { id, current, s } = await pausedSave(f);
		await using _s = s;
		s.control.time = linkEnd;
		await s.later(0);
		expect(await current()).toMatchObject({ ...paused, save_due: null, save_hold: "failed" });
		expect(await s.worker.retry(id)).toBe(false);
		expect(await button(s, id)).toBe(false);
		expect(s.requests).toEqual([]);
		await s.jobs.refresh(id, "status");
		expect(await current()).toMatchObject({ pause_reason: null, save_hold: "failed" });
		s.control.time += 60_000;
		expect(await button(s, id)).toBe(true);
		await s.worker.idle();
		expect(s.requests).toEqual(["status", "status", "download"]);
		expect(await current()).toMatchObject(saved);
	});

	test("a removed or replaced key never resumes, even if it is the same key", async () => {
		await using f = await openDelivery();
		const { id, link, current } = await completedTrial(f);
		const { revision } = await current();
		const creds = providerStore(f.db);
		await creds.remove("poyo");
		expect(await creds.save("poyo", key, due, true, revision + 1)).toBe(true);
		await using s = openSave(f);
		await s.run(id, link);
		await s.jobs.refresh(id, "status");
		expect(await button(s, id)).toBe(false);
		await s.later();
		expect(await current()).toMatchObject({ save_due: due, save_hold: null, save_tries: 0 });
		s.control.time = linkEnd;
		await s.later(0);
		expect(await current()).toMatchObject({ save_due: null, save_hold: "failed" });
		expect(await button(s, id)).toBe(false);
		expect(s.requests).toEqual([]);
	});

	test("Refresh and a recovery read never renew an expired link", async () => {
		await using f = await openDelivery();
		const { id, current } = await completedTrial(f);
		await f.restart();
		await using s = openSave(f);
		const expired = [{ deadline: linkEnd, erased: 1 }];
		s.control.time = linkEnd - 1;
		s.control.reply = async () => {
			// The reply arrives after the first link's deadline.
			s.control.time = linkEnd;
			return finished();
		};
		await s.run();
		expect(s.requests).toEqual(["status"]);
		expect(await current()).toMatchObject({ save_due: null, save_hold: "failed" });
		s.control.time = linkEnd + 60_000;
		s.control.reply = async () => finished();
		await s.jobs.refresh(id, "status");
		await s.later(0);
		expect(s.requests).toEqual(["status", "status"]);
		expect(await current()).toMatchObject({ save_due: null, save_hold: "failed" });
		expect(await resultLinks(f)).toEqual(expired);
		// Only the creator can ask for another copy, and only until the result expires.
		s.control.time += 60_000;
		expect(await button(s, id)).toBe(true);
		await s.worker.idle();
		expect(await current()).toMatchObject(saved);
		expect(await resultLinks(f)).toEqual(expired);
	});

	test("nothing can retrieve an expired result", async () => {
		await using f = await openDelivery();
		const { id, link, current } = await completedTrial(f);
		await using s = openSave(f);
		s.control.time = due + 3 * day;
		await s.run(id, link);
		expect(await current()).toMatchObject({ save_due: null, save_hold: null });
		expect(await button(s, id)).toBe(false);
		await s.jobs.refresh(id, "status");
		await s.later();
		expect(await button(s, id)).toBe(false);
		expect(s.requests).toEqual(["status"]);
		expect(await s.gallery.originals([id])).toEqual([]);
	});

	test("Refresh racing the recovery read saves once under the first deadline", async () => {
		await using f = await openDelivery();
		const { id, current } = await completedTrial(f);
		await f.restart();
		await using s = openSave(f);
		const reply = Promise.withResolvers<Response>();
		s.control.reply = () => reply.promise;
		const refresh = s.jobs.refresh(id, "status");
		while (!s.requests.length) await Bun.sleep(1);
		const joined = Promise.withResolvers<void>();
		s.control.reading = joined.resolve;
		s.worker.start();
		await joined.promise;
		reply.resolve(finished());
		await refresh;
		await s.worker.idle();
		expect(s.requests).toEqual(["status"]);
		expect(await current()).toMatchObject({
			save_due: expect.any(Number),
			save_tries: 0,
			save_outcome: JSON.stringify({ retryUntil: linkEnd }),
		});
		s.control.reply = async () => finished();
		await s.later(60_000);
		expect(s.requests).toEqual(["status", "status", "download"]);
		expect(await current()).toMatchObject(saved);
	});
});
