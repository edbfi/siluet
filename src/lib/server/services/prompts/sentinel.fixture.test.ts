import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmod, mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { createOwnerDirectory } from "../../../../../tests/fixtures/owner-directory";
import { type Installation, openInstallation } from "../../db/installation";
import { type SentinelPrompts, sentinelPrompts } from "./sentinel.fixture";

let directory: string;
let installation: Installation;
let sentinel: SentinelPrompts;

beforeEach(async () => {
	directory = await createOwnerDirectory();
	installation = await openInstallation(directory);
	sentinel = sentinelPrompts(installation);
});
afterEach(async () => {
	await sentinel.close();
	await installation.close();
	await chmod(join(directory, "sealed"), 0o700).catch(() => {});
	await rm(directory, { recursive: true, force: true });
});

test("the raw-byte scan tolerates only an absent folder, and fails on a folder it cannot read", async () => {
	await sentinel.expectNone(["marker"], [join(directory, "absent")]);
	await mkdir(join(directory, "sealed"), { mode: 0o700 });
	await chmod(join(directory, "sealed"), 0o000);
	await expect(sentinel.expectNone(["marker"])).rejects.toMatchObject({ code: "EACCES" });
});
