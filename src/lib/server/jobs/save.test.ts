import { expect, test } from "bun:test";
import { cpSync, readdirSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	finished,
	first,
	gallery,
	hour,
	image,
	serve,
	task,
} from "../../../../tests/fixtures/jobs";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import {
	attachmentId,
	scriptedProvider,
	testStart,
	testStudio,
} from "../../../../tests/fixtures/studio";
import { DiskFull } from "../files/disk";

test("a failed or cut-off download is tried again until every file is saved, also after a restart", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	let broken = true;
	const cut = test.host("cut", serve(image));
	test.outside.cutOff.add(new URL(cut).pathname);
	const failing = test.host(
		"failing",
		() => new Response(broken ? "" : image, { status: broken ? 500 : 200 }),
	);
	const good = test.host("good", serve(image));
	const id = await task(test, provider, finished([good, cut, failing]));
	const job = await test.job(id);
	expect(job).toMatchObject({
		state: "not-saved",
		saveBy: testStart + 24 * hour,
		actions: ["save", "remove"],
	});
	expect(job.files).toHaveLength(1);
	expect((await gallery(test)).filter((name) => name.endsWith(".partial"))).toEqual([]);

	broken = false;
	test.outside.cutOff.clear();
	{
		await using restarted = await test.crash();
		await restarted.after(5 * 60_000);
		expect((await restarted.job(id)).state).toBe("done");
		expect(await gallery(restarted)).toHaveLength(3);
	}
	await test.studio.jobs.act(id, "save");
	await test.studio.settled();
	expect(await test.job(id)).toMatchObject({ state: "done", files: [{}, {}, {}] });
	expect(provider.submissions).toHaveLength(1);
});

test("a full disk keeps the job, and saving goes on when there is room", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	test.outside.freeBytes = 100;
	const id = await task(test, provider, finished([test.host("a", serve(image))]));
	expect(await test.job(id)).toMatchObject({
		state: "not-saved",
		message: new DiskFull().message,
	});
	await expect(test.attach(attachmentId(), image)).rejects.toMatchObject({ status: 409 });
	test.outside.freeBytes = 1e12;
	await test.after(30_000);
	expect((await test.job(id)).state).toBe("done");
});

test("a deleted result is given up only after its deadline", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await task(
		test,
		provider,
		finished([test.host("gone", () => new Response("", { status: 404 }))]),
	);
	await test.after(23 * hour);
	expect(await test.job(id)).toMatchObject({ state: "not-saved", links: [{}] });
	expect((await test.job(id)).paused).toBeUndefined();
	await test.after(2 * hour);
	const job = await test.job(id);
	expect(job).toMatchObject({ state: "not-saved", paused: true, links: [] });
	expect(job.message).toContain("deleted a file");
	expect(job.saveBy).toBeUndefined();
});

test("asking for a deleted file while another is being saved tries it again", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	let isBack = false;
	const back = test.host(
		"back",
		() => new Response(isBack ? image : "", { status: isBack ? 200 : 404 }),
	);
	const asked = Promise.withResolvers<void>();
	const told = Promise.withResolvers<void>();
	let isSlow = false;
	const slow = test.host("slow", async () => {
		if (!isSlow) return new Response("", { status: 500 });
		asked.resolve();
		await told.promise;
		return new Response(image);
	});
	const id = await task(test, provider, finished([back, slow]));
	await test.after(25 * hour);
	expect(await test.job(id)).toMatchObject({ state: "not-saved", files: [] });
	[isSlow, isBack] = [true, true];
	const saving = test.after(25 * hour);
	await asked.promise;
	await test.studio.jobs.act(id, "save");
	told.resolve();
	await saving;
	await test.studio.settled();
	expect(await test.job(id)).toMatchObject({ state: "done", files: [{}, {}] });
});

test("the provider's second address is used when the first fails", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await task(test, provider, {
		state: "finished",
		files: [
			{
				url: test.host("down", () => new Response("", { status: 502 })),
				fallbackUrl: test.host("copy", serve(image)),
			},
		],
	});
	expect(await test.job(id)).toMatchObject({ state: "done", files: [{ type: "image/png" }] });
});

test("a file is given up only when both of its addresses say that it is gone", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	let answer = () => new Response("", { status: 503 });
	const id = await task(test, provider, {
		state: "finished",
		files: [
			{
				url: test.host("down", () => answer()),
				fallbackUrl: test.host("copy", () => new Response("", { status: 404 })),
				expiresAt: new Date(testStart + hour),
			},
		],
	});
	await test.after(2 * hour);
	expect((await test.job(id)).paused).toBeUndefined();
	answer = serve(image);
	await test.after(hour);
	expect(await test.job(id)).toMatchObject({ state: "done", files: [{ type: "image/png" }] });
});

test("a crash just after a file is in place loses nothing, although its link has ended", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await first(test.send({ prompt: "Result" }));
	await test.studio.settled();
	let served = false;
	const url = test.host("a", () => {
		if (served) return new Response("", { status: 404 });
		served = true;
		return new Response(image as BodyInit);
	});
	provider.tasks.set("task-1", finished([url]));
	const copy = await createOwnerDirectory("siluet-crash-");
	test.clock.now += 2000;
	const settled = test.studio.settled();
	const folder = join(test.directory, "gallery");
	while (!readdirSync(folder).some((name) => name.endsWith(".png")))
		await new Promise(setImmediate);
	cpSync(test.directory, copy, { recursive: true });
	await settled;
	await using restarted = await testStudio(provider, { directory: copy, at: test.clock.now });
	await restarted.after(48 * hour);
	expect(await restarted.job(id)).toMatchObject({ state: "done", files: [{ type: "image/png" }] });
	expect((await restarted.studio.gallery.list()).items).toHaveLength(1);
});

test("results with the same link are each saved, and only secure links reach a page", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const url = test.host("same", serve(image));
	const id = await task(test, provider, finished([url, url]));
	expect(await test.job(id)).toMatchObject({ state: "done", files: [{}, {}], links: [{}, {}] });
	const unsafe = await task(test, provider, finished([url, "javascript:alert(1)"]));
	expect((await test.job(unsafe)).links).toMatchObject([{ url }]);
});

test("an ordinary save fetches each file once, also when a saved file was identical or deleted", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	let fetched = 0;
	let isUp = false;
	const a = test.host("a", () => {
		fetched++;
		return new Response(image as BodyInit);
	});
	const b = test.host("b", () => new Response(isUp ? image : "", { status: isUp ? 200 : 500 }));
	const id = await task(test, provider, finished([a, a, b]));
	const [saved] = (await test.job(id)).files;
	await test.studio.gallery.remove(saved?.id ?? "");
	isUp = true;
	await test.after(hour);
	expect(await test.job(id)).toMatchObject({ state: "done", files: [{}, {}] });
	expect(fetched).toBe(2);
});

test("files that a page cannot show are kept and only ever downloaded", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const svg = '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>';
	const id = await task(
		test,
		provider,
		finished(
			[svg, "<!doctype html><script>alert(1)</script>", "\0\x01 something"].map((body, n) =>
				test.host(String(n), serve(body)),
			),
		),
	);
	expect((await test.job(id)).files.map(({ type }) => type)).toEqual([
		"image/svg+xml",
		"text/html",
		"application/octet-stream",
	]);
	const { items } = await test.studio.gallery.list();
	expect(items.map(({ kind, preview }) => [kind, preview])).toEqual(
		Array(3).fill(["other", undefined]),
	);
});

test("start keeps finished files, drops partial ones and notices missing ones", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	await task(
		test,
		provider,
		finished([test.host("a", serve(image)), test.host("b", serve(image))]),
	);
	const [kept = "", lost = ""] = await gallery(test);
	const folder = join(test.directory, "gallery");
	await writeFile(join(folder, "mine.png"), image);
	await writeFile(join(folder, ".half.partial"), "x");
	await rm(join(folder, lost));
	await using restarted = await test.crash();
	expect(await gallery(restarted)).toEqual([kept, "mine.png"].sort());
	const { items } = await restarted.studio.gallery.list();
	expect(items.map(({ name }) => name)).toEqual([kept]);

	const [item] = items;
	await restarted.studio.gallery.remove(item?.id ?? "");
	expect(await gallery(restarted)).toEqual(["mine.png"]);
	expect(await restarted.studio.gallery.open(item?.id ?? "")).toBeNull();
});

test("a clock that is set back before a task ends does not make its links look renewed", async () => {
	const provider = scriptedProvider();
	await using test = await testStudio(provider);
	const id = await first(test.send({ prompt: "Result" }));
	await test.studio.settled();
	test.clock.now -= hour;
	const gone = test.host("gone", () => new Response("", { status: 404 }));
	provider.tasks.set("task-1", finished([test.host("a", serve(image)), gone]));
	await test.studio.jobs.act(id, "check");
	await test.studio.settled();
	await test.studio.jobs.act(id, "save");
	await test.studio.settled();
	expect(await test.job(id)).toMatchObject({
		state: "not-saved",
		files: [{}],
		message: "A file could not be downloaded.",
	});
});
