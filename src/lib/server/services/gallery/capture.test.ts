import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as files from "node:fs/promises";
import { basename, join } from "node:path";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { referencePng } from "../../../../../tests/fixtures/reference-image";
import { h264Aac } from "../../../../../tests/fixtures/video/mp4-boxes";
import {
	openRuntimeInstallation,
	type RuntimeInstallation,
	runtimeEntry,
} from "../../db/runtime-installation";
import { reserveDisk, ScratchFull } from "../media-staging/disk-space";
import { CaptureCleanupFailed, captureDiskFull, captureOriginal } from "./capture";
import { DeliveryPolicyError, type Transport } from "./download";

let db: RuntimeInstallation;
const url = "https://delivery.example.org/primary?token=private";
const image = { kind: "image", url } as const;
const video = { kind: "video", url, fallback: "https://delivery.example.org/fallback" } as const;
const limits = { bytes: 1024 * 1024, headersMs: 5000, stallMs: 5000, totalMs: 10000 };
const offline = (request: Transport["request"]) => ({
	resolve: async () => "93.184.216.34",
	request,
});
const receive = (response: Response, options = limits, signal = new AbortController().signal) =>
	captureOriginal(
		db,
		image,
		offline(async () => response),
		signal,
		options,
	);
const attempts = async () =>
	(await files.readdir(db.directory)).filter((name) => name.endsWith(".part"));
const chunks = (...parts: Uint8Array[]) =>
	new ReadableStream<Uint8Array>({
		pull(controller) {
			const bytes = parts.shift();
			if (bytes) controller.enqueue(bytes);
			else controller.close();
		},
	});
beforeEach(async () => {
	db = await openRuntimeInstallation(await createOwnerDirectory());
});
afterEach(async () => {
	await db.close();
	await files.rm(db.directory, { recursive: true, force: true });
});

test("capture hands off private bytes and a SHA-256 digest after a clean known or unknown end", async () => {
	for (const declared of [true, false]) {
		const headers = new Headers({ "content-type": "image/png", "content-encoding": "identity" });
		if (declared) headers.set("content-length", String(referencePng.length));
		const result = await receive(
			new Response(chunks(referencePng.subarray(0, 1), referencePng.subarray(1)), { headers }),
		);
		expect(result).toEqual({
			path: expect.any(String),
			size: referencePng.length,
			digest: createHash("sha256").update(referencePng).digest("hex"),
		});
		expect((await files.stat(result.path)).mode & 0o777).toBe(0o600);
		expect(await files.readFile(result.path)).toEqual(referencePng);
		expect(JSON.stringify(result)).not.toContain("private");
		expect(runtimeEntry(db).pendingDisk).toBe(0n);
	}
});

test("SVG capture checks the document root before handing off unverified bytes", async () => {
	const svg = (bytes: Buffer) =>
		receive(
			new Response(chunks(bytes.subarray(0, 2), bytes.subarray(2)), {
				headers: { "content-type": "image/svg+xml; charset=utf-8" },
			}),
		);
	for (const error of [
		"<html><svg/></html>",
		'<svg xmlns="urn:example"/>',
		'<!DOCTYPE svg [<!ENTITY ns "http://www.w3.org/2000/svg">]><svg xmlns="&ns;"/>',
		'<?xml version="1.0"?><Error><!-- <svg/> --></Error>',
		'{"error":"<svg/>"}',
	]) {
		await expect(svg(Buffer.from(error))).rejects.toThrow("transfer failed");
		expect(await attempts()).toEqual([]);
	}
	for (const source of [
		'<?xml version="1.0"?>\n<!-- logo --><svg xmlns="http://www.w3.org/2000/svg"/>',
		'<s:svg xmlns:s="http://www.w3.org/2000/svg"/>',
		'<!DOCTYPE svg [<!ENTITY name "logo">]><svg xmlns="http://www.w3.org/2000/svg" aria-label="&name;"/>',
	]) {
		const bytes = Buffer.from(source);
		expect(await files.readFile((await svg(bytes)).path)).toEqual(bytes);
	}
});

test("a declared or streamed overflow, malformed framing, error page or interrupted body yields no capture", async () => {
	const size = referencePng.length;
	const framed = (headers: Record<string, string>) =>
		new Response(chunks(referencePng), { headers });
	for (const response of [
		new Response(null),
		new Response(chunks()),
		new Response(referencePng, { status: 206 }),
		framed({ "content-length": "0" }),
		framed({ "content-length": "2, 2" }),
		framed({ "content-length": String(size + 1) }),
		framed({ "content-length": String(size - 1) }),
		framed({ "content-encoding": "br" }),
		framed({ "content-range": "bytes 0-1/4" }),
		framed({ "content-type": "text/html" }),
		framed({ "content-type": "video/mp4" }),
		framed({ "content-type": "application/mp4" }),
		new Response(chunks(Buffer.from(" \n<"), Buffer.from("html>expired</html>")), {
			headers: { "content-type": "image/png" },
		}),
		new Response(chunks(Buffer.from('{"error":"expired"}'))),
		new Response(chunks(referencePng, referencePng)),
		new Response(chunks(referencePng), { headers: { "content-length": String(size * 2) } }),
	]) {
		await expect(receive(response, { ...limits, bytes: size + 1 })).rejects.toThrow();
		expect(await attempts()).toEqual([]);
		expect(runtimeEntry(db).pendingDisk).toBe(0n);
	}
	let start = true;
	const response = new Response(
		new ReadableStream({
			pull(controller) {
				if (start) {
					start = false;
					controller.enqueue(referencePng);
				} else controller.error(new Error(url));
			},
		}),
	);
	const error = await receive(response).catch((e: unknown) => e);
	expect(error).toBeInstanceOf(Error);
	expect(String(error)).not.toContain("private");
	expect(await attempts()).toEqual([]);
});

test.each(["LE", "BE"])(
	"UTF-16%s error documents split across chunks are not binary media",
	async (order) => {
		for (const document of [
			' \n{"error":"expired"}',
			'\uFEFF{"error":"expired"}',
			JSON.stringify(['Missing "prompt"']),
			JSON.stringify({ error: "x".repeat(300) }),
		]) {
			const bytes = Buffer.from(document, "utf16le");
			if (order === "BE") bytes.swap16();
			const response = new Response(chunks(bytes.subarray(0, 1), bytes.subarray(1)), {
				headers: { "content-type": "application/octet-stream" },
			});
			await expect(receive(response)).rejects.toThrow("transfer failed");
			expect(await attempts()).toEqual([]);
			expect(runtimeEntry(db).pendingDisk).toBe(0n);
		}
	},
);

test("a video falls back after 503 but never after a mislabeled 200 error page", async () => {
	const bytes = h264Aac();
	const calls: string[] = [];
	const capture = (primary: Response) =>
		captureOriginal(
			db,
			video,
			offline(async (target, init) => {
				calls.push(target.pathname);
				expect(target.hostname).toBe("93.184.216.34");
				expect(init.credentials).toBe("omit");
				return target.pathname === "/primary" ? primary : new Response(bytes);
			}),
			new AbortController().signal,
			limits,
		);
	const errorPage = new Response(Buffer.from("\uFEFF<html>expired</html>", "utf16le"), {
		headers: { "content-type": "video/mp4" },
	});
	await expect(capture(errorPage)).rejects.toThrow("transfer failed");
	expect(calls).toEqual(["/primary"]);
	expect(await attempts()).toEqual([]);
	calls.length = 0;
	expect((await capture(new Response(null, { status: 503 }))).size).toBe(bytes.length);
	expect(calls).toEqual(["/primary", "/fallback"]);
});

test("a stalled video primary leaves time for the approved fallback", async () => {
	const bytes = h264Aac();
	let primary: AbortSignal | undefined;
	const result = await captureOriginal(
		db,
		video,
		offline(async (target, init) => {
			if (target.pathname === "/primary") {
				primary = init.signal ?? undefined;
				return new Promise<Response>(() => {});
			}
			expect(target.pathname).toBe("/fallback");
			expect(primary?.aborted).toBe(true);
			return new Response(bytes);
		}),
		new AbortController().signal,
		{ ...limits, headersMs: 200 },
	);
	expect(result.size).toBe(bytes.length);
});

test("an unsafe image origin sends no request", async () => {
	let calls = 0;
	await expect(
		captureOriginal(
			db,
			{ ...image, url: "http://delivery.example.org" },
			offline(async () => {
				calls++;
				return new Response(referencePng);
			}),
			new AbortController().signal,
			limits,
		),
	).rejects.toBeInstanceOf(DeliveryPolicyError);
	expect(calls).toBe(0);
});

test("unknown bodies recheck actual free bytes before every write and preserve other reservations", async () => {
	const floor = 512n * 1024n * 1024n;
	const stats = fs.statfsSync(db.directory, { bigint: true });
	const supply = (bytes: bigint) => ({ ...stats, bsize: 1n, bavail: floor + bytes });
	using space = spyOn(fs, "statfsSync").mockReturnValue(supply(4n));
	const other = reserveDisk(db, db.directory, 1);
	space.mockReturnValueOnce(supply(4n)).mockReturnValueOnce(supply(4n)).mockReturnValue(supply(1n));
	await expect(
		receive(new Response(chunks(Buffer.from([0, 1, 2]), Buffer.from([3])))),
	).rejects.toBeInstanceOf(ScratchFull);
	expect(space).toHaveBeenCalledTimes(4);
	expect(runtimeEntry(db).pendingDisk).toBe(1n);
	expect(await attempts()).toEqual([]);
	other.release();
	await expect(
		receive(
			new Response(referencePng, { headers: { "content-length": String(referencePng.length) } }),
		),
	).rejects.toBeInstanceOf(ScratchFull);
	expect(await attempts()).toEqual([]);
});

test("a failed partial cleanup retains the unwritten charge until a successful retry", async () => {
	const count = referencePng.length;
	let failure: unknown;
	{
		using _remove = spyOn(files, "rm").mockRejectedValue(new Error("busy"));
		failure = await receive(
			new Response(chunks(referencePng.subarray(0, 3)), {
				headers: { "content-length": String(count) },
			}),
		).catch((error: unknown) => error);
	}
	expect(failure).toBeInstanceOf(CaptureCleanupFailed);
	if (!(failure instanceof CaptureCleanupFailed)) throw new Error("Missing cleanup.");
	expect(captureDiskFull(failure)).toBe(false);
	const partial = join(db.directory, (await attempts())[0]);
	expect((await files.stat(partial)).size).toBe(3);
	expect(runtimeEntry(db).pendingDisk).toBe(BigInt(count - 3));
	await failure.retry();
	expect(await attempts()).toEqual([]);
	await files.writeFile(partial, "another writer");
	await failure.retry();
	expect(await files.readFile(partial, "utf8")).toBe("another writer");
	expect(runtimeEntry(db).pendingDisk).toBe(0n);
});

test.each(["ENOSPC", "EDQUOT"])(
	"%s survives failed cleanup without exposing raw errors",
	async (code) => {
		const probe = await files.open(db.directory, "r");
		const proto = Object.getPrototypeOf(probe) as typeof probe;
		await probe.close();
		using _write = spyOn(proto, "writeFile").mockRejectedValue(
			Object.assign(new Error(url), { code }),
		);
		const body = () => new Response(chunks(referencePng));
		await expect(receive(body())).rejects.toBeInstanceOf(ScratchFull);
		expect(runtimeEntry(db).pendingDisk).toBe(0n);
		let failure: unknown;
		{
			const close = proto.close;
			using _close = spyOn(proto, "close").mockImplementationOnce(async function (
				this: typeof probe,
			) {
				await close.call(this);
				throw Object.assign(new Error("close failed"), { code: "EIO" });
			});
			using _remove = spyOn(files, "rm").mockRejectedValue(new Error(db.directory));
			failure = await receive(body()).catch((error: unknown) => error);
			if (!(failure instanceof CaptureCleanupFailed)) throw new Error("Missing cleanup.");
			expect(captureDiskFull(failure)).toBe(true);
			expect(failure.cause).toBeUndefined();
			expect(String(failure) + JSON.stringify(failure)).not.toContain("private");
			await expect(failure.retry()).rejects.toBeInstanceOf(CaptureCleanupFailed);
			expect(await attempts()).toHaveLength(1);
			expect(runtimeEntry(db).pendingDisk).toBe(BigInt(referencePng.length));
		}
		await failure.retry();
		expect(await attempts()).toEqual([]);
		expect(runtimeEntry(db).pendingDisk).toBe(0n);
	},
);

test("a failed unlink preserves a disk shortage while growing an unknown body", async () => {
	const stats = fs.statfsSync(db.directory, { bigint: true });
	using _space = spyOn(fs, "statfsSync")
		.mockReturnValueOnce(stats)
		.mockReturnValueOnce(stats)
		.mockReturnValue({ ...stats, bavail: 0n });
	let failure: unknown;
	{
		using _remove = spyOn(files, "rm").mockRejectedValue(new Error(db.directory));
		failure = await receive(new Response(chunks(referencePng, referencePng))).catch(
			(error: unknown) => error,
		);
	}
	if (!(failure instanceof CaptureCleanupFailed)) throw new Error("Missing cleanup.");
	expect(captureDiskFull(failure)).toBe(true);
	expect((await files.stat(join(db.directory, (await attempts())[0]))).size).toBe(
		referencePng.length,
	);
	await failure.retry();
	expect(await attempts()).toEqual([]);
	expect(runtimeEntry(db).pendingDisk).toBe(0n);
});

test("an existing attempt is never overwritten or unlinked, and a failed sync yields no handoff", async () => {
	const name = "12345678-1234-4111-8111-123456789012" as const;
	const path = join(db.directory, `capture-${name}.part`);
	await files.writeFile(path, "another writer");
	{
		using _uuid = spyOn(crypto, "randomUUID").mockReturnValue(name);
		await expect(receive(new Response(referencePng))).rejects.toThrow();
	}
	expect(await files.readFile(path, "utf8")).toBe("another writer");
	const probe = await files.open(db.directory, "r");
	const proto = Object.getPrototypeOf(probe) as typeof probe;
	await probe.close();
	{
		using _short = spyOn(proto, "writeFile").mockResolvedValue(undefined);
		await expect(receive(new Response(referencePng))).rejects.toThrow();
	}
	using _sync = spyOn(proto, "sync")
		.mockRejectedValueOnce(Object.assign(new Error("disk full"), { code: "ENOSPC" }))
		.mockRejectedValue(new Error("failed"));
	await expect(receive(new Response(referencePng))).rejects.toBeInstanceOf(ScratchFull);
	await expect(receive(new Response(referencePng))).rejects.toThrow();
	expect(await attempts()).toEqual([basename(path)]);
	expect(runtimeEntry(db).pendingDisk).toBe(0n);
});

test("after EOF only the total deadline applies to local sync", async () => {
	const probe = await files.open(db.directory, "r");
	const proto = Object.getPrototypeOf(probe) as typeof probe;
	await probe.close();
	let elapsed = 0;
	using _clock = spyOn(performance, "now").mockImplementation(() => elapsed);
	using _sync = spyOn(proto, "sync").mockImplementation(async () => {
		elapsed += 3000;
	});
	expect((await receive(new Response(referencePng), limits)).size).toBe(referencePng.length);
	await expect(receive(new Response(referencePng), { ...limits, totalMs: 5500 })).rejects.toThrow(
		"timed out",
	);
});

test("DNS, stalled reads, cancellation and total work stay bounded even when the stream ignores abort", async () => {
	const dns = Promise.withResolvers<string>();
	let checks = 0;
	let requests = 0;
	const stalled = captureOriginal(
		db,
		image,
		{
			resolve: () => dns.promise,
			request: async () => {
				requests++;
				return new Response(referencePng);
			},
		},
		new AbortController().signal,
		{ ...limits, headersMs: 30 },
		async () => {
			checks++;
			return false;
		},
	);
	await expect(stalled).rejects.toThrow("timed out");
	dns.resolve("93.184.216.34");
	await Bun.sleep(0);
	expect(checks).toBe(1);
	expect(requests).toBe(0);
	for (const reason of ["stall", "cancel", "total"]) {
		const controller = new AbortController();
		let cancelled = false;
		let pulls = 0;
		const stream = new ReadableStream<Uint8Array>(
			{
				pull(c) {
					if (++pulls === 1) c.enqueue(referencePng);
					else if (reason === "cancel") controller.abort();
					else if (reason === "total") c.enqueue(referencePng);
				},
				cancel() {
					cancelled = true;
					return new Promise<void>(() => {});
				},
			},
			{ highWaterMark: 0 },
		);
		await expect(
			receive(
				new Response(stream),
				{
					...limits,
					bytes: 1024 * 1024 * 1024,
					stallMs: reason === "stall" ? 45 : 5000,
					totalMs: reason === "total" ? 50 : 5000,
				},
				controller.signal,
			),
		).rejects.toThrow(reason === "cancel" ? "cancelled" : "timed out");
		expect(cancelled).toBe(true);
		expect(await attempts()).toEqual([]);
		expect(runtimeEntry(db).pendingDisk).toBe(0n);
	}
});

test.each([
	["video/webm", "1a45dfa380"],
	["application/mp4", "000000146674797069736f6d"],
	// The size of an MP4 free box can resemble a UTF-16BE tag name or empty object.
	["video/mp4", "007b007d66726565"],
	["video/mp4", "003c006166726565"],
])("capture hands off %s binary prefixes without requiring a preview", async (type, hex) => {
	const bytes = Buffer.from(hex, "hex");
	const result = await captureOriginal(
		db,
		video,
		offline(async () => new Response(bytes, { headers: { "content-type": type } })),
		new AbortController().signal,
		limits,
	);
	expect(await files.readFile(result.path)).toEqual(bytes);
});
