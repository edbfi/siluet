/**
 * Keeps one issue up to date with what the last run could not do.
 *
 *     RUN_FAILED=<true or false> bun pipeline/publish/report.ts <folder>
 *
 * The folder is missing if the run stopped before it had a catalog.
 */
import { loadProviders } from "../build";
import type { Note } from "../source";
import { type Findings, receive, trusted } from "./receive";

export const title = "The model catalog needs a look";
const author = "github-actions[bot]";
const lineLimit = 600;
const shownSubjects = 8;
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

/** One line for all that has the same problem, since a new page layout can break every model. */
function together(notes: Note[]) {
	const groups = Map.groupBy(notes, ({ about, text }) => JSON.stringify([about, text]));
	return [...groups.values()].map((group) => {
		const [{ about, text } = { about: "", text: "" }] = group;
		const subjects = [...new Set(group.map(({ subject }) => subject))];
		const more = subjects.length - shownSubjects;
		const names = subjects.slice(0, shownSubjects).join(", ");
		return `${about}: ${names}${more > 0 ? ` and ${more} more` : ""}: ${text}`;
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

export async function updateIssue(issues: string, token: string, body: string | undefined) {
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
	const query = new URLSearchParams({ creator: author, state: "all", per_page: "100" });
	const found = ((await call(`${issues}?${query}`)) as Issue[]).find(
		// Anyone can open an issue with this title.
		(issue) => issue.title === title && issue.user?.login === author && !issue.pull_request,
	);
	if (body === undefined) {
		if (found?.state === "open")
			await call(`${issues}/${found.number}`, "PATCH", { state: "closed" });
	} else if (found) await call(`${issues}/${found.number}`, "PATCH", { state: "open", body });
	else await call(issues, "POST", { title, body });
}

if (import.meta.main) {
	const [folder] = process.argv.slice(2);
	const env = (name: string) => {
		const value = process.env[name];
		if (!value) throw new Error(`${name} is not set.`);
		return value;
	};
	const failed = env("RUN_FAILED") !== "false";
	const providers = trusted(await loadProviders());
	// A folder that fails the checks also stopped the publishing job, which says why.
	const received = folder ? await receive(folder, providers).catch(() => undefined) : undefined;
	const repository = env("GITHUB_REPOSITORY");
	const url = `${env("GITHUB_SERVER_URL")}/${repository}/actions/runs/${env("GITHUB_RUN_ID")}`;
	await updateIssue(
		`${env("GITHUB_API_URL")}/repos/${repository}/issues`,
		env("GITHUB_TOKEN"),
		composeIssue({ url, failed, findings: received?.findings ?? [] }),
	);
}
