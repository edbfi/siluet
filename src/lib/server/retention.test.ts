import { expect, test } from "bun:test";
import { mkdir, readdir, rename, rmdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import sharp from "sharp";
import {
	finished,
	first,
	gallery,
	hour,
	image,
	needsMask,
	serve,
	task,
} from "../../../tests/fixtures/jobs";
import {
	attachmentId,
	scriptedProvider,
	sketchRequest,
	testStudio,
} from "../../../tests/fixtures/studio";
import { retentionKinds } from "../core/retention";

const day = 24 * hour;
const empty = { count: 0, bytes: 0, repeats: 0, revision: expect.any(String) };

test("only events expire by default, and their configured age survives reopening and pruning", async () => {
	await using opened = await testStudio(scriptedProvider(), { connect: false });
	const { retention, diagnostics } = opened.studio;
	await opened.studio.settled();
	const rules = await retention.read();
	expect(retentionKinds.map((kind) => rules[kind].days)).toEqual([30, null, null, null, null]);
	await expect(retention.configure("events", null)).rejects.toMatchObject({ status: 400 });
	await expect(retention.configure("prompts", 0)).rejects.toMatchObject({ status: 400 });
	await retention.configure("events", 45);
	diagnostics.record({ type: "test", message: "old", level: "info" });
	opened.clock.now += 45 * day - 1;
	await diagnostics.prune();
	expect((await diagnostics.list({})).events).toHaveLength(1);
	expect(await retention.preview("events", 45)).toEqual(empty);
	opened.clock.now++;
	await using next = await opened.crash();
	await next.studio.settled();
	expect((await next.studio.retention.read()).events).toMatchObject({
		days: 45,
		count: 0,
		lastRun: next.clock.now,
	});
	next.studio.diagnostics.record({ type: "test", message: "new", level: "info" });
	const review = await next.studio.retention.preview("events", 0);
	expect(review.count).toBe(1);
	await next.studio.retention.clean("events", 0, review);
	expect((await next.studio.retention.read()).events).toMatchObject({ days: 45, count: 0 });
});

test("Save inputs and Save prompts apply independently at Send, even for the same draft", async () => {
	const provider = scriptedProvider();
	await using opened = await testStudio(provider);
	const { preferences, attachments, retention } = opened.studio;
	const id = attachmentId();
	await opened.attach(id, "\0\0\0\x18ftypisom test");
	const cases = [];
	for (const savePrompts of [false, true]) {
		await preferences.set("savePrompts", savePrompts);
		for (const saveInputs of [false, true]) {
			await preferences.set("saveInputs", saveInputs);
			const job = await first(
				opened.send({ prompt: "One bird", video_url: id }, { clipSeconds: { [id]: 3.25 } }),
			);
			cases.push({ job, saveInputs, savePrompts });
			await opened.studio.settled();
			provider.tasks.set((await opened.job(job)).task ?? "", finished([]));
			await opened.after(2000);
		}
	}
	await preferences.set("saveInputs", false);
	await attachments.release(id);
	await opened.after(8 * day);
	expect((await retention.read()).inputs.count).toBe(1);
	await using next = await opened.crash();
	for (const { job, saveInputs, savePrompts } of cases) {
		expect(!!(await next.job(job)).input).toBe(savePrompts);
		expect(await next.studio.attachments.retained(job)).toHaveLength(saveInputs ? 1 : 0);
	}
	expect(await next.studio.retention.preview("inputs", 0)).toMatchObject({ count: 1, repeats: 1 });
	await next.studio.preferences.set("savePrompts", false);
	expect(await next.studio.retention.preview("inputs", 0)).toMatchObject({ count: 1, repeats: 0 });
	const lengths = () =>
		next.storage.use((db) =>
			db.all(sql`SELECT kept, seconds FROM job_attachment WHERE seconds IS NOT NULL`),
		);
	expect(await lengths()).toEqual([
		{ kept: 1, seconds: 3.25 },
		{ kept: 1, seconds: 3.25 },
	]);
	await next.studio.retention.clean("inputs", 0);
	expect(await lengths()).toEqual([]);
});

test("five edits share the prepared image and mask until the last job and draft let go", async () => {
	const provider = scriptedProvider();
	await using opened = await testStudio(provider, { savePrompts: true });
	const { preferences, attachments, retention } = opened.studio;
	await preferences.set("saveInputs", true);
	const photo = attachmentId(),
		mask = attachmentId();
	await opened.attach(
		photo,
		await sharp(image)
			.withExif({ IFD0: { Artist: "Ada" } })
			.jpeg()
			.toBuffer(),
	);
	await opened.attach(mask, image);
	const input = { prompt: "Edit", image_urls: [photo], mask_url: mask };
	const ids = [];
	for (let i = 0; i < 5; i++) {
		const id = await first(opened.send(input));
		ids.push(id);
		await opened.studio.settled();
		provider.tasks.set((await opened.job(id)).task ?? "", finished([]));
		await opened.after(2000);
	}
	expect(provider.uploads).toHaveLength(2);
	for (const file of provider.uploads)
		expect((await sharp(file.bytes).metadata()).exif).toBeUndefined();
	const bytes = provider.uploads.reduce((sum, file) => sum + file.bytes.length, 0);
	expect((await retention.read()).inputs).toMatchObject({ count: 2, bytes });
	expect(await retention.preview("inputs", 0)).toEqual({ ...empty, held: 2 });
	await attachments.release(photo);
	await attachments.release(mask);
	await opened.after(day - 1);
	expect(await retention.preview("inputs", 1)).toEqual(empty);
	await opened.after(1);
	await using next = await opened.crash();
	const { retention: cleanup, attachments: files } = next.studio;
	const last = ids.at(-1) ?? "";
	expect((await next.job(last)).input).toEqual(input);
	expect((await files.retained(last)).map((file) => file.id)).toEqual([photo, mask].sort());
	const review = await cleanup.preview("inputs", 1);
	expect(review).toMatchObject({ count: 2, bytes, repeats: 5 });
	const workspace = crypto.randomUUID();
	await files.hold(last, workspace);
	await expect(cleanup.clean("inputs", 1, review)).rejects.toMatchObject({ status: 409 });
	expect(await cleanup.preview("inputs", 1)).toEqual({ ...empty, held: 2 });
	await files.release(photo, workspace);
	await files.release(mask, workspace);
	await next.after(60_000);
	await cleanup.clean("inputs", 1, review);
	expect(await readdir(join(next.directory, "attachments"))).toEqual([]);
	for (const id of ids) expect(await files.retained(id)).toEqual([]);
	expect(await cleanup.preview("prompts", 1)).toMatchObject({ count: 5, repeats: 0 });
	expect(provider.submissions).toHaveLength(5);
});

test("the original upload and edits in other tabs hold independently through a restart", async () => {
	const provider = scriptedProvider();
	await using opened = await testStudio(provider);
	const { attachments, preferences, retention } = opened.studio;
	await preferences.set("saveInputs", true);
	const id = attachmentId();
	const original = crypto.randomUUID();
	const editor = crypto.randomUUID();
	const third = crypto.randomUUID();
	await attachments.receive(id, new Response(image).body, {
		name: "input.png",
		size: image.length,
		unchanged: false,
		signal: new AbortController().signal,
		workspace: original,
	});
	const job = await first(opened.send({ image_urls: [id] }));
	await opened.studio.settled();
	provider.tasks.set("task-1", finished([]));
	await opened.after(2000);
	await attachments.hold(job, editor);
	await attachments.release(id, editor);
	await opened.after(60_000);
	expect(await retention.preview("inputs", 0)).toEqual({ ...empty, held: 1 });
	await attachments.hold(job, original);
	await attachments.hold(job, editor);
	await attachments.hold(job, third);
	await attachments.release(id, original);
	await attachments.release(id, editor);
	await opened.after(60_000);
	await using next = await opened.crash();
	const { retention: cleanup, attachments: files } = next.studio;
	await cleanup.clean("inputs", 0);
	expect(await files.retained(job)).toHaveLength(1);
	await Promise.all([files.hold(job, third), files.releaseWorkspace(third)]);
	await next.after(59_999);
	expect(await cleanup.preview("inputs", 0)).toEqual({ ...empty, held: 1 });
	await next.after(1);
	expect((await cleanup.preview("inputs", 0)).count).toBe(1);
	await files.hold(job, editor);
	await next.after(7 * day - 1);
	expect(await cleanup.preview("inputs", 0)).toEqual({ ...empty, held: 1 });
	await next.after(1);
	expect((await cleanup.preview("inputs", 0)).count).toBe(1);
	await files.hold(job, original);
	const inclusive = await cleanup.preview("inputs", 0, true);
	expect(inclusive).toMatchObject({ count: 1, held: 1, includeDrafts: true });
	await next.after(100);
	await files.hold(job, editor);
	await expect(cleanup.clean("inputs", 0, inclusive)).rejects.toMatchObject({ status: 409 });
	await cleanup.clean("inputs", 0, await cleanup.preview("inputs", 0, true));
	expect(await files.retained(job)).toEqual([]);
});

test("a new charge, unresolved reply or unfinished task protects its copies", async () => {
	const provider = scriptedProvider();
	await using opened = await testStudio(provider, { savePrompts: true });
	const { retention } = opened.studio;
	const url = opened.host("a", serve(image));
	await task(opened, provider, finished([url], { charge: { state: "pending" } }));
	provider.answers.push(() => ({ outcome: "unknown", message: "" }));
	await opened.send({ prompt: "Lost reply" });
	await opened.send({ prompt: "Drawing" });
	await opened.studio.settled();
	expect((await retention.read()).prompts.count).toBe(3);
	expect(await retention.preview("prompts", 0)).toEqual(empty);
	expect(await retention.preview("images", 0)).toEqual(empty);
	provider.tasks.set("task-1", finished([url]));
	await opened.after(30_000);
	expect(await retention.preview("prompts", 0)).toMatchObject({ count: 1, repeats: 1 });
	expect((await retention.preview("images", 0)).count).toBe(1);
});

test("a continued task keeps every earlier request until its last answer and charge", async () => {
	const provider = scriptedProvider();
	await using opened = await testStudio(provider, { savePrompts: true });
	const { retention } = opened.studio;
	const original = await task(opened, provider, needsMask("task-1"));
	const answer = async (parent: string, task: string) => {
		const id = await first(
			opened.send({ task_id: task }, { operation: "mask", continues: parent }),
		);
		await opened.studio.settled();
		return id;
	};
	const second = await answer(original, "task-1");
	provider.tasks.set("task-2", needsMask("task-2"));
	await opened.after(hour);
	await answer(second, "task-2");
	expect(await retention.preview("prompts", 0)).toEqual(empty);
	provider.tasks.set("task-3", finished([], { charge: { state: "pending" } }));
	await opened.after(2000);
	expect(await retention.preview("prompts", 0)).toEqual(empty);
	provider.tasks.set("task-3", finished([]));
	await opened.after(30_000);
	expect(await retention.preview("prompts", 0)).toMatchObject({ count: 3, repeats: 0 });
});

test("output cleanup includes previews, survives job removal and preserves receipts", async () => {
	const provider = scriptedProvider();
	await using opened = await testStudio(provider, { savePrompts: true });
	const { retention, jobs } = opened.studio;
	const press = sketchRequest(opened.studio, { prompt: "Dawn" });
	const id = await first(jobs.send(press));
	await opened.studio.settled();
	const clip = Buffer.from("\0\0\0\x18ftypisom test", "latin1");
	provider.tasks.set(
		"task-1",
		finished([opened.host("still", serve(image)), opened.host("clip", serve(clip))]),
	);
	await opened.after(2000);
	const [still, video] = (await opened.job(id)).files;
	if (!still || !video) throw new Error("Missing file.");
	await opened.studio.gallery.setPoster(video.id, image);
	await opened.after(day - 1);
	expect(await retention.preview("images", 1)).toEqual(empty);
	await opened.after(1);
	const review = await retention.preview("images", 1);
	expect(review.count).toBe(1);
	expect(review.bytes).toBeGreaterThan(image.length);
	await retention.clean("images", 1, review);
	expect((await opened.job(id)).files.map((file) => file.id)).toEqual([video.id]);
	expect(await readdir(join(opened.directory, "previews"))).toEqual([video.id]);
	await jobs.act(id, "remove");
	expect(await retention.preview("videos", 1)).toMatchObject({ count: 1, repeats: 0 });
	await retention.clean("videos", 1);
	expect(await gallery(opened)).toEqual([]);
	expect(await readdir(join(opened.directory, "previews"))).toEqual([]);
	expect((await jobs.send(press)).jobs).toEqual([id]);
	expect(provider.submissions).toHaveLength(1);
});

test("a prompt takes every dependent quotation with it after reopening, leaving later requests intact", async () => {
	const provider = scriptedProvider();
	await using opened = await testStudio(provider, { savePrompts: true });
	const parent = await first(opened.send({ prompt: "Portrait of Siobhan" }));
	await opened.studio.settled();
	provider.tasks.set("task-1", finished([]));
	await opened.after(2000);
	await opened.after(1000);
	provider.answers.push(() => ({ outcome: "refused", message: "Blocked: Siobhan" }));
	const child = await first(opened.send({ task_id: "task-1" }));
	await opened.studio.settled();
	await opened.after(day - 1001);
	expect(await opened.studio.retention.preview("prompts", 1)).toEqual(empty);
	await opened.after(1);
	await using next = await opened.crash();
	const { retention, jobs } = next.studio;
	await next.studio.settled();
	expect((await next.job(child)).message).toContain("Siobhan");
	const before = (await jobs.activity()).deletion;
	const preview = await retention.preview("prompts", 1);
	expect(preview).toMatchObject({ count: 1, repeats: 1 });
	const folder = join(next.directory, "requests");
	expect(preview.bytes).toBeGreaterThanOrEqual((await stat(join(folder, `${parent}.sealed`))).size);
	await retention.configure("prompts", 1, preview);
	expect((await jobs.activity()).deletion).not.toBe(before);
	expect((await next.job(parent)).input).toBeUndefined();
	expect((await next.job(child)).message).not.toContain("Siobhan");
	expect((await next.job(child)).input).toEqual({ task_id: "task-1" });
	expect(await readdir(folder)).toEqual([`${child}.sealed`]);
	await retention.configure("prompts", null);
	await next.after(day);
	expect((await retention.read()).prompts).toMatchObject({ count: 1, days: null });
	await retention.configure("prompts", 2);
	await next.after(day);
	expect((await retention.read()).prompts).toMatchObject({ count: 0, lastRun: next.clock.now });
	expect(provider.submissions).toHaveLength(2);
});

test("a failed deletion is visible and retried, without expanding to newly completed jobs", async () => {
	const provider = scriptedProvider();
	await using opened = await testStudio(provider, { savePrompts: true });
	const { retention } = opened.studio;
	const old = await task(opened, provider, finished([]));
	const file = join(opened.directory, "requests", `${old}.sealed`);
	const other = await task(opened, provider, finished([]));
	const saved = join(opened.directory, "aside");
	await rename(file, saved);
	await mkdir(file);
	await retention.clean("prompts", 0);
	expect((await opened.job(other)).input).toBeUndefined();
	expect((await retention.read()).prompts).toMatchObject({ count: 1, failed: true, lastRun: null });
	await rmdir(file);
	await rename(saved, file);
	const fresh = await task(opened, provider, finished([]));
	await opened.after(5 * 60_000);
	expect((await retention.read()).prompts).toMatchObject({
		count: 1,
		failed: false,
		lastRun: opened.clock.now,
	});
	expect((await opened.job(old)).input).toBeUndefined();
	expect((await opened.job(fresh)).input).toBeDefined();
	expect(provider.submissions).toHaveLength(3);
});

test("daily cleanup keeps retrying a blocked copy without skipping the next day's work", async () => {
	const provider = scriptedProvider();
	await using opened = await testStudio(provider, { savePrompts: true });
	const { retention } = opened.studio;
	const blocked = await task(opened, provider, finished([]));
	const file = join(opened.directory, "requests", `${blocked}.sealed`);
	const saved = join(opened.directory, "aside");
	await opened.after(day);
	await rename(file, saved);
	await mkdir(file);
	await retention.configure("prompts", 1);
	const next = await task(opened, provider, finished([]));
	await opened.after(day);
	expect((await opened.job(next)).input).toBeUndefined();
	expect((await retention.read()).prompts).toMatchObject({ failed: true, remaining: 1 });
	await rmdir(file);
	await rename(saved, file);
	await opened.after(5 * 60_000);
	expect((await retention.read()).prompts).toMatchObject({ failed: false, count: 0, remaining: 0 });
});

test("locking part way through a batch leaves exactly the unfinished work for the next opening", async () => {
	const provider = scriptedProvider();
	await using opened = await testStudio(provider);
	const { retention } = opened.studio;
	const urls = Array.from({ length: 35 }, () => opened.host("a", serve(image)));
	const job = await task(opened, provider, finished(urls));
	const { remove } = opened.studio.gallery;
	let removed = 0;
	opened.studio.gallery.remove = async (id) => {
		await remove(id);
		if (++removed === 33) opened.stop();
	};
	await retention.clean("images", 0);
	expect((await retention.read()).images.remaining).toBe(3);
	await opened.studio.settled();
	expect(await gallery(opened)).toHaveLength(2);
	const queued = () => opened.storage.use((db) => db.all(sql`SELECT id FROM cleanup`));
	expect(await queued()).toHaveLength(3);
	await using next = await opened.crash();
	await next.studio.settled();
	expect(await gallery(next)).toEqual([]);
	expect(await readdir(join(next.directory, "previews"))).toEqual([]);
	expect((await next.job(job)).state).toBe("done");
	expect((await next.studio.retention.read()).images).toMatchObject({
		count: 0,
		failed: false,
		days: null,
		lastRun: next.clock.now,
	});
	expect(provider.submissions).toHaveLength(1);
});

test("a send between review and confirmation protects shared bytes and refuses the stale rule", async () => {
	const provider = scriptedProvider();
	await using opened = await testStudio(provider, { savePrompts: true });
	const { attachments, retention, preferences } = opened.studio;
	await preferences.set("saveInputs", true);
	const id = attachmentId();
	await opened.attach(id, image);
	const input = { prompt: "Edit", image_urls: [id] };
	await opened.send(input);
	await opened.studio.settled();
	provider.tasks.set("task-1", finished([]));
	await opened.after(2000);
	await attachments.release(id);
	await opened.after(day);
	const preview = await retention.preview("inputs", 1);
	expect(preview.count).toBe(1);
	const second = await first(opened.send(input));
	await expect(retention.configure("inputs", 1, preview)).rejects.toMatchObject({ status: 409 });
	expect((await retention.read()).inputs.days).toBeNull();
	await retention.clean("inputs", 0);
	await opened.studio.settled();
	expect(await attachments.retained(second)).toHaveLength(1);
	expect(provider.submissions).toHaveLength(2);
});

test("confirmation rejects a same-size replacement across a preview page boundary", async () => {
	await using opened = await testStudio(scriptedProvider(), { connect: false });
	const { retention } = opened.studio;
	await opened.studio.settled();
	await opened.storage.use((db) =>
		db.run(sql`WITH RECURSIVE n(i) AS (
		VALUES (1) UNION ALL SELECT i+1 FROM n WHERE i<1050
	) INSERT INTO event (at,level,type,message,detail)
		SELECT ${opened.clock.now},'info','test','Same','{}' FROM n`),
	);
	const old = await retention.preview("events", 0);
	expect(old).toMatchObject({ count: 1050, bytes: 1050 * 6 });
	await opened.storage.transaction(async (tx) => {
		await tx.run(sql`DELETE FROM event WHERE id=1050`);
		await tx.run(sql`INSERT INTO event (at,level,type,message,detail)
			VALUES (${opened.clock.now},'info','test','Next','{}')`);
	});
	await expect(retention.clean("events", 0, old)).rejects.toMatchObject({ status: 409 });
	const current = await retention.preview("events", 0);
	expect(current.revision).not.toBe(old.revision);
	expect(current.count).toBe(old.count);
	expect(current.bytes).toBe(old.bytes);
	await retention.clean("events", 0, current);
	expect(await retention.preview("events", 0)).toEqual(empty);
});
