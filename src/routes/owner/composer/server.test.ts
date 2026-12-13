import { expect, mock, test } from "bun:test";
import { POST } from "./+server";

test("composer preview takes only opaque IDs and the revision, without editing or closing", async () => {
	const composer = crypto.randomUUID();
	const preview = crypto.randomUUID();
	const edit = { composer, revision: 3 };
	const plan = { position: 2, slots: [], status: [] };
	const previewComposer = mock(async () => plan);
	const updateComposer = mock(async () => "ok");
	const post = async (body: object, query = "?preview") => {
		const url = new URL(`http://localhost/owner/composer${query}`);
		const request = new Request(url, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify(body),
		});
		const locals = {
			session: { username: "user", digest: "digest" },
			studio: { previewComposer, updateComposer },
		};
		return POST({ request, url, locals } as unknown as Parameters<typeof POST>[0]);
	};
	for (const body of [
		edit,
		{ ...edit, preview: "bad" },
		{ ...edit, preview, close: true },
		{ ...edit, preview, prompt: "extra" },
	])
		expect((await post(body)).status).toBe(400);
	expect((await post({ ...edit, preview }, "")).status).toBe(400);
	expect(previewComposer).not.toHaveBeenCalled();
	expect(await (await post({ ...edit, preview })).json()).toEqual(plan);
	expect(previewComposer).toHaveBeenCalledWith(
		{ owner: "user", session: "digest", ...edit },
		preview,
	);
	expect(updateComposer).not.toHaveBeenCalled();
	expect((await post({ ...edit, close: true }, "")).status).toBe(204);
});
