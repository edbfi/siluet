import { afterAll, beforeEach, expect, test } from "bun:test";
import { composeIssue, readFindings, title, updateIssue } from "./report";

const url = "https://github.com/edbfi/siluet/actions/runs/1";
const findings = (text: string) => [
	{
		provider: "demo",
		kept: [{ provider: "demo", operation: "generate", id: "one" }],
		notes: [{ about: "price" as const, subject: "one", text, urgent: true as const }],
	},
];

test("shows provider text only inside a code block that it cannot leave", () => {
	const body = composeIssue({
		url,
		failed: false,
		findings: findings("a\n```\n@owner [x](https://bad.example)\u2028#1 \u202e`b` <img src=x>"),
	});
	expect(body?.split("\n").slice(-3)).toEqual([
		"```text",
		"price: a ''' @owner [x](https://bad.example) #1  'b' <img src=x> (one)",
		"```",
	]);
	expect(body?.match(/```/g)).toHaveLength(4);
	expect(body).toContain("generate one");
});

test("names what has the same problem on one line", () => {
	const notes = Array.from({ length: 10 }, (_, at) => ({
		...{
			about: "price" as const,
			subject: `m${at}`,
			text: "Not understood.",
			urgent: true as const,
		},
	}));
	const body = composeIssue({
		url,
		failed: false,
		findings: [{ provider: "demo", kept: [], notes }],
	});
	expect(body).toContain("price: Not understood. (10: m0, m1, m2, m3, m4, m5, m6, m7, m8, m9)");
});

test("a missing or unreadable catalog can report a failure but cannot clear the issue", async () => {
	for (const folder of [undefined, import.meta.path]) {
		await expect(readFindings(folder, false)).rejects.toThrow();
		expect(await readFindings(folder, true)).toEqual([]);
	}
});

test("leaves known gaps out", () => {
	const notes = [{ about: "price" as const, subject: "one", text: "Billed by tokens" }];
	expect(
		composeIssue({ url, failed: false, findings: [{ provider: "demo", kept: [], notes }] }),
	).toBeUndefined();
});

test("stays short enough for GitHub and has nothing to say when all is well", () => {
	const many = Array.from({ length: 1000 }, () => findings("x".repeat(1000))).flat();
	expect(composeIssue({ url, failed: true, findings: many })?.length).toBeLessThan(1000);
	expect(composeIssue({ url, failed: true, findings: [] })).toContain("failed");
	expect(
		composeIssue({ url, failed: false, findings: [{ provider: "demo", kept: [], notes: [] }] }),
	).toBeUndefined();
});

type Issue = { number: number; title: string; state: string; user: { login: string } };
let issues: Issue[];
let changes: string[];
const server = Bun.serve({
	port: 0,
	hostname: "127.0.0.1",
	async fetch(request) {
		if (request.headers.get("authorization") !== "Bearer secret")
			return new Response("", { status: 401 });
		if (request.method === "GET") {
			const query = new URL(request.url).searchParams;
			const start = (Number(query.get("page") ?? 1) - 1) * 100;
			return Response.json(issues.slice(start, start + 100));
		}
		const content = await request.json();
		changes.push(`${request.method} ${new URL(request.url).pathname} ${JSON.stringify(content)}`);
		return Response.json({});
	},
});
afterAll(() => server.stop(true));
beforeEach(() => {
	issues = [];
	changes = [];
});
const update = (failed = false) =>
	updateIssue(`${server.url}issues`, "secret", { url, failed, findings: [] });
const ours = (state: string) => ({
	number: 7,
	title,
	state,
	user: { login: "github-actions[bot]" },
});

test("keeps the same issue through failures, recovery and another failure", async () => {
	const failure = composeIssue({ url, failed: true, findings: [] });
	await update();
	expect(changes).toEqual([]);
	issues = [{ ...ours("open"), number: 3, user: { login: "someone" } }];
	await update(true);
	issues.push(...Array(99).fill({ ...ours("open"), title: "Another report" }), ours("open"));
	await update(true);
	await update();
	issues = [ours("closed")];
	await update();
	await update(true);
	expect(changes).toEqual([
		`POST /issues {"title":"${title}","body":"${failure}","labels":["ci"]}`,
		`PATCH /issues/7 {"state":"open","body":"${failure}"}`,
		`PATCH /issues/7 {"state":"closed","body":"[This run](${url}) found nothing that needs review."}`,
		`PATCH /issues/7 {"state":"open","body":"${failure}"}`,
	]);
});
