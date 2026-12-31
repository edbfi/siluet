import type { Submitted, TaskState } from "../../src/lib/core/driver";
import { type FixtureSubmission, fixtureHost } from "../fixtures/driver";

type FileContent = Uint8Array | string;

/** The outside world as a test sets it: the fixture provider and a host for its files. */
export function openOutside() {
	const submissions: FixtureSubmission[] = [];
	const uploads: Uint8Array[] = [];
	const completions: string[] = [];
	const replies: string[] = [];
	/** What the next submissions are answered, in turn. After that each is accepted as `task-N`. */
	const answers: (Submitted | "lost")[] = [];
	/** What the provider says of a task. Until a test says otherwise, it is running. */
	const tasks = new Map<string, TaskState>();
	const files = new Map<string, FileContent | Promise<FileContent>>();
	const clock = { ahead: 0 };
	const account = { credits: 1250 as number | null };

	async function provider(request: Request, path: string) {
		if (path === "/v1/chat/completions" && request.method === "POST") {
			completions.push(await request.text());
			const content = replies.shift();
			return Response.json({ choices: [{ message: { role: "assistant", content } }] });
		}
		if (path === "/submit") {
			submissions.push((await request.json()) as FixtureSubmission);
			const answer = answers.shift() ?? {
				outcome: "accepted",
				task: `task-${submissions.length}`,
			};
			return answer === "lost"
				? new Response("Bad gateway", { status: 502 })
				: Response.json(answer);
		}
		if (path === "/upload") {
			uploads.push(await request.bytes());
			return Response.json({ url: `https://files.example.com/upload-${uploads.length}` });
		}
		if (path === "/balance") {
			const { credits } = account;
			return Response.json(credits === null ? null : { amount: credits, currency: "credits" });
		}
		return Response.json(tasks.get(path.replace("/tasks/", "")) ?? { state: "running" });
	}
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const path = new URL(request.url).pathname;
			if (request.headers.get("host") === fixtureHost) return provider(request, path);
			if (path === "/clock") return Response.json(clock.ahead);
			const file = await files.get(path);
			return file ? new Response(file as BodyInit) : new Response("Not found", { status: 404 });
		},
	});
	return {
		port: server.port,
		submissions,
		uploads,
		completions,
		replies,
		answers,
		tasks,
		/** How many milliseconds the studio's clock is ahead, as after a sleep. */
		clock,
		/** What the owner has left at the provider. With null, it does not say. */
		account,
		/** Finish a task with these files, for this charge. One that is promised keeps its download waiting. */
		finish(task: string, results: (FileContent | Promise<FileContent>)[], amount = 3.5) {
			const urls = results.map((content, at) => {
				files.set(`/${task}/${at}`, content);
				return { url: `https://files.example.com/${task}/${at}` };
			});
			tasks.set(task, {
				state: "finished",
				files: urls,
				charge: { state: "settled", amount, currency: "credits" },
			});
		},
		close: () => server.stop(true),
	};
}
export type Outside = ReturnType<typeof openOutside>;
