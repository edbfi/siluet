import { fail } from "@sveltejs/kit";
import { readLog } from "#lib/server/services/diagnostics/log.ts";
import { reportWarning } from "#lib/shared/diagnostics/report.ts";
import type { Actions, PageServerLoad } from "./$types";

const reportStatus = {
	unavailable: "This event's report is no longer available.",
	"no-events":
		"No diagnostic events remain for this job. They are kept for 30 days, or until diagnostics are cleared.",
	"no-problem": "No provider problem to report for this job.",
};
const states = {
	available: { tone: "success", word: "Recording", note: null },
	paused: {
		tone: "stale",
		word: "Paused",
		note: "Writes are paused because the diagnostics store or the disk is full. Siluet tries again within a minute; clearing diagnostics frees the space now.",
	},
	unavailable: {
		tone: "neutral",
		word: "Unavailable",
		note: "Diagnostics could not be opened for this run, so nothing is recorded. Restarting Siluet tries again.",
	},
} as const;
const notices = {
	cleared: "Diagnostics were cleared.",
	"no-older": "No older events.",
	"no-newer": "No newer events.",
	"read-failed": "Siluet could not read diagnostic events. Try Show newest.",
} as const;

const copy = {
	report: {
		warning: `${reportWarning} Read this before you send it.`,
		promptHelp: "ToAPIs says “Do not send API Keys, signed URLs, full prompts, or private media.”",
	},
	events:
		"Siluet records redacted events about uploads and requests on this computer, so a failure can be explained. API keys, prompts, links, file names and paths are left out. Siluet never sends them anywhere.",
	kept: "Events are kept for 30 days, within 16 MiB. Signing out keeps them.",
	clear: "Deletes every recorded event now.",
	cannotClear: "Unavailable while diagnostics are unavailable for this run.",
	failed: "Siluet could not clear diagnostics. Try again.",
	deletes: "Siluet deletes every recorded diagnostic event on this computer.",
	lost: "Events that explain a failure you have not reported yet are lost too. This cannot be undone.",
};

export const load: PageServerLoad = async ({ locals, url }) => {
	const { diagnostics } = locals.studio;
	await diagnostics.ready;
	const { report, notice, ...log } = await readLog(diagnostics, url.searchParams);
	const state = diagnostics.state();
	return {
		copy,
		state,
		canClear: diagnostics.canClear(),
		status: states[state],
		report: typeof report === "string" ? reportStatus[report] : report,
		log: { ...log, notice: notice && notices[notice] },
	};
};

export const actions = {
	clear: async ({ locals }) => {
		const { diagnostics } = locals.studio;
		await diagnostics.ready;
		if (!diagnostics.canClear())
			return fail(409, {
				message: "Diagnostics are unavailable for this run, so nothing was cleared.",
			});
		if (!(await diagnostics.clear()))
			return fail(503, {
				message: "Siluet could not clear diagnostics. They are unavailable until Siluet restarts.",
			});
		return { message: "Diagnostics cleared." };
	},
} satisfies Actions;
