import { categories, levels } from "../../../shared/diagnostics/event";
import type { LogFilters, LogView } from "../../../shared/diagnostics/log";
import type { Diagnostics, LogCursor } from "./recorder";
import type { ReportSelector } from "./report";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const providers = ["poyo", "toapis"] as const;
const iso =
	/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(?:Z|\+00(?::?00)?)?)?$/u;

function utc(input: string, field: "from" | "to") {
	const match = iso.exec(input);
	if (!match) return;
	const [, date, minute = "00:00", second = "00", fraction = ""] = match;
	const canonical = `${date}T${minute}:${second}.${fraction.padEnd(3, "0")}Z`;
	const ms = Date.parse(canonical);
	// Date.parse can roll invalid dates into the next month.
	if (!Number.isFinite(ms) || new Date(ms).toISOString() !== canonical) return;
	if (field === "to" && match[2] !== undefined && match[3] === undefined) {
		const end = ms + 59_999;
		return { ms: end, value: new Date(end).toISOString().slice(0, -1) };
	}
	return { ms, value: canonical.slice(0, -1) };
}

function eventKey(raw: string | null) {
	const [generation, sequence, extra] = raw?.split(".", 3) ?? [];
	if (!generation || !uuid.test(generation) || !sequence || extra !== undefined) return;
	const id = Number(sequence);
	if (/^[1-9]\d{0,15}$/u.test(sequence) && Number.isSafeInteger(id))
		return { generation: generation.toLowerCase(), id };
}

function cursorFrom(params: URLSearchParams): LogCursor | undefined {
	const before = params.get("before");
	const key = eventKey(before ?? params.get("after"));
	if (key) return { ...key, direction: before === null ? "after" : "before" };
}

export async function readLog(diagnostics: Pick<Diagnostics, "logPage">, params: URLSearchParams) {
	const filters: LogFilters = {};
	const errors: LogView["errors"] = {};
	const report = params.get("report");
	const selector: ReportSelector | undefined = report === "latest" ? report : eventKey(report);
	const view: LogView = {
		filters,
		errors,
		events: [],
		reportIds: {},
		report: report === null ? null : "unavailable",
		older: null,
		newer: null,
		notice: null,
	};

	function choice<T extends string>(
		field: "level" | "category" | "provider",
		options: readonly T[],
	) {
		const input = params.get(field);
		const value = options.find((option) => option === input);
		if (input && !value) errors[field] = "Choose a value from the list.";
		return value;
	}
	const level = choice("level", levels);
	const category = choice("category", categories);
	const provider = choice("provider", providers);
	if (level) filters.level = level;
	if (category) filters.category = category;
	if (provider) filters.provider = provider;
	const job = params.get("job");
	if (job) {
		if (uuid.test(job)) filters.job = job.toLowerCase();
		else errors.job = "Enter the job ID as a UUID.";
	}

	function date(field: "from" | "to") {
		const input = params.get(field);
		if (!input) return;
		const parsed = utc(input, field);
		if (!parsed) errors[field] = "Enter a valid date and time in UTC.";
		else filters[field] = parsed.value;
		return parsed?.ms;
	}
	const from = date("from");
	const to = date("to");
	if (from !== undefined && to !== undefined && from > to)
		errors.to = "Enter a time at or after From.";
	if (Object.keys(errors).length) return view;

	const cursor = cursorFrom(params);
	const page = await diagnostics
		.logPage({ level, category, provider, job: filters.job, from, to }, cursor, selector)
		.catch(() => undefined);
	if (page === undefined) return { ...view, notice: "read-failed", report: null } satisfies LogView;
	if (!page) return view;

	view.events = page.events;
	view.reportIds = page.reportIds;
	view.report = page.report ?? view.report;
	view.older = page.older;
	view.newer = page.newer;
	if (page.cleared) view.notice = "cleared";
	else if (!page.events.length && cursor)
		view.notice = cursor.direction === "before" ? "no-older" : "no-newer";
	return view;
}
