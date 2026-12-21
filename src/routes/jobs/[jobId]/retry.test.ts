import { expect, test } from "bun:test";
import { actions } from "./+page.server";

test("Retry and Download again require the displayed job and their exact owner-bound fields", async () => {
	const calls: unknown[][] = [];
	const signature = "a".repeat(64);
	const fields = `id=pair&position=2&signature=${signature}`;
	let result: boolean | Error = true;
	const both = `id=pair&signature=${signature}`;
	function post(body = fields, bearer = true) {
		const request = new Request("https://studio.test/jobs/pair?/retryPair", {
			method: "POST",
			body: new URLSearchParams(body),
			headers: bearer ? { authorization: "Bearer session" } : {},
		});
		const studio = {
			retryPair: async (...args: unknown[]) => {
				calls.push(args);
				if (result instanceof Error) throw result;
				return result;
			},
		};
		return actions.retryPair({
			request,
			params: { jobId: "pair" },
			locals: { studio, session: { digest: "owner" } },
		} as never);
	}
	await expect(post(fields, false)).rejects.toMatchObject({ status: 401 });
	for (const bad of [
		`${both}&position=`,
		`${both}&extra=1`,
		`${both}&id=pair`,
		`${both}&signature=${signature}`,
		fields.replace("pair", "other"),
		fields.replace("2", "02"),
		fields.slice(0, -1),
		`${fields}&extra=1`,
		fields.replace("id=pair", "position=2"),
		fields.replace("position=2", "id=pair"),
		`${fields}&signature=${signature}`,
	]) {
		await expect(post(bad)).rejects.toMatchObject({ status: 400 });
	}
	expect(calls).toBeEmpty();
	expect(await post()).toMatchObject({ id: "pair" });
	expect(calls).toEqual([
		[{ id: "pair", position: 2, digest: "owner", signature }, expect.any(AbortSignal), "session"],
	]);
	expect(await post(both)).toMatchObject({ id: "pair" });
	expect(calls[1]).toEqual([
		{ id: "pair", digest: "owner", signature },
		expect.any(AbortSignal),
		"session",
	]);
	result = false;
	expect(await post()).toMatchObject({ status: 409 });
	result = new Error("private provider details");
	expect(await post()).toMatchObject({
		status: 503,
		data: {
			id: "pair",
			message: "Could not confirm the download. Reload Jobs to check its status.",
		},
	});
});
