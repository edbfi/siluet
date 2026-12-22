import { checkH3Measurement } from "./h3-measurement";

type Suite = {
	file?: string;
	suites?: Suite[];
	specs: {
		title: string;
		tests: {
			projectName: string;
			expectedStatus: string;
			status: string;
			results: { status?: string; retry: number; stdout?: { text?: string }[] }[];
		}[];
	}[];
};

function specs(suite: Suite): Suite["specs"] {
	return [...suite.specs, ...(suite.suites ?? []).flatMap(specs)];
}

export function checkJourneys(
	suites: Suite[],
	engines: string[],
	titles: string[],
	archiveTree: string,
) {
	const cases = suites.flatMap(specs);
	for (const engine of engines) {
		const passed: string[] = [];
		for (const { title, tests } of cases) {
			for (const test of tests) {
				if (test.projectName !== engine) continue;
				if (!titles.includes(title)) throw new Error(`Unexpected Gallery journey: ${title}.`);
				if (
					test.status !== "expected" ||
					test.expectedStatus !== "passed" ||
					test.results.length !== 1 ||
					test.results[0].retry !== 0 ||
					test.results[0].status !== "passed"
				)
					throw new Error(`${engine} did not pass ${title} on the first attempt.`);
				if (title.startsWith("H3 Max mixed delivery "))
					checkH3Measurement(test.results[0].stdout ?? [], title, engine, archiveTree);
				passed.push(title);
			}
		}
		for (const title of titles) {
			if (passed.filter((name) => name === title).length !== 1)
				throw new Error(`Expected one ${engine} pass for ${title}.`);
		}
	}
}

if (import.meta.main) {
	const [path, archiveTree, ...engines] = Bun.argv.slice(2);
	const reports = {
		capture: [
			"Seedream and H3 Max Review show the signed delivery conditions beside the known price",
			"Jobs exports three unknown-length originals at the capture limit after restart without a key",
			"ordinary sets preserve every original through a missing-position retry and export offline with or without previews",
			"a complete layer capture reopens as one ordered composition without a key",
			"an unsupported middle layer keeps all three files in Jobs only after a keyless restart",
		],
		ordinary: ["Seedream mixed delivery on ordinary Save"],
		guarded: ["Seedream mixed delivery under guarded capture"],
		production: ["Seedream mixed delivery on production Save"],
		twin: ["Seedream production Save preserves an original beside an identical legacy request"],
		h3Creator: [
			"model switch keeps prompt, clears consent, and a Poyo-only owner saves one H3 clip for offline playback",
		],
		h3Ordinary: ["H3 Max mixed delivery on ordinary Save"],
		h3Candidate: ["H3 Max mixed delivery on production Save"],
		h3Twin: ["H3 Max production Save preserves an original beside an identical legacy request"],
	};
	for (const [group, titles] of Object.entries(reports)) {
		const report = await Bun.file(`${path}/${group}.json`).json();
		if (report.stats.skipped !== 0 || !engines.length) throw new Error("Missing Gallery journeys.");
		checkJourneys(report.suites, engines, titles, archiveTree);
	}
}
