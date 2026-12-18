/** Compare a local rehearsal or a single hosted attempt. Only the latter can set budgets. */
export function wideSource(env: Record<string, string | undefined> = process.env) {
	const { GITHUB_SHA: commit, SILUET_WIDE_TREE: tree } = env;
	if (!commit || !tree || ![commit, tree].every((id) => /^[0-9a-f]{40}$/.test(id)))
		throw new Error("Missing wide measurement commit or source tree.");
	const hosted = env.GITHUB_ACTIONS === "true";
	function field(name: string) {
		if (!hosted) return "local";
		const value = env[name];
		if (!value?.trim()) throw new Error(`Missing wide measurement field ${name}.`);
		return value;
	}
	return {
		commit,
		tree,
		runId: field("GITHUB_RUN_ID"),
		attempt: field("GITHUB_RUN_ATTEMPT"),
		runnerImage: field("ImageOS"),
		runnerVersion: field("ImageVersion"),
		job: field("GITHUB_JOB"),
	};
}
