/** One refusal can be a mistake of the provider, and a paid result should not wait for the owner then. */
const enough = 3;

/** How often in a row a provider refused the owner's key when it was asked about a task. */
export function createKeyRefusals() {
	const found = new Map<string, { revision: number; times: number }>();
	return {
		/** The provider has answered for this key. */
		note(job: string, revision: number, isRefused: boolean) {
			const { revision: last, times } = found.get(job) ?? {};
			if (isRefused) found.set(job, { revision, times: last === revision ? (times ?? 0) + 1 : 1 });
			else found.delete(job);
		},
		/** Whether only another key can help this job. */
		needsKey(job: string, revision: number) {
			const refused = found.get(job);
			return refused?.revision === revision && refused.times >= enough;
		},
	};
}
export type KeyRefusals = ReturnType<typeof createKeyRefusals>;
