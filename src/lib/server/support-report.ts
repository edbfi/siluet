import type { StudioEvent } from "./diagnostics";

const time = (at: number) => new Date(at).toISOString().replace("T", " ").slice(0, 19);

/** Plain text the owner can send to a provider about one event. */
export function supportReport(
	{ event, related }: { event: StudioEvent; related: StudioEvent[] },
	provider: string,
	version: string,
) {
	const { method, endpoint, status, ms, requestId, task, code, text } = event.detail;
	const facts: [string, string | number | undefined | null][] = [
		["Provider", provider],
		["Time (UTC)", time(event.at)],
		["Problem", event.message],
		["Request", endpoint && `${method ?? ""} ${endpoint}`.trim()],
		["HTTP status", status],
		["Duration", ms === undefined ? undefined : `${ms} ms`],
		["Request ID", requestId],
		["Task ID", task],
		["Error code", code],
		["Provider's message", text],
	];
	return [
		"Provider support report",
		`Siluet ${version}, Bun ${Bun.version}, ${process.platform} ${process.arch}`,
		"",
		...facts.flatMap(([name, value]) =>
			value === undefined || value === null || value === "" ? [] : [`${name}: ${value}`],
		),
		...(related.length
			? ["", "Earlier events (UTC)", ...related.map((e) => `${time(e.at)}  ${e.message}`)]
			: []),
		"",
	].join("\n");
}
