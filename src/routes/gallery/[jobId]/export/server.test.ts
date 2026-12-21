import { expect, test } from "bun:test";
import { ScratchFull } from "#lib/server/services/media-staging/scratch.ts";
import { POST } from "./+server";
import { POST as member } from "./[position]/+server";
import { POST as pair } from "./[position]/[revision]/+server";

const origin = new URL("http://127.0.0.1:8800");
const target = "/private/exports/siluet-image-job-id.png";
async function send(
	copy: (...args: unknown[]) => Promise<{ path: string } | null>,
	position?: string,
	query = "",
	body?: string,
	from = origin.origin,
) {
	const url = new URL(`/gallery/job/export${query}`, origin);
	const request = new Request(url, { method: "POST", headers: { origin: from }, body });
	let timeout = 0;
	const response = await (position === undefined ? POST : member)({
		platform: {
			server: {
				timeout(incoming: Request, seconds: number) {
					expect(incoming).toBe(request);
					timeout = seconds;
				},
			},
		},
		locals: { studio: { origin, gallery: { exportOriginal: copy } } },
		params: { jobId: "job", position },
		url,
		request,
	} as never);
	if (response.ok) expect(timeout).toBe(120);
	return response;
}

test("host export accepts only the current job and a canonical optional member position", async () => {
	const positions: unknown[] = [];
	const copy = async (id: unknown, signal: unknown, position: unknown) => {
		expect(id).toBe("job");
		expect(signal).toBeInstanceOf(AbortSignal);
		positions.push(position);
		return { path: target };
	};
	expect(await (await send(copy)).json()).toEqual({ path: target });
	expect(await (await send(copy, "2")).json()).toEqual({ path: target });
	expect((await send(copy, "01")).status).toBe(404);
	expect((await send(copy, undefined, "?path=/etc")).status).toBe(400);
	expect((await send(copy, undefined, "", "retained")).status).toBe(400);
	await expect(send(copy, undefined, "", undefined, "http://127.0.0.1:8801")).rejects.toMatchObject(
		{ status: 403 },
	);
	expect(positions).toEqual([undefined, 2]);
});

test("export failures expose only the action status", async () => {
	expect((await send(async () => null)).status).toBe(404);
	for (const [code, status] of [
		["ENOSPC", 507],
		["EDQUOT", 507],
		["EIO", 503],
	] as const) {
		const response = await send(async () => {
			throw Object.assign(new Error(target), { code });
		});
		expect(response.status).toBe(status);
		expect(await response.text()).toBe("");
	}
	expect(
		(
			await send(async () => {
				throw new ScratchFull();
			})
		).status,
	).toBe(507);
});

test("Gallery exports only the verified member at the requested revision", async () => {
	const revision = "ab".repeat(16);
	const url = new URL(`/gallery/job/export/2/${revision}`, origin);
	const request = new Request(url, { method: "POST", headers: { origin: origin.origin } });
	const calls: unknown[][] = [];
	const gallery = {
		exportOriginal: async () => ({ path: "unverified.bin" }),
		exportPairMedia: async (...args: unknown[]) => {
			calls.push(args);
			return { path: target };
		},
	};
	const sendPair = (position = "2", value = revision, enabled = true) =>
		pair({
			locals: {
				studio: { origin, gallery: enabled ? gallery : { exportOriginal: gallery.exportOriginal } },
			},
			params: { jobId: "job", position, revision: value },
			request,
			url,
		} as never);
	expect(await (await sendPair()).json()).toEqual({ path: target });
	expect((await sendPair("3")).status).toBe(404);
	expect((await sendPair("2", revision.toUpperCase())).status).toBe(404);
	expect((await sendPair("2", revision, false)).status).toBe(404);
	expect(calls).toEqual([["job", request.signal, { position: 2, revision }]]);
});
