import { checkJourneys } from "./gallery-results";

// The unmeasured HappyWan pair journeys and those of the Seedance Pro archive. A unit test compares
// this with Playwright's own list, so adding, renaming or removing a journey fails on its PR until
// this list changes too.
export const guardedJourneys: Readonly<Record<string, readonly string[]>> = {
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
	"seedance-pro.spec.ts": [
		"the Pro archive requires its own preload, stamp and marker",
		"the Pro archive never starts with another stamp",
		"uploads, ToAPIs Connect and its model list stop when fetch is replaced",
		"a trial goes from the composer to a saved file that plays offline",
		"a trial too large to preview keeps its original for a warned export",
		"a trial being sent and one being checked stop when fetch is replaced",
	],
};

type Report = { errors?: unknown[]; suites: Parameters<typeof checkJourneys>[0] };

/** Every listed journey must pass once on its first attempt, and no other may run or skip. */
export function checkGuardedJourneys({ errors, suites }: Report) {
	if (errors?.length) throw new Error("The guarded journeys reported errors outside a test.");
	const files = suites.map(({ file }) => file).sort();
	if (files.join() !== Object.keys(guardedJourneys).sort().join())
		throw new Error(`Unexpected guarded journey files: ${files.join(", ") || "none"}.`);
	for (const suite of suites)
		checkJourneys([suite], ["chromium"], [...guardedJourneys[suite.file ?? ""]], "");
}
