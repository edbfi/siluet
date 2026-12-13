import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "@playwright/test";
import { sql } from "drizzle-orm";
import { openInstallation } from "../../src/lib/server/db/installation";
import type { Activity } from "../../src/lib/shared/activity/activity";
import { referencePng } from "../fixtures/reference-image";
import { withEditStudio } from "./edit-studio-fixture";
import { test } from "./studio-test";

test("Jobs keeps grouped history, member links and shared copies reachable at 320px", async ({
	page,
	request,
}) => {
	await withEditStudio(page, "poyo", "completed", async ({ origin, restart }) => {
		await restart(async (directory) => {
			const db = await openInstallation(directory);
			const now = Date.now();
			const quote = '{"status":"unknown","reason":"missing-feed"}';
			try {
				await db.use(async (tx) => {
					for (let position = 1; position <= 21; position++) {
						const id = `member-${position}`;
						await tx.run(sql`INSERT INTO image_job(id,binding,provider,revision,quote,state,model,created_at,file_phase,file_owner,file_references,task_id,phase_changed_at)
							VALUES(${id},'private','poyo',1,${quote},${position === 21 ? "failed" : "completed"},'seedream-5.5',${now - 1000},'edit-recorded','runtime',1,${id},${now - 200})`);
						await tx.run(sql`INSERT INTO draft_member(job_id,batch_id,position,owner,live,handoff_at)
							VALUES(${id},'draft',${position},'runtime',0,${now - 700})`);
						if (position === 1)
							await tx.run(sql`INSERT INTO draft_copy(batch_id,file,copy,reserved_by,granted_to,granted_at,outcome,attempts,first_try_at,settled_at,sequence)
							VALUES('draft',1,1,${id},${id},${now - 900},'stored',1,${now - 890},${now - 750},1)`);
						await tx.run(
							sql`INSERT INTO draft_slot(batch_id,member,position,file,copy,authorized) VALUES('draft',${position},1,1,1,${Number(position === 1)})`,
						);
						if (position > 5) continue;
						const digest = createHash("sha256").update(referencePng).digest("hex");
						await tx.run(sql`INSERT INTO gallery_image(job_id,state,mime,width,height,size,digest,saved_at)
							VALUES(${id},'saved','image/png',1,1,${referencePng.length},${digest},${now - 100})`);
						const name = `gallery-${createHash("sha256").update(id).digest("hex")}`;
						await writeFile(join(directory, name), referencePng, { mode: 0o600 });
					}
				});
			} finally {
				await db.close();
			}
		});
		for (const path of ["jobs/member-1", "jobs/batch/draft"]) {
			const denied = await request.get(`${origin}/${path}/__data.json`);
			expect(denied.status()).toBe(401);
			expect(denied.headers()["cache-control"]).toBe("private, no-store");
		}
		const activity: Activity = {
			items: [
				{
					job: "member-1",
					name: "Seedream 5.5",
					batch: "draft",
					href: "/jobs/batch/draft",
					provider: "poyo",
					kind: "image",
					since: 1,
					phase: "uploading",
					file: 1,
					copy: 1,
					files: 1,
					position: 1,
					attempt: 1,
					sent: 50,
					total: 100,
					wait: null,
					waitUntil: null,
					ahead: null,
					confirming: false,
					counts: { tracking: 1, queued: 1, saving: 0, uploading: 0, submitting: 0 },
					members: [
						{ job: "member-1", since: 1, position: 1, phase: "tracking", progress: 71 },
						{ job: "member-2", since: 1, position: 2, phase: "queued" },
					],
				},
			],
			recent: [],
			overflow: 0,
		};
		await page.route(`${origin}/activity`, (route) => route.fulfill({ json: activity }));
		await page.setViewportSize({ width: 1280, height: 900 });
		await page.emulateMedia({ colorScheme: "light" });
		const originals: string[] = [];
		page.on("request", (req) => {
			if (new URL(req.url()).pathname.endsWith("/media")) originals.push(req.url());
		});
		await page.goto(`${origin}/jobs`);
		const main = page.getByRole("main");
		const strip = page.getByRole("region", { name: "Activity" });
		await expect(strip.getByRole("progressbar")).toHaveCount(2);
		await expect(strip.getByRole("progressbar").nth(1)).toHaveAttribute("aria-valuenow", "71");
		await expect(main.getByRole("article")).toHaveCount(1);
		await expect(main.locator("img")).toHaveCount(4);
		await expect(main.locator("img").first()).toHaveAttribute("src", /^blob:/);
		await expect(main.locator("img").first()).toHaveCSS("width", "48px");
		expect(originals).toEqual([]);
		await expect(main.getByRole("link", { name: /21 jobs/ })).toHaveAttribute(
			"href",
			"/jobs/batch/draft",
		);
		await main.getByRole("link", { name: "Needs attention" }).press("Enter");
		await expect(main.getByRole("link", { name: "Needs attention" })).toHaveAttribute(
			"aria-current",
			"true",
		);
		await expect(main.getByRole("article")).toContainText("5 saved");
		await strip.getByRole("link", { name: /Seedream/ }).press("Enter");
		await expect(page).toHaveURL(`${origin}/jobs/batch/draft`);
		await expect(main.getByRole("article")).toHaveCount(20);
		await page.setViewportSize({ width: 320, height: 800 });
		await page.emulateMedia({ colorScheme: "dark" });
		await main.getByRole("link", { name: "Next jobs" }).press("Enter");
		await expect(main.getByRole("article")).toHaveCount(1);
		await main.getByRole("link", { name: /Job 21 · Seedream/ }).press("Enter");
		await expect(page).toHaveURL(`${origin}/jobs/member-21`);
		await main.getByRole("link", { name: "Previous job" }).press("Enter");
		await expect(page).toHaveURL(`${origin}/jobs/member-20`);
		await expect(main.getByRole("link", { name: "Next job" })).toHaveAttribute(
			"href",
			"/jobs/member-21",
		);
		await main.getByRole("link", { name: /Shared attempts/ }).press("Enter");
		const copy = main.locator('[id="copy-1.1"]');
		await expect(copy).toContainText("Assigned to 21, used by 21");
		await copy.getByRole("link", { name: "More assignments" }).press("Enter");
		await expect(copy.getByRole("link", { name: "Job 21 · used" })).toHaveAttribute(
			"href",
			"/jobs/member-21",
		);
		expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
	});
});
