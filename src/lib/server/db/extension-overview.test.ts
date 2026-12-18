import { expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { createOwnerDirectory } from "../../../../tests/fixtures/owner-directory";
import { createHistoryReader } from "../services/jobs/history-reader";
import { activityRows } from "./activity-store";
import { openExtensionFixture } from "./extension-trial.fixture";
import { openRuntimeInstallation } from "./runtime-installation";

const credential = sql`UPDATE provider_credential SET revision=1,ciphertext='fixture',verified_at=1,seedream=0 WHERE provider='toapis'`;
const readable = async () => () => true;

test("Jobs filters, phases and Activity follow the installation across trial reopens", async () => {
	const directory = await createOwnerDirectory();
	let db = await openExtensionFixture(directory);
	try {
		await db.use(async (tx) => {
			await tx.run(credential);
			// Each trial retains only one marker. The submission has no time-based refresh.
			await tx.run(sql`INSERT INTO image_job(id,binding,operation,contract,provider,revision,quote,state,model,created_at,video_terms,task_id,submission_recorded_at,save_due)
				VALUES ('send','private','video-extension',NULL,'toapis',1,'{}','submitting','seedance-2-5',10,'{}',NULL,NULL,NULL),
				('check','extension-mp4-v1:damaged',NULL,NULL,'toapis',1,'{}','running','seedance-2-5',10,'{}','task',20,NULL),
				('save','private',NULL,'{"revision":"m8a-v1"}','toapis',1,'{}','completed','seedance-2-5-flash',10,'{}','done',20,30),
				('ordinary','private',NULL,NULL,'toapis',1,'{}','submitting','seedance-2-5',10,'{}',NULL,NULL,NULL)`);
			await tx.run(sql`UPDATE image_job SET expires_at=4000 WHERE id='save'`);
			await tx.run(
				sql`INSERT INTO draft_member(job_id,batch_id,position,owner) VALUES ('send','draft',1,'fixture')`,
			);
		});
		async function check(enabled: boolean) {
			const history = createHistoryReader(db, readable, () => 1000);
			const active = await history.overview({ filter: "active" });
			const attention = await history.overview({ filter: "attention" });
			const activity = await activityRows(db, 1000, 1000, 20, readable);
			expect(active.total).toBe(enabled ? 4 : 1);
			expect(active.items.map(({ id }) => id)).toEqual(
				enabled ? ["check", "draft", "ordinary", "save"] : ["ordinary"],
			);
			expect(attention.total).toBe(enabled ? 0 : 3);
			expect(attention.items.map(({ counts }) => counts.paused)).toEqual(enabled ? [] : [1, 1, 1]);
			if (!enabled)
				expect(attention.items.find(({ id }) => id === "save")?.pausedSaveExpiresAt).toBe(4000);
			expect(activity.total).toBe(active.total);
			expect(activity.items.map(({ id }) => id).sort()).toEqual(
				enabled ? ["check", "ordinary", "save", "send"] : ["ordinary"],
			);
			expect((await history.detail("check"))?.job.tracking).toBe(enabled ? "automatic" : "paused");
			expect((await history.detail("save"))?.job.library).toBe(enabled ? "waiting" : "paused");
		}
		await check(true);
		// Older fixture builds cached active submissions without a refresh date.
		await db.use((tx) => tx.run(sql`UPDATE draft_overview SET refresh=NULL WHERE id='draft'`));
		await db.close();
		db = await openRuntimeInstallation(directory);
		await check(false);
		await db.close();
		db = await openExtensionFixture(directory);
		await check(true);
	} finally {
		await db.close();
		await rm(directory, { recursive: true, force: true });
	}
});

test("an independent Wan profile with a damaged binding allows status checks only", async () => {
	const directory = await createOwnerDirectory();
	const db = await openRuntimeInstallation(directory);
	try {
		const id = "aaaaaaaa-aaaa-6aaa-8aaa-aaaaaaaaaaaa";
		const terms =
			'{"wanStatus":{"version":"toapis-wan26-uncorrelated-v1","operation":"text-to-video","revision":1,"audio":false}}';
		await db.use(async (tx) => {
			await tx.run(credential);
			await tx.run(sql`INSERT INTO image_job(id,binding,operation,provider,revision,quote,state,model,created_at,video_terms,task_id,submission_recorded_at)
				VALUES (${id},'extension-mp4-v1:damaged','text-to-video','toapis',1,'{}','running','wan2.6',10,${terms},'task',20)`);
		});
		const history = createHistoryReader(db, readable, () => 1000);
		const active = () => history.overview({ filter: "active" });
		const activity = () => activityRows(db, 1000, 1000, 20, readable);
		expect((await active()).total).toBe(1);
		expect((await activity()).total).toBe(1);
		expect((await history.detail(id))?.job).toMatchObject({
			tracking: "automatic",
			canRefresh: true,
		});
		await db.use((tx) => tx.run(sql`UPDATE image_job SET state='completed',save_due=30`));
		expect((await active()).total).toBe(0);
		expect((await activity()).total).toBe(0);
		expect((await history.overview({ filter: "attention" })).total).toBe(1);
		expect((await history.detail(id))?.job).toMatchObject({
			library: "paused",
			canRefresh: true,
			retryable: false,
		});
	} finally {
		await db.close();
		await rm(directory, { recursive: true, force: true });
	}
});
