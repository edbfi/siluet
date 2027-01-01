/**
 * Keeps one issue up to date with what the last run could not do.
 *
 *     RUN_FAILED=<true or false> bun pipeline/publish/report.ts <folder>
 *
 * The folder is missing if the run stopped before it had a catalog.
 */
import { loadProviders } from "../providers";
import type { Note } from "../source";
import { type Findings, receive, trusted } from "./receive";

/** The prefix and the label set it apart from what people report. */
export const title = "[CI] Model or price data needs review";
const labels = ["ci"];
const author = "github-actions[bot]";
const lineLimit = 600;
/** GitHub accepts 65,536 characters. */
const bodyLimit = 60_000;

type Run = { url: string; failed: boolean; findings: Findings[] };

/** The text of the issue, or nothing if all is well. */
export function composeIssue({ url, failed, findings }: Run) {
	const parts = findings.flatMap(({ provider, kept, notes }) => [
		...section(
			`${provider}: models kept at their last good version`,
			kept.map(({ operation, id }) => `${operation} ${id}`),
		),
		...section(
			`${provider}: what broke or changed`,
			together(notes.filter(({ urgent }) => urgent)),
		),
	]);
	if (!failed && !parts.length) return undefined;
	const start = failed
		? `[The last run](${url}) failed, so the catalog was not updated. Its log has the reason.`
		: `[The last run](${url}) worked, but some of the providers' data needs a look.`;
	const body = [start, ...parts].join("\n\n");
	return body.length > bodyLimit ? `${start}\n\nThe list is too long to show here.` : body;
}

/**
 * One line for all that has the same problem, since a new page layout can break every model. The names
 * come last, where a line that is too long is cut.
 */
function together(notes: Note[]) {
	const groups = Map.groupBy(notes, ({ about, text }) => `${about}: ${text}`);
	return [...groups].map(([problem, group]) => {
		const names = [...new Set(group.map(({ subject }) => subject))];
		return `${problem} (${names.length > 1 ? `${names.length}: ` : ""}${names.join(", ")})`;
	});
}

/**
 * Provider text goes inside a code block, where GitHub creates no mentions or links. Without
 * backticks and line breaks, no text can end the block.
 */
function section(heading: string, items: string[]) {
	if (!items.length) return [];
	const lines = items.map((item) =>
		item
			.replace(/[\p{C}\p{Zl}\p{Zp}]+/gu, " ")
			.replaceAll("`", "'")
			.slice(0, lineLimit),
	);
	return [`**${heading}**`, ["```text", ...lines, "```"].join("\n")];
}

type Issue = {
	number: number;
	title: string;
	state: string;
	user: { login: string } | null;
	pull_request?: unknown;
};

export async function updateIssue(issues: string, token: string, run: Run) {
	const call = async (url: string, method = "GET", content?: object) => {
		const response = await fetch(url, {
			method,
			headers: {
				accept: "application/vnd.github+json",
				authorization: `Bearer ${token}`,
				"user-agent": "catalog-builder",
			},
			body: content && JSON.stringify(content),
			signal: AbortSignal.timeout(30_000),
		});
		if (!response.ok) throw new Error(`GitHub answered with HTTP ${response.status}.`);
		return response.json();
	};
	const body = composeIssue(run);
	const query = new URLSearchParams({ creator: author, state: "all", per_page: "100" });
	let found: Issue | undefined;
	for (let page = 1; ; page++) {
		query.set("page", String(page));
		const batch = (await call(`${issues}?${query}`)) as Issue[];
		// Anyone can open an issue with this title.
		found = batch.find(
			(issue) => issue.title === title && issue.user?.login === author && !issue.pull_request,
		);
		if (found || batch.length < 100) break;
	}
	if (body === undefined) {
		if (found?.state === "open")
			await call(`${issues}/${found.number}`, "PATCH", {
				state: "closed",
				body: `[This run](${run.url}) found nothing that needs review.`,
			});
	} else if (found) await call(`${issues}/${found.number}`, "PATCH", { state: "open", body });
	else await call(issues, "POST", { title, body, labels });
}

/** Only a checked catalog can clear the issue. A failed publish reports its own cause. */
export async function readFindings(
	folder: string | undefined,
	failed: boolean,
): Promise<Findings[]> {
	if (!folder) {
		if (failed) return [];
		throw new Error("Cannot clear the issue without a catalog.");
	}
	const providers = trusted(await loadProviders());
	try {
		return (await receive(folder, providers)).findings;
	} catch (error) {
		if (!failed) throw error;
		return [];
	}
}

if (import.meta.main) {
	const [folder] = process.argv.slice(2);
	const env = (name: string) => {
		const value = process.env[name];
		if (!value) throw new Error(`${name} is not set.`);
		return value;
	};
	const failed = env("RUN_FAILED") !== "false";
	const findings = await readFindings(folder, failed);
	const repository = env("GITHUB_REPOSITORY");
	const url = `${env("GITHUB_SERVER_URL")}/${repository}/actions/runs/${env("GITHUB_RUN_ID")}`;
	await updateIssue(`${env("GITHUB_API_URL")}/repos/${repository}/issues`, env("GITHUB_TOKEN"), {
		url,
		failed,
		findings,
	});
}
