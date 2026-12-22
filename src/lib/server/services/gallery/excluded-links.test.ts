// Jobs excludes an address that led to one of the job's own inputs. Save and Retry download answer
// to the same record, by the operation's own comparison. All provider replies are fixtures.
import { describe, expect, test } from "bun:test";
import {
	type GuardedOperation,
	gone,
	guardedJob,
	guardedOperations,
	input,
	mp4,
	redirect,
	textOperations,
} from "./excluded-links.fixture";

type Guarded = Awaited<ReturnType<typeof guardedJob>>;
const operations = (Object.keys(guardedOperations) as GuardedOperation[]).filter(
	(name) => !name.endsWith("text") && !name.includes("Mini") && name !== "ToAPIs edit",
);
const withBackup = operations.slice(0, 2);
const first = "https://cdn.example.net/r.mp4?sig=1";
const other = "https://cdn.example.net/other.mp4?sig=1";
const backup = "https://backup.example.net/b.mp4?sig=1";
const ended = {
	library: "failed",
	retryable: true,
	message: "No usable video result was available. Check provider history or Retry download.",
} as const;

const closed = {
	library: "unsupported",
	retryable: false,
	message: "The provider did not return a video result Gallery can save. Check provider history.",
} as const;

const uncheckable =
	"Siluet can no longer check this job’s links against your inputs, so it can’t save this video. Check provider history.";
const unverified = { library: "unsupported", retryable: false, message: uncheckable } as const;
/** Cleanup closed the links after Save had already failed. */
const cleaned = { ...unverified, library: "failed" } as const;

describe.each(operations)("%s", (operation) => {
	test("a result link that led to an input stays closed to Retry download", async () => {
		await using job = await guardedJob(operation);
		job.serve({ url: first }, () => redirect(input));
		await job.refresh();
		const { billing } = await job.state();
		expect(await job.state()).toMatchObject(ended);
		expect(job.transfers).toEqual([first]);
		expect((await job.row())?.save_tries).toBe(0);
		expect(await job.shown()).toBeNull();

		// The same address now serves a file. Neither Refresh nor a restart reopens it.
		job.serve({ url: first }, mp4);
		await job.refresh("status");
		expect(await job.state()).toEqual({ ...ended, billing });
		await job.restart();
		expect(await job.state()).toEqual({ ...ended, billing });
		expect(await job.retry()).toBe(true);
		expect(await job.state()).toEqual({ ...ended, billing });
		expect(job.transfers).toEqual([]);
		expect((await job.row())?.save_tries).toBe(0);
		expect(await job.shown()).toBeNull();
		expect(await job.saved()).toBe(false);

		// Another link leads through it, then a distinct one does not.
		job.serve({ url: other }, (url) => (url === other ? redirect(`${first}#later`) : mp4()));
		expect(await job.retry()).toBe(true);
		expect(job.transfers).toEqual([other]);
		expect(await job.state()).toMatchObject(ended);
		job.serve({ url: `${first}&v=2` }, mp4);
		expect(await job.retry()).toBe(true);
		expect(job.transfers).toEqual([`${first}&v=2`]);
		expect(await job.shown()).toBe(`${first}&v=2`);
		expect((await job.state()).library).toBe("saved");
	});

	test("a job closed because its exclusion could not be recorded saves nothing more", async () => {
		await using job = await guardedJob(operation);
		job.serve({ url: first }, async () => {
			await job.run(
				"CREATE TRIGGER refuse BEFORE UPDATE ON job_result_window BEGIN SELECT RAISE(ABORT,'refused'); END",
			);
			return redirect(input);
		});
		await job.refresh();
		await job.run("DROP TRIGGER refuse");
		expect(await job.state()).toMatchObject(closed);
		job.serve({ url: first }, mp4);
		await job.restart();
		await job.refresh("status");
		expect(await job.retry()).toBe(false);
		expect(await job.state()).toMatchObject(closed);
		expect(job.transfers).toEqual([]);
		expect(await job.saved()).toBe(false);
	});

	test("the reason for a redirect is used once", async () => {
		await using job = await guardedJob(operation);
		job.serve({ url: first }, async () => {
			await job.run(
				"CREATE TRIGGER refuse BEFORE UPDATE ON job_result_window BEGIN SELECT RAISE(ABORT,'refused'); END",
			);
			return redirect(input);
		});
		await job.refresh();
		expect(await job.state()).toMatchObject(closed);
		// A later try did not see the redirect, only that the links are closed.
		await job.run("UPDATE image_job SET save_hold=NULL, save_outcome=NULL, save_due=1");
		job.serve({ url: first }, mp4);
		await job.nextTry();
		expect(job.transfers).toEqual([]);
		expect(await job.state()).toMatchObject(unverified);
	});

	test.each([
		["still cannot be", true],
		["can be again", false],
	])(
		"an exclusion only this session knows ends Save when storage %s written",
		async (_, refused) => {
			await using job = await guardedJob(operation, [60_000, 60_000]);
			job.serve({ url: first }, async () => {
				await job.refuseWrites();
				return redirect(input);
			});
			await job.refresh();
			expect(job.transfers).toEqual([first]);
			// The redirector now serves a file.
			job.serve({ url: first }, mp4);
			if (!refused) await job.allowWrites();
			await job.nextTry();
			expect(job.transfers).toEqual([]);
			expect(await job.state()).toMatchObject(closed);
			if (refused) await job.allowWrites();
			await job.restart();
			expect(await job.state()).toMatchObject(closed);
			expect(await job.saved()).toBe(false);
			// Storing the closure before Save ends keeps Jobs closed as well.
			if (!refused) expect(await job.shown()).toBeNull();
		},
	);

	test("a replaced key or paused reads explain why Retry download is unavailable", async () => {
		await using job = await guardedJob(operation);
		job.serve({ url: first }, () => redirect(input));
		await job.refresh();
		expect(await job.state()).toMatchObject(ended);
		await job.run("UPDATE image_job SET pause_reason='authorization'");
		expect(await job.state()).toMatchObject({
			library: "failed",
			retryable: false,
			message:
				"The provider denied access to this task. Check the original API key and its permissions.",
		});
		await job.run("UPDATE image_job SET pause_reason=NULL");
		expect(await job.replaceCredential()).toBe(true);
		expect(await job.state()).toMatchObject({
			library: "failed",
			retryable: false,
			message: "Status and downloads of unsaved results require the original API key for this job.",
		});
	});

	test("the reason survives when the last try cannot store its exclusion", async () => {
		await using job = await guardedJob(operation);
		let tries = 0;
		job.serve({ url: first }, async () => {
			if (++tries < 3) return gone();
			await job.refuseWrites();
			return redirect(input);
		});
		await job.refresh();
		expect(tries).toBe(3);
		expect(await job.state()).toMatchObject({ library: "failed", message: ended.message });
		await job.allowWrites();
	});

	test("a stored exclusion holds for the startup read and a paused Save", async () => {
		await using job = await guardedJob(operation, [60_000, 60_000]);
		job.serve({ url: first }, () => redirect(input));
		await job.refresh();
		// The Save is pending again, as after a crash.
		await job.run("UPDATE image_job SET save_hold=NULL, save_outcome=NULL, save_due=1");
		job.serve({ url: first }, mp4);
		await job.restart();
		await job.nextTry();
		expect(job.transfers).toEqual([]);
		expect(await job.state()).toMatchObject(ended);

		await job.run(
			"UPDATE image_job SET save_hold=NULL, save_outcome=NULL, save_due=1, pause_reason='authorization'",
		);
		await job.restart();
		expect((await job.state()).library).toBe("paused");
		await job.resumePaused();
		expect(job.transfers).toEqual([]);
		expect(await job.state()).toMatchObject(ended);
	});

	test("a missing installation key delays Save, and a changed one never opens the links", async () => {
		await using job = await guardedJob(operation, [60_000, 60_000]);
		job.serve({ url: first }, gone);
		await job.refresh();
		job.serve({ url: first }, mp4);
		const restoreKey = await job.loseKey();
		await job.nextTry();
		expect(job.transfers).toEqual([]);
		expect((await job.state()).library).toBe("needs-key");
		expect(await job.retry()).toBe(false);
		await restoreKey();
		await job.nextTry();
		expect(job.transfers).toEqual([first]);
		expect((await job.state()).library).toBe("saved");

		await using changed = await guardedJob(operation);
		changed.serve({ url: first }, () => redirect(input));
		await changed.refresh();
		await changed.changeKey();
		changed.serve({ url: first }, mp4);
		expect(await changed.retry()).toBe(false);
		await changed.restart();
		expect(await changed.retry()).toBe(false);
		expect(changed.transfers).toEqual([]);
		expect(await changed.saved()).toBe(false);
	});

	test("a key lost during a download costs one try, not the Save", async () => {
		await using job = await guardedJob(operation, [60_000, 60_000]);
		job.serve({ url: first }, gone);
		await job.refresh();
		job.serve({ url: first }, mp4);
		let restoreKey = async () => {};
		await job.changeDuringTry(async () => {
			restoreKey = await job.loseKey();
		});
		expect(job.transfers).toEqual([]);
		expect((await job.row())?.save_hold).toBeNull();
		await restoreKey();
		await job.nextTry();
		expect(job.transfers).toEqual([first]);
		expect((await job.state()).library).toBe("saved");
	});

	test("a completed job without a history saves until a status read closes it", async () => {
		for (const read of [false, true]) {
			await using job = await guardedJob(operation, [60_000, 60_000]);
			job.serve({ url: first }, gone);
			await job.refresh();
			// Outside Siluet only: cleanup never removes one without closing the job if it must.
			await job.run("DELETE FROM job_result_link");
			await job.run("DELETE FROM job_result_window");
			job.serve({ url: first }, mp4);
			if (read) await job.refresh("status");
			await job.nextTry();
			expect(job.transfers).toEqual(read ? [] : [first]);
			expect(await job.state()).toMatchObject(read ? unverified : { library: "saved" });
		}
	});

	test("Save still works when the first link write failed", async () => {
		await using job = await guardedJob(operation, [60_000, 60_000]);
		await job.run(
			"CREATE TRIGGER refuse BEFORE INSERT ON job_result_window BEGIN SELECT RAISE(ABORT,'refused'); END",
		);
		job.serve({ url: first }, gone);
		await job.refresh();
		job.serve({ url: first }, mp4);
		await job.nextTry();
		expect(job.transfers).toEqual([first]);
		expect((await job.state()).library).toBe("saved");
	});
});

// HappyWan originals keep their own Retry rules and refuse it once their links expire.
describe.each(operations.filter((name) => !name.includes("HappyWan")))(
	"%s after its links expire",
	(operation) => {
		test("a job that never had an exclusion is still saved after each expiry and cleanup", async () => {
			await using job = await guardedJob(operation);
			job.serve({ url: first }, gone);
			await job.refresh();
			for (const cycle of [2, 3]) {
				await job.sweep();
				expect(await job.windows()).toBe(0);
				job.serve({ url: `${first}&v=${cycle}` }, gone);
				await job.refresh();
				expect(await job.retry()).toBe(true);
				expect(job.transfers).toEqual(Array(3).fill(`${first}&v=${cycle}`));
				expect(await job.state()).toMatchObject({ library: "failed", message: null });
			}
			await job.sweep();
			await job.restart();
			job.serve({ url: `${first}&v=4` }, mp4);
			await job.refresh();
			expect(await job.retry()).toBe(true);
			expect((await job.state()).library).toBe("saved");
		});

		test.each([
			["an exclusion", async (_: Guarded) => {}],
			[
				"a history it cannot read",
				(job: Guarded) => job.run("UPDATE job_result_window SET history='{\"entries\":[]}'"),
			],
		])("cleanup keeps a job closed that held %s", async (_, change) => {
			await using job = await guardedJob(operation);
			job.serve({ url: first }, () => redirect(input));
			await job.refresh();
			await change(job);
			await job.sweep();
			expect(await job.windows()).toBe(0);
			await job.restart();
			job.serve({ url: first }, mp4);
			await job.refresh();
			expect(await job.shown()).toBeNull();
			expect(await job.state()).toMatchObject(cleaned);
			expect(await job.retry()).toBe(false);
			expect(job.transfers).toEqual([]);
			expect(await job.state()).toMatchObject(cleaned);
			expect(await job.saved()).toBe(false);
		});

		test("a paused Save with closed links offers no Retry download", async () => {
			await using job = await guardedJob(operation, [60_000, 60_000]);
			job.serve({ url: first }, () => redirect(input));
			await job.refresh();
			await job.run(
				"UPDATE image_job SET save_hold=NULL, save_outcome=NULL, save_due=1, expires_at=NULL, pause_reason='authorization'",
			);
			expect(await job.state()).toMatchObject({ library: "paused", retryable: true });
			await job.run("UPDATE image_job SET link_expires_at=0");
			expect(await job.state()).toMatchObject({
				library: "paused",
				retryable: false,
				message: uncheckable,
			});
			expect(await job.resumePaused()).toBe(false);
			expect(job.transfers).toEqual([first]);
		});

		test("cleanup of a closed cutoff keeps the job closed", async () => {
			await using job = await guardedJob(operation, [60_000, 60_000]);
			const refusals = {
				refuse_window: "ON job_result_window",
				refuse_job: "OF link_expires_at ON image_job",
			};
			job.serve({ url: first }, async () => {
				for (const [name, when] of Object.entries(refusals))
					await job.run(
						`CREATE TRIGGER ${name} BEFORE UPDATE ${when} BEGIN SELECT RAISE(ABORT,'refused'); END`,
					);
				return redirect(input);
			});
			await job.refresh();
			for (const name of Object.keys(refusals)) await job.run(`DROP TRIGGER ${name}`);
			// Leave Retry download open, as a job from before this rule could be.
			await job.run("UPDATE image_job SET save_hold='failed', save_outcome=NULL");
			await job.sweep();
			await job.restart();
			job.serve({ url: first }, mp4);
			await job.refresh();
			expect(await job.retry()).toBe(false);
			expect(job.transfers).toEqual([]);
			expect(await job.state()).toMatchObject(cleaned);
		});

		test("an exclusion that cannot be stored after expiry is closed by the next cleanup", async () => {
			await using job = await guardedJob(operation, [60_000, 60_000]);
			job.serve({ url: first }, gone);
			await job.refresh();
			for (let i = 0; i < 2; i++) await job.nextTry();
			await job.sweep();
			job.serve({ url: other }, async () => {
				await job.refuseWrites();
				return redirect(input);
			});
			await job.refresh();
			expect(await job.retry()).toBe(true);
			expect(job.transfers).toEqual([other]);
			await job.allowWrites();
			await job.cleanup();
			job.serve({ url: other }, mp4);
			await job.nextTry();
			expect(job.transfers).toEqual([]);
			expect(await job.state()).toMatchObject(closed);
			await job.restart();
			expect(await job.retry()).toBe(false);
			expect(await job.state()).toMatchObject(closed);
		});

		test("an exclusion that cannot be stored before expiry is closed by the cleanup after it", async () => {
			await using job = await guardedJob(operation);
			let tries = 0;
			job.serve({ url: first }, async () => {
				if (++tries < 3) return gone();
				await job.refuseWrites();
				return redirect(input);
			});
			await job.refresh();
			expect(tries).toBe(3);
			await job.allowWrites();
			await job.sweep();
			await job.restart();
			job.serve({ url: first }, mp4);
			await job.refresh();
			expect(await job.retry()).toBe(false);
			expect(job.transfers).toEqual([]);
			expect((await job.state()).retryable).toBe(false);
		});

		test("cleanup waits for the installation key before it judges a history", async () => {
			for (const damaged of [false, true]) {
				await using job = await guardedJob(operation);
				job.serve({ url: first }, gone);
				await job.refresh();
				if (damaged) await job.run("UPDATE job_result_window SET history='[ ]'");
				const restoreKey = await job.loseKey();
				await job.sweep();
				expect(await job.windows()).toBe(1);
				expect((await job.row())?.link_expires_at).not.toBe(0);
				expect(await job.links()).toBe(0);
				await restoreKey();
				await job.cleanup();
				expect(await job.windows()).toBe(0);
				job.serve({ url: other }, mp4);
				await job.refresh();
				expect(await job.retry()).toBe(!damaged);
				expect(await job.saved()).toBe(!damaged);
			}
		});

		test("a reason that ends Save outlasts the link's expiry", async () => {
			await using job = await guardedJob(operation);
			job.serve({ url: first }, async () => {
				await job.run(
					"CREATE TRIGGER refuse BEFORE UPDATE ON job_result_window BEGIN SELECT RAISE(ABORT,'refused'); END",
				);
				return redirect(input);
			});
			await job.refresh();
			await job.run("DROP TRIGGER refuse");
			await job.sweep();
			expect(await job.state()).toMatchObject(closed);
			await job.run(`UPDATE image_job SET save_outcome='{"reason":"unverified-link"}'`);
			expect(await job.state()).toMatchObject(unverified);
		});
	},
);

describe.each(withBackup)("%s backup", (operation) => {
	test("a backup that led to an input is left out while the primary is tried", async () => {
		await using job = await guardedJob(operation);
		const links = { url: first, fallback_url: backup };
		job.serve(links, (url) => (url === backup ? redirect(input) : gone()));
		await job.refresh();
		expect(job.transfers).toEqual([first, backup, first, first]);
		expect(await job.state()).toMatchObject(ended);
		expect(await job.shown("alternate")).toBeNull();

		job.serve(links, (url) => (url === backup ? mp4() : gone()));
		await job.refresh("status");
		await job.restart();
		expect(await job.retry()).toBe(true);
		expect(job.transfers).toEqual([first, first, first]);
		expect(await job.state()).toMatchObject(ended);
		expect(await job.shown("alternate")).toBeNull();

		// The backup address offered as the result is refused too.
		job.serve({ url: backup }, mp4);
		expect(await job.retry()).toBe(true);
		expect(job.transfers).toEqual([]);
		expect(await job.state()).toMatchObject(ended);

		job.serve(links, mp4);
		expect(await job.retry()).toBe(true);
		expect(job.transfers).toEqual([first]);
		expect((await job.state()).library).toBe("saved");
	});

	test.each([
		["removed", (job: Guarded) => job.remove()],
		["unavailable", (job: Guarded) => job.run("UPDATE gallery_image SET state='unavailable'")],
	] as const)(
		"cleanup that closed the links ends downloads of a file now %s",
		async (now, lose) => {
			await using job = await guardedJob(operation);
			let tries = 0;
			job.serve({ url: first, fallback_url: backup }, (url) =>
				url === backup ? redirect(input) : ++tries > 1 ? mp4() : gone(),
			);
			await job.refresh();
			await job.sweep();
			const { library, message } = await job.state();
			expect(library).toBe("saved");
			expect(message).not.toBe(uncheckable);
			await lose(job);
			job.serve({ url: other }, mp4);
			await job.refresh();
			expect(await job.state()).toMatchObject({
				library: now,
				retryable: false,
				message: uncheckable,
			});
			expect(await job.retry()).toBe(false);
			expect(job.transfers).toEqual([]);
		},
	);

	test("Download again keeps the exclusion after Remove", async () => {
		await using job = await guardedJob(operation);
		let down = true;
		job.serve({ url: first, fallback_url: backup }, (url) => {
			if (url === backup) return redirect(input);
			if (!down) return mp4();
			down = false;
			return gone();
		});
		await job.refresh();
		expect((await job.state()).library).toBe("saved");
		await job.remove();
		job.serve({ url: backup }, mp4);
		expect(await job.retry()).toBe(true);
		expect(job.transfers).toEqual([]);
		expect(await job.state()).toMatchObject(ended);
	});
});

// Nothing these send can come back as a result, so Save never needs the link store.
describe.each([...textOperations])("%s", (operation) => {
	test.each([
		["a damaged history", (job: Guarded) => job.run("UPDATE job_result_window SET history='[ ]'")],
		[
			"a closed history",
			(job: Guarded) => job.run("UPDATE job_result_window SET cutoff=0, history='[ ]'"),
		],
		["a lost history", (job: Guarded) => job.run("DELETE FROM job_result_window")],
	])("%s does not end Save or Retry download", async (_, damage) => {
		await using job = await guardedJob(operation, [60_000, 60_000]);
		job.serve({ url: first }, gone);
		await job.refresh();
		await damage(job);
		for (let i = 0; i < 2; i++) await job.nextTry();
		expect(job.transfers).toEqual([first, first, first]);
		expect(await job.state()).toMatchObject({ library: "failed", retryable: true, message: null });
		job.serve({ url: first }, mp4);
		expect(await job.retry()).toBe(true);
		expect((await job.state()).library).toBe("saved");
	});

	test("a key lost during a download does not cost a try", async () => {
		await using job = await guardedJob(operation, [60_000, 60_000]);
		job.serve({ url: first }, gone);
		await job.refresh();
		job.serve({ url: first }, mp4);
		await job.changeDuringTry(job.loseKey);
		expect(job.transfers).toEqual([first]);
		expect(await job.saved()).toBe(true);
	});
});
