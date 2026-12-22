import { checkJourneys } from "./gallery-results";

// The offline HappyWan pair journeys. A unit test compares this with Playwright's own list, so
// adding, renaming or removing a journey fails on its PR until this list changes too.
export const pairJourneys: Readonly<Record<string, readonly string[]>> = {
	"happywan-pair.spec.ts": [
		"fresh Reviews of an unchanged HappyWan pair add two jobs with separate consent",
		"HappyWan accepts one request and saves its clip and last frame on manual Refresh",
		"Retry survives a lost reply and Download again restores the removed pair",
	],
	"happywan-polling.spec.ts": ["a pair is checked and saved after restarts without Refresh"],
	"pair-storage.spec.ts": [
		"pair storage never creates the studio or resumes first setup from a stale lock",
		"claimed p15 refuses the opposite build before the recovery lock",
		"claimed v15 refuses the opposite build before the recovery lock",
		"the polling archive requires its own preload and marker",
	],
};

type Report = { errors?: unknown[]; suites: Parameters<typeof checkJourneys>[0] };

/** Every listed journey must pass once on its first attempt, and no other may run or skip. */
export function checkPairJourneys({ errors, suites }: Report) {
	if (errors?.length) throw new Error("The pair journeys reported errors outside a test.");
	const files = suites.map(({ file }) => file).sort();
	if (files.join() !== Object.keys(pairJourneys).sort().join())
		throw new Error(`Unexpected pair journey files: ${files.join(", ") || "none"}.`);
	for (const suite of suites)
		checkJourneys([suite], ["chromium"], [...pairJourneys[suite.file ?? ""]], "");
}
