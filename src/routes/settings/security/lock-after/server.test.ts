import { expect, test } from "bun:test";
import { PUT } from "./+server";

test("Siluet locks only after one of the times that Settings offers", async () => {
	const stored: number[] = [];
	const put = async (body: string) =>
		PUT({
			locals: { studio: { lockAfter: { set: async (minutes: number) => stored.push(minutes) } } },
			request: new Request("http://127.0.0.1/", { method: "PUT", body }),
		} as never);
	for (const body of ["0", "30", "481", '"60"', "null", "[60]", "", "sixty"])
		await expect(put(body)).rejects.toMatchObject({ status: 400 });
	expect(stored).toEqual([]);
	expect((await put("480")).status).toBe(204);
	expect(stored).toEqual([480]);
});
