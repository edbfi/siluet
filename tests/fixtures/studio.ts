import { cp, rm } from "node:fs/promises";
import { join } from "node:path";
import type { AttachmentReply, SendRequest } from "../../src/lib/core/contract";
import type {
	Driver,
	DriverContext,
	Submission,
	Submitted,
	TaskState,
} from "../../src/lib/core/driver";
import type { JsonObject } from "../../src/lib/core/json";
import type { ModelSpec } from "../../src/lib/core/model";
import { openCatalog } from "../../src/lib/server/catalog/catalog";
import { withIndex, writeFiles } from "../../src/lib/server/catalog/catalog.fixture";
import { createDisk } from "../../src/lib/server/files/disk";
import type { Network } from "../../src/lib/server/net/network";
import { createOwnerAccess } from "../../src/lib/server/owner/access";
import { createAttempts } from "../../src/lib/server/owner/attempts";
import { openStudio, type Studio } from "../../src/lib/server/studio";
import { createOwnerDirectory } from "./owner-directory";
import { openTestStorage } from "./storage";

/** One loopback server stands in for every provider and file host. */
const pages = new Map<string, (request: Request) => Response | Promise<Response>>();
const server = Bun.serve({
	hostname: "127.0.0.1",
	port: 0,
	fetch: (request) =>
		pages.get(new URL(request.url).pathname)?.(request) ?? new Response("No", { status: 404 }),
});
server.unref();
/** Announces a longer file than it sends, as a connection that breaks half way does. */
const cutServer = Bun.listen({
	hostname: "127.0.0.1",
	port: 0,
	socket: {
		data(socket) {
			socket.write("HTTP/1.1 200 OK\r\nContent-Length: 5000\r\n\r\nthe first part");
			socket.end();
		},
	},
});
cutServer.unref();

/** Answer at one path of the outside network until the test's scope ends. */
export function publish(path: string, answer: (request: Request) => Response | Promise<Response>) {
	pages.set(path, answer);
	return { [Symbol.dispose]: () => void pages.delete(path) };
}

const spec = (operation: string, more: Partial<ModelSpec> = {}): ModelSpec => ({
	provider: "acme",
	operation,
	id: "studio/sketch:1",
	title: "Sketch 1",
	output: "image",
	input: {
		type: "object",
		properties: {
			prompt: { type: "string" },
			image_urls: { type: "array", items: { type: "string", format: "uri" } },
			size: { type: "string" },
			quality: { type: "string", enum: ["low", "high"] },
			seed: { type: "integer", title: "Seed number" },
			task_id: { type: "string" },
			mask_url: { type: "string", format: "uri" },
		},
	},
	examples: [],
	price: {
		currency: "credits",
		rule: { kind: "number", value: 4 },
		basis: "exact",
		text: "4 credits",
		readAt: "2026-01-01T00:00:00.000Z",
	},
	source: { url: "https://acme.example.com/docs", readAt: "2026-01-01T00:00:00.000Z", hash: "0" },
	...more,
});

type Upload = { name: string; type: string; key: string; bytes: Uint8Array };

/** A provider that does what each test tells it. */
export function scriptedProvider({ find = false } = {}) {
	const script = {
		submissions: [] as (Submission & { key: string })[],
		uploads: [] as Upload[],
		checks: [] as string[],
		/** What the next submissions answer, in turn. After that each is accepted as `task-N`. */
		answers: [] as ((context: DriverContext) => Submitted | Promise<Submitted>)[],
		tasks: new Map<string, TaskState | Error>(),
		found: null as string | null,
		onUpload: async (_context: DriverContext, _name: string): Promise<{ expiresAt?: Date }> => ({}),
	};
	const driver: Driver = {
		id: "acme",
		name: "Acme",
		limits: {
			submit: { count: 3, perMs: 1000 },
			status: { count: 100, perMs: 1000 },
			upload: { count: 100, perMs: 1000 },
		},
		operations: {
			generate: { route: "POST /generate" },
			referenced: { route: "POST /referenced" },
			mask: { route: "POST /mask" },
		},
		reservedFields: ["model", "callback_url"],
		checkKey: async () => {},
		async submit(context, submission) {
			script.submissions.push({ ...submission, key: context.key });
			const answer = script.answers.shift();
			if (answer) return answer(context);
			return { outcome: "accepted", task: `task-${script.submissions.length}` };
		},
		async status(_context, _operation, task) {
			script.checks.push(task);
			const state = script.tasks.get(task) ?? { state: "running" };
			if (state instanceof Error) throw state;
			return state;
		},
		async upload(context, { name, type, stream }) {
			const more = await script.onUpload(context, name);
			const bytes = await new Response(stream()).bytes();
			script.uploads.push({ name, type, key: context.key, bytes });
			return { url: `https://acme.example.com/up/${script.uploads.length}`, ...more };
		},
		...(find ? { find: async () => script.found } : {}),
	};
	return Object.assign(script, { driver });
}
export type ScriptedProvider = ReturnType<typeof scriptedProvider>;

export const sketchModel = spec("generate");
const specs = [sketchModel, spec("referenced", { referenceField: "client_id" }), spec("mask")];

/** The moment every test starts at. */
export const testStart = Date.UTC(2026, 0, 2, 12);
export const attachmentId = () => `attachment:${crypto.randomUUID()}`;

/** One press of Send. Attached files are found in the input. */
export const sketchRequest = (
	{ catalog }: Pick<Studio, "catalog">,
	input: JsonObject,
	{ operation = "generate", ...more }: Partial<SendRequest> & { operation?: string } = {},
): SendRequest => ({
	sendId: crypto.randomUUID(),
	model: { provider: "acme", operation, id: "studio/sketch:1" },
	input,
	attachments: JSON.stringify(input).match(/attachment:[0-9a-f-]{36}/g) ?? [],
	jobs: 1,
	estimate: { known: true, amount: 4, currency: "credits", basis: "exact" },
	catalogBuiltAt: catalog.builtAt,
	...more,
});

/** The world around a studio: its clock, the network and the models that came with it. */
export async function testOutside(at: number) {
	const bundled = await createOwnerDirectory("siluet-catalog-");
	const models = JSON.stringify({ provider: "acme", models: specs });
	await writeFiles(bundled, withIndex({ "acme/models.json": models }, "2026-01-01T00:00:00.000Z"));
	const clock = { now: at };
	const outside = { online: true, freeBytes: 1e12, cutOff: new Set<string>() };
	const network: Network = {
		resolve: async () => "93.184.216.34",
		request(url, init) {
			if (!outside.online)
				throw Object.assign(new Error("Unable to connect."), { code: "ECONNREFUSED" });
			const base = outside.cutOff.has(url.pathname)
				? `http://127.0.0.1:${cutServer.port}`
				: server.url;
			return fetch(new URL(url.pathname, base), { ...init, tls: undefined });
		},
	};
	return { bundled, clock, outside, network };
}

/** A studio on its own directory, with a clock that only moves when it is told to. */
export async function testStudio(
	provider: ScriptedProvider,
	{
		directory,
		at = testStart,
		connect = true,
		savePrompts = false,
		maySubmit,
	}: {
		directory?: string;
		at?: number;
		connect?: boolean;
		savePrompts?: boolean;
		maySubmit?: () => boolean;
	} = {},
) {
	const folder = directory ?? (await createOwnerDirectory("siluet-jobs-"));
	const { bundled, clock, outside, network } = await testOutside(at);
	const now = () => clock.now;
	const drivers = [provider.driver];
	const storage = await openTestStorage(folder);
	const shutdown = new AbortController();
	const stop = () => shutdown.abort();
	const studio = await openStudio({
		storage,
		access: createOwnerAccess(storage, {
			attempts: createAttempts(now),
			checkPassword: async () => {},
			inTurn: (work) => work(),
			onChange: () => {},
			now,
			clock: now,
		}),
		catalog: await openCatalog({
			drivers,
			folder: join(folder, "catalog"),
			bundled,
			fetch: () => Promise.reject(new Error("Offline.")),
		}),
		drivers,
		network,
		now,
		disk: createDisk(folder, () => outside.freeBytes),
		maySubmit,
		signal: shutdown.signal,
	});
	/** Close as a normal stop does. */
	const close = async () => {
		stop();
		await studio.close(20_000);
		await storage.close();
	};
	if (connect && !directory) await studio.providerKeys.connect(provider.driver, "key-one");
	if (savePrompts) await studio.preferences.set("savePrompts", true);
	const jobs = studio.jobs;

	return {
		studio,
		storage,
		stop,
		close,
		directory: folder,
		clock,
		outside,
		/** Serve a result file at an address of its own. */
		host(path: string, answer: (request: Request) => Response | Promise<Response>) {
			const name = `/${crypto.randomUUID()}/${path}`;
			publish(name, answer);
			return `https://files.example.com${name}`;
		},
		/** Press Send. */
		send(input: JsonObject, more: Partial<SendRequest> & { operation?: string } = {}) {
			return jobs.send(sketchRequest(studio, input, more));
		},
		attach(
			id: string,
			bytes: Uint8Array | string,
			{ unchanged = false, name = "holiday.png" } = {},
		): Promise<AttachmentReply> {
			const { body, size } = {
				body: new Response(bytes as BodyInit).body,
				size: typeof bytes === "string" ? Buffer.byteLength(bytes) : bytes.length,
			};
			const signal = new AbortController().signal;
			return studio.attachments.receive(id, body, { name, size, unchanged, signal });
		},
		/** Let time pass, then do what has become due. */
		async after(ms: number) {
			clock.now += ms;
			await studio.settled();
		},
		async job(id: string) {
			const detail = await jobs.detail(id);
			if (!detail) throw new Error("The job is gone.");
			return detail;
		},
		/** What a crash at this instant leaves behind: the directory, opened by another process. */
		async crash(next = provider) {
			const copy = await createOwnerDirectory("siluet-crash-");
			await cp(folder, copy, { recursive: true });
			return testStudio(next, { directory: copy, at: clock.now });
		},
		async [Symbol.asyncDispose]() {
			await close();
			for (const path of [folder, bundled]) await rm(path, { recursive: true, force: true });
		},
	};
}
export type TestStudio = Awaited<ReturnType<typeof testStudio>>;
