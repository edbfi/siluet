import { createHash } from "node:crypto";
import { EventEmitter, once } from "node:events";
import { mkdir, stat } from "node:fs/promises";
import { join } from "node:path";
import {
	parseWavStageDescriptor,
	type WavFacts,
} from "../../src/lib/shared/media-staging/descriptor";
import { startProviderFixtures } from "../../tests/fixtures/provider-connections";
import { createOwnerClient } from "../../tests/owner-client";
import { launchStudio } from "../start";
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
		draft() {
			const id = crypto.randomUUID();
			const url = `${origin}/video/files/${id}/audio`;
			return {
				id,
				post: (file: Bun.BunFile | Uint8Array<ArrayBuffer>) =>
					fetch(url, {
						method: "POST",
						headers: client.headers({
							"content-type": "application/octet-stream",
							"content-length": String(file instanceof Uint8Array ? file.byteLength : file.size),
							"sec-fetch-site": "same-origin",
						}),
						body: file,
						signal: AbortSignal.timeout(wavPreparationMs + 5000),
					}),
				async discard() {
					const deleted = await fetch(url, { method: "DELETE", headers: client.headers() });
					if (deleted.status !== 204) throw new Error(`W1 discard refused (${deleted.status}).`);
				},
			};
		},
	};
}

export async function readStage(response: Response) {
	if (!response.ok)
		throw new Error(`W1 stage route refused (${response.status}): ${await response.text()}`);
	const result: { stage: unknown; enabled?: boolean; revision?: number; wav?: WavFacts } =
		await response.json();
	const descriptor = parseWavStageDescriptor(result.stage);
	if (!descriptor) throw new Error("Missing W1 stage descriptor.");
	return { ...result, descriptor };
}

export async function verifyStage(path: string, size: number, digest: string) {
	const stored = await stat(path);
	const hash = createHash("sha256");
	for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
	if (stored.size !== size || (stored.mode & 0o777) !== 0o600 || hash.digest("hex") !== digest)
		throw new Error("The W1 descriptor did not match its private scratch file.");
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
	{ faults = false } = {},
) {
	await mkdir(directory, { mode: 0o700 });
	const fixture = startProviderFixtures();
	let result: { value: T } | undefined;
	try {
		const exit = await launchStudio(
			{ SILUET_SERVER_PORT: "0", SILUET_DATA_DIR: directory },
			async (env) => {
				const ready = Promise.withResolvers<string>();
				const failed = Promise.withResolvers<never>();
				const events = new EventEmitter();
				void failed.promise.catch(() => {});
				// Sample the built adapter child with the production origin and body limit.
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
					failed.reject(new Error(`W1 listener exited with ${code}.`)),
				);
				const timer = setTimeout(
					() => failed.reject(new Error("W1 listener qualification timed out.")),
					60_000,
				);
				try {
					const qualify = async () =>
						work({
							origin: env.SILUET_SERVER_ORIGIN,
							token: await ready.promise,
							pid: server.pid,
							send: (command) => server.send(command),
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
		if (exit !== 0 || !result) throw new Error(`W1 listener stopped with ${exit}.`);
		if (fixture.requests.length)
			throw new Error(`W1 listener made ${fixture.requests.length} outbound request(s).`);
		return result.value;
	} finally {
		await fixture.stop();
	}
}
