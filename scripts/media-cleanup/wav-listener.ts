import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdir, stat } from "node:fs/promises";
import { request } from "node:http";
import { join } from "node:path";
import {
	type Mp4Facts,
	parseMp4StageDescriptor,
	parseWavStageDescriptor,
	stageGenerationHeader,
	type WavFacts,
} from "../../src/lib/shared/media-staging/descriptor";
import { maxWavSentBytes } from "../../src/lib/shared/media-staging/limits";
import { startProviderFixtures } from "../../tests/fixtures/provider-connections";
import { createOwnerClient } from "../../tests/owner-client";
import type { BudgetCommand, BudgetEvent } from "./wav-budget-server";
import { wavPreparationMs } from "./wav-budgets";

export async function connectWavOwner(origin: string, token: string, clean: boolean) {
	const client = await createOwnerClient(origin);
	await client.claim(token, "owner", crypto.randomUUID());
	if (!clean) {
		const settings = await fetch(`${origin}/settings/privacy?/cleaning`, {
			method: "POST",
			headers: client.headers(),
			body: new URLSearchParams({ expectedRevision: "0" }),
		});
		if (!settings.ok) throw new Error(`The cleaning setting was refused (${settings.status}).`);
		await settings.body?.cancel();
	}

	return {
		draft(kind: "audio" | "video" = "audio") {
			const id = crypto.randomUUID();
			const url = `${origin}/video/files/${id}/${kind}`;
			const headers = (size: number) =>
				client.headers({
					"content-type": "application/octet-stream",
					"content-length": String(size),
					"sec-fetch-site": "same-origin",
					...(kind === "video" && { [stageGenerationHeader]: "1" }),
				});
			return {
				id,
				post: (file: Bun.BunFile | Uint8Array<ArrayBuffer>) =>
					fetch(url, {
						method: "POST",
						headers: headers(file instanceof Uint8Array ? file.byteLength : file.size),
						body: file,
						signal: AbortSignal.timeout(wavPreparationMs + 5000),
					}),
				/** Write a real Content-Length request, pausing in the middle on demand. */
				start(file: Uint8Array, initial = 4096) {
					const reply = Promise.withResolvers<Response>();
					const connection = request(
						url,
						{ method: "POST", headers: headers(file.length) },
						(incoming) => {
							const chunks: Uint8Array[] = [];
							incoming.on("data", (chunk: Uint8Array) => chunks.push(chunk));
							incoming.on("error", reply.reject);
							incoming.on("end", () =>
								reply.resolve(new Response(Buffer.concat(chunks), { status: incoming.statusCode })),
							);
						},
					);
					connection.on("error", reply.reject);
					const first = Math.min(file.length - 1, initial);
					connection.write(file.subarray(0, first));
					return {
						reply: reply.promise,
						finish: () => connection.end(file.subarray(first)),
						close: () => connection.destroy(),
					};
				},
				async discard() {
					const deleted = await fetch(url, { method: "DELETE", headers: client.headers() });
					if (deleted.status !== 204) throw new Error(`S2 discard refused (${deleted.status}).`);
				},
			};
		},
	};
}

export async function readStage(response: Response, kind: "audio" | "video" = "audio") {
	if (!response.ok)
		throw new Error(`S2 stage route refused (${response.status}): ${await response.text()}`);
	const result: {
		stage: unknown;
		enabled?: boolean;
		revision?: number;
		wav?: WavFacts;
		mp4?: Mp4Facts;
	} = await response.json();
	const descriptor =
		kind === "video"
			? parseMp4StageDescriptor(result.stage)
			: parseWavStageDescriptor(result.stage);
	if (!descriptor) throw new Error("Missing S2 stage descriptor.");
	return { ...result, descriptor };
}

export async function verifyStage(path: string, size: number, digest: string) {
	const stored = await stat(path);
	const hash = createHash("sha256");
	for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
	if (stored.size !== size || (stored.mode & 0o777) !== 0o600 || hash.digest("hex") !== digest)
		throw new Error("The S2 descriptor did not match its private scratch file.");
}

type Listener = {
	origin: string;
	token: string;
	pid: number;
	send(command: BudgetCommand): void;
	next<K extends BudgetEvent["type"]>(type: K): Promise<Extract<BudgetEvent, { type: K }>>;
};

export async function withWavListener<T>(
	build: string,
	directory: string,
	work: (listener: Listener) => Promise<T>,
	{ faults = false, bound = 60_000 } = {},
) {
	await mkdir(directory, { mode: 0o700 });
	// Receive outside the sampled listener so its peak includes only the sending side.
	let dispatch = false;
	const fixture = startProviderFixtures(async (request, path) => {
		if (!dispatch || path !== "/toapis/audio-upload") return null;
		const file = (await request.formData()).get("file");
		if (!(file instanceof File) || file.name !== "reference.wav" || file.size !== maxWavSentBytes)
			return new Response(null, { status: 400 });
		return Response.json({
			success: true,
			data: {
				id: "fixture",
				url: "https://uploads.example.net/ref.wav",
				mime_type: "audio/wav",
				size: file.size,
			},
		});
	});
	let result: { value: T } | undefined;
	try {
		// Use the measured fixture's listener limit. Only the isolated MP4 build accepts 60 MB.
		const { launchStudio }: typeof import("../start") = await import(
			join(build, "scripts/start.ts")
		);
		const exit = await launchStudio(
			{ SILUET_SERVER_PORT: "0", SILUET_DATA_DIR: directory },
			async (env) => {
				const ready = Promise.withResolvers<string>();
				const failed = Promise.withResolvers<never>();
				const events = new EventEmitter();
				void failed.promise.catch(() => {});
				// Sample the built adapter child with the fixture origin and body limit.
				const command = [process.execPath, join(build, "scripts/start.ts"), "--serve"];
				if (faults) command.push("--wav-route-faults");
				const server = Bun.spawn(command, {
					cwd: build,
					env: { ...process.env, ...env, ...fixture.env },
					stdout: "pipe",
					stderr: "inherit",
					ipc(message: BudgetEvent) {
						if (message.type === "error") failed.reject(new Error(message.message));
						else events.emit(message.type, message);
					},
				});
				const output = (async () => {
					let log = "";
					for await (const chunk of server.stdout.pipeThrough(new TextDecoderStream())) {
						log += chunk;
						const token = /^Claim token: (.+)$/m.exec(log)?.[1];
						if (token) ready.resolve(token);
					}
				})();
				void output.catch(failed.reject);
				void server.exited.then((code) =>
					failed.reject(new Error(`S2 listener exited with ${code}.`)),
				);
				const timer = setTimeout(
					() => failed.reject(new Error("S2 listener qualification timed out.")),
					bound,
				);
				try {
					const qualify = async () =>
						work({
							origin: env.SILUET_SERVER_ORIGIN,
							token: await ready.promise,
							pid: server.pid,
							send(command) {
								if (typeof command === "object" && ("image" in command || "paths" in command))
									dispatch = true;
								server.send(command);
							},
							async next<K extends BudgetEvent["type"]>(type: K) {
								const [event] = await once(events, type);
								return event as Extract<BudgetEvent, { type: K }>;
							},
						});
					result = { value: await Promise.race([qualify(), failed.promise]) };
				} finally {
					clearTimeout(timer);
					if (server.exitCode === null) server.kill(result ? "SIGTERM" : "SIGKILL");
					const stop = setTimeout(() => server.kill("SIGKILL"), 10_000);
					await server.exited;
					clearTimeout(stop);
					await output;
				}
				return server.exitCode ?? 1;
			},
		);
		if (exit !== 0 || !result) throw new Error(`S2 listener stopped with ${exit}.`);
		const expected = dispatch ? "/dns/api.toapis.com,/toapis/audio-upload" : "";
		if (fixture.requests.map(({ path }) => path).join() !== expected)
			throw new Error("The S2 listener did not make exactly the expected fixture requests.");
		return result.value;
	} finally {
		await fixture.stop();
	}
}
