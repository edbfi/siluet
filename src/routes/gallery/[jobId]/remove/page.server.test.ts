import { expect, test } from "bun:test";
import { actions, load } from "./+page.server";

const revision = "a".repeat(32);
const query = `position=2&revision=${revision}`;
const body = `${query}&confirm=remove-both`;

test("Gallery removal requires one matching verified selection and fresh confirmation", async () => {
	const calls: unknown[][] = [];
	const selected = { position: 2, revision, status: "verified" };
	let result = "refused";
	const gallery = {
		pairDetail: async () => ({
			gallery: { members: [{ position: 1, status: "missing" }, selected] },
		}),
		removeGalleryPair: async (...args: unknown[]) => {
			calls.push(args);
			if (result === "error") throw Error("Unavailable");
			return result;
		},
		remove: async () => {
			throw Error("ordinary removal");
		},
	};
	function event(fields = body, search = query) {
		const url = new URL(`https://studio.test/gallery/pair/remove?${search}`);
		const request = new Request(url, { method: "POST", body: new URLSearchParams(fields) });
		return {
			parent: async () => ({ pair: { members: [selected] } }),
			locals: { studio: { gallery } },
			params: { jobId: "pair" },
			url,
			request,
		} as never;
	}
	expect(await load(event())).toMatchObject({ selected });
	for (const search of [
		"",
		query.replace("2", "02"),
		`${query}&position=2`,
		`${query}&revision=${revision}`,
		`${query}&extra=1`,
	]) {
		await expect(Promise.resolve().then(() => load(event(body, search)))).rejects.toMatchObject({
			status: 404,
		});
	}
	selected.revision = "b".repeat(32);
	await expect(Promise.resolve().then(() => load(event()))).rejects.toMatchObject({ status: 404 });
	for (const [fields, search] of [
		[body, `${query}&position=2`],
		[`${body}&confirm=remove`],
		[`${body}&extra=2`],
		[body.replace("2", "1")],
		[body.replace("2", "02")],
		[body, ""],
		["confirm=remove"],
	]) {
		expect(await actions.default(event(fields, search))).toMatchObject({ status: 400 });
	}
	expect(calls).toEqual([]);
	expect(await actions.default(event())).toMatchObject({ status: 409 });
	expect(calls).toEqual([["pair", 2, revision, "remove-both", expect.any(AbortSignal)]]);
	result = "error";
	expect(await actions.default(event())).toMatchObject({ status: 503 });
	result = "pending";
	await expect(actions.default(event())).rejects.toMatchObject({
		status: 303,
		location: "/gallery",
	});
	result = "complete";
	await expect(actions.default(event())).rejects.toMatchObject({
		status: 303,
		location: "/gallery",
	});
});

test("unrelated query fields leave ordinary Gallery removal on the layout image", async () => {
	const calls: string[] = [];
	const url = new URL("https://studio.test/gallery/photo/remove?from=history");
	const gallery = {
		pairDetail: async () => null,
		remove: async (id: string) => {
			calls.push(id);
			return true;
		},
	};
	const event = {
		url,
		request: new Request(url, { method: "POST", body: new URLSearchParams({ confirm: "remove" }) }),
		params: { jobId: "photo" },
		locals: { studio: { gallery } },
		parent: async () => ({ image: { mime: "image/jpeg" } }),
	} as never;
	expect(await load(event)).toMatchObject({ jobId: "photo", kind: "Image" });
	await expect(actions.default(event)).rejects.toMatchObject({ status: 303, location: "/gallery" });
	expect(calls).toEqual(["photo"]);
});
