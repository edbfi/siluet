type Suite = {
	suites?: Suite[];
	specs: {
		title: string;
		tests: {
			projectName: string;
			expectedStatus: string;
			status: string;
			results: { status?: string }[];
		}[];
	}[];
};

function specs(suite: Suite): Suite["specs"] {
	return [...suite.specs, ...(suite.suites ?? []).flatMap(specs)];
}

export function checkJourneys(suites: Suite[], engines: string[], titles: string[]) {
	const cases = suites.flatMap(specs);
	for (const engine of engines) {
		const passed: string[] = [];
		for (const { title, tests } of cases) {
			for (const test of tests) {
				if (test.projectName !== engine) continue;
				if (
					test.status !== "expected" ||
					test.expectedStatus !== "passed" ||
					test.results.length !== 1 ||
					test.results[0].status !== "passed"
				)
					throw new Error(`${engine} did not pass ${title} on the first attempt.`);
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
	const [path, ...engines] = Bun.argv.slice(2);
	const suites: Suite[] = [];
	for (const group of ["capture", "ordinary", "guarded"]) {
		const report = await Bun.file(`${path}/${group}.json`).json();
		if (report.stats.skipped || !engines.length) throw new Error("Missing Gallery journeys.");
		suites.push(...report.suites);
	}
	checkJourneys(suites, engines, [
		"Seedream and H3 Max Review show the signed delivery conditions beside the known price",
		"Jobs exports three unknown-length originals at the capture limit after restart without a key",
		"ordinary sets preserve every original through a missing-position retry and export offline with or without previews",
		"a complete layer capture reopens as one ordered composition without a key",
		"an unsupported middle layer keeps all three files in Jobs only after a keyless restart",
		"Seedream mixed delivery on ordinary Save",
		"Seedream mixed delivery under guarded capture",
	]);
}
