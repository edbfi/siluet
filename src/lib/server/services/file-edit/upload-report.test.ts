import { expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readLog } from "../diagnostics/log";
import { createDiagnostics } from "../diagnostics/recorder";
import { fixtureKey, jobId, receipt, start, uploadRun } from "./upload-retries.fixture";

test.each(["expiry", "refusal"] as const)(
	"reports the actual upload handoff after delayed %s recording",
	async (outcome) => {
		const directory = await mkdtemp(join(tmpdir(), "siluet-upload-report-"));
		const delay = 75_000;
		let loggedAt = start + delay;
		const diagnostics = await createDiagnostics(directory, {
			clock: { now: () => loggedAt },
			interval: null,
		});
		try {
			const expires = outcome === "expiry";
			const run = await uploadRun(
				expires ? "poyo" : "toapis",
				expires
					? [
							receipt("poyo", 1, {
								expires_at: new Date(start + 5000).toISOString(),
							}),
							receipt("poyo", 2),
						]
					: [
							{
								status: 403,
								body: {
									success: false,
									error: { code: "access_denied", message: `Refused ${fixtureKey}` },
								},
								headers: { "x-request-id": "fixture-refusal" },
							},
						],
				{
					files: expires ? 2 : 1,
					dns: async (clock) => {
						clock.now += 1000;
						return "93.184.216.34";
					},
					onPost(n, clock) {
						clock.now += expires && n === 2 ? 10_000 : 1000;
					},
					onRecord(event, clock) {
						loggedAt = clock.now + delay;
						diagnostics.record(event);
					},
				},
			);
			expect(run.posts).toHaveLength(expires ? 2 : 1);
			expect(run.edits).toBe(0);
			await diagnostics.flush();

			const log = (report?: string) =>
				readLog(diagnostics, new URLSearchParams({ job: jobId, ...(report && { report }) }));
			const page = await log();
			const terminal = page.events[0];
			const success = page.events.find(
				(event) => event.type === "upload.succeeded" && event.detail.position === 1,
			);
			const handoff = run.posts[0].at;
			const result = expires ? success : terminal;
			expect(result).toMatchObject({
				at: new Date(handoff + 1000 + delay).toISOString(),
				detail: { requestStartedAt: handoff },
			});
			expect(
				page.events.find((event) => event.type === "upload.started" && event.detail.position === 1),
			).toMatchObject({ detail: { requestStartedAt: handoff } });
			if (expires) {
				expect(terminal.detail.requestStartedAt).toBeUndefined();
				expect(terminal.http).toBeNull();
			}

			const actual = new Date(handoff).toISOString();
			for (const selector of ["latest", page.reportIds[terminal.id]]) {
				const { report } = await log(selector);
				if (!report || typeof report === "string") throw new Error("Missing report");
				expect(report.text).toContain(`Started: ${actual} · Last attempt: ${actual}`);
				expect(report.text).toContain(`Last HTTP status: ${expires ? 200 : 403}`);
				expect(report.text).toContain("Timeout: not reported");
				expect(report.text).toContain(`Siluet reason: ${expires ? "expired" : "authorization"}`);
				expect(report.text).toContain(
					expires
						? "Provider text withheld."
						: "Provider request ID (x-request-id): fixture-refusal",
				);
				for (const secret of [fixtureKey, "private-signature", "files.example.org", "hidden-1"])
					expect(report.text).not.toContain(secret);
			}
		} finally {
			await diagnostics.close();
			await rm(directory, { recursive: true, force: true });
		}
	},
);
