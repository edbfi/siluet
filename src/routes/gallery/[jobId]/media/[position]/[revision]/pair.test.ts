import { expect, mock, test } from "bun:test";
import { GET, HEAD } from "./+server";

test("paired media forwards only canonical member references to the guarded reader", async () => {
	const origin = new URL("https://studio.test");
	const jobId = "job";
	const revision = "a".repeat(32);
	const openPairMedia = mock(async (..._args: unknown[]) => null);
	const locals = { studio: { origin, gallery: { openPairMedia } } };
	const read = async (position: string, version: string, method = "GET") => {
		const request = new Request(origin, { method });
		const params = { jobId, position, revision: version };
		return (method === "HEAD" ? HEAD : GET)({ locals, params, request } as never);
	};
	for (const position of ["01", "2.0", "3"])
		await expect(read(position, revision)).rejects.toMatchObject({ status: 404 });
	for (const invalid of [revision.toUpperCase(), revision.slice(1)])
		await expect(read("1", invalid)).rejects.toMatchObject({ status: 404 });
	expect(openPairMedia).not.toHaveBeenCalled();
	await expect(read("1", revision)).rejects.toMatchObject({ status: 404 });
	await expect(read("2", revision, "HEAD")).rejects.toMatchObject({ status: 404 });
	expect(openPairMedia.mock.calls).toEqual([
		[jobId, 1, revision, false, expect.any(AbortSignal)],
		[jobId, 2, revision, true, expect.any(AbortSignal)],
	]);
});
