import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { password, type TestDoor, testDoor } from "../../../tests/fixtures/door";
import { finished, first } from "../../../tests/fixtures/jobs";
import { scriptedProvider, sketchRequest } from "../../../tests/fixtures/studio";

// `leak-scan.test.ts` runs this in a process of its own, with a temporary folder of its own. It uses a
// studio as an owner does, says "ready", and then goes on until it is killed or told to lock.

const [mode = "", directory = "", marker = ""] = process.argv.slice(2);
const ready = () => console.log("ready");

/** The same words in a database without a key, which sorts as Turso does by default. */
async function control() {
	const client = await connect(join(directory, "plain.db"));
	await client.exec("CREATE TABLE note (id INTEGER PRIMARY KEY, words TEXT)");
	const insert = await client.prepare("INSERT INTO note (words) VALUES (?)");
	for (let at = 0; at < 3000; at++) await insert.run(`${marker} ${"x".repeat(2000)} ${at % 97}`);
	ready();
	for (;;) await (await client.prepare("SELECT * FROM note ORDER BY words DESC")).all();
}

async function use(test: TestDoor) {
	const { door } = test;
	const { digest, loginId } = await door.claim(door.createClaimToken(), marker, password, "a");
	await test.saveRecoveryKey(digest);
	const studio = test.studio();
	await studio.providerKeys.connect(test.provider.driver, `key-${marker}`);
	await studio.preferences.set("savePrompts", true);
	for (const prompt of ["one", "two"]) {
		await first(studio.jobs.send(sketchRequest(studio, { prompt: `${marker} ${prompt}` })));
		await studio.settled();
	}
	test.provider.tasks.set("task-1", { state: "failed", message: `Not allowed: ${marker} one` });
	test.provider.tasks.set("task-2", finished([`https://files.example.com/${marker}.png`]));
	test.clock.now += 5000;
	await studio.settled();
	return loginId;
}

if (mode === "control") await control();
else {
	const provider = scriptedProvider();
	const test = await testDoor({ directory, provider, onLocked: () => process.exit(0) });
	const loginId = await use(test);
	ready();
	if (mode === "lock") await test.door.signOut("a", loginId);
	else
		for (let at = 0; ; at++) {
			// Enough rows that a sort would spill, while the log of recent changes grows.
			for (let row = 0; row < 40; row++)
				test.studio().diagnostics.record({
					level: "info",
					type: "scan",
					message: `${marker} ${at} ${row} ${"x".repeat(1500)}`,
				});
			await test.door.access?.username();
			for (const level of ["info", "warning"] as const)
				await test.studio().diagnostics.list({ level });
		}
}
