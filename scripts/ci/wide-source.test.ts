import { expect, test } from "bun:test";
import { wideSource } from "./wide-source";

const commit = "a".repeat(40);
const tree = "b".repeat(40);
const source = { GITHUB_SHA: commit, SILUET_WIDE_TREE: tree };
const fields = {
	GITHUB_RUN_ID: "231",
	GITHUB_RUN_ATTEMPT: "2",
	ImageOS: "ubuntu24",
	ImageVersion: "20261218.1",
	GITHUB_JOB: "linux",
};

test("local wide measurements cannot inherit hosted provenance", () => {
	expect(wideSource({ ...source, ...fields })).toEqual({
		commit,
		tree,
		runId: "local",
		attempt: "local",
		runnerImage: "local",
		runnerVersion: "local",
		job: "local",
	});
	for (const name of Object.keys(source)) {
		for (const value of [undefined, commit.slice(0, 7), "z".repeat(40)])
			expect(() => wideSource({ ...source, [name]: value })).toThrow("commit or source tree");
	}
});

test("hosted wide measurements require the full run and runner identity", () => {
	const env = { ...source, ...fields, GITHUB_ACTIONS: "true" };
	expect(wideSource(env)).toEqual({
		commit,
		tree,
		runId: "231",
		attempt: "2",
		runnerImage: "ubuntu24",
		runnerVersion: "20261218.1",
		job: "linux",
	});
	for (const name of Object.keys(fields)) {
		for (const value of [undefined, " "])
			expect(() => wideSource({ ...env, [name]: value })).toThrow(name);
	}
});
