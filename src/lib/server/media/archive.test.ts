import { expect, test } from "bun:test";
import { openArchive, withOwnNames } from "./archive";

const namesOf = (...names: string[]) =>
	withOwnNames(names.map((name, n) => ({ id: `${n}`, name, size: 0, savedAt: 0 }))).map(
		({ name }) => name,
	);

test("a long name keeps its job, position, number and extension, and an odd one can be unpacked", () => {
	const long = `2026-12-31 ${"海".repeat(80)} 0123456789ab 12.png`;
	const [first = "", second = ""] = namesOf(long, long);
	expect(first).toMatch(/^2026-12-31 海+ 0123456789ab 12\.png$/);
	expect(second).toMatch(/^2026-12-31 海+ 0123456789ab 12 \(2\)\.png$/);
	for (const name of [first, second]) {
		expect(Buffer.byteLength(name)).toBeLessThanOrEqual(255);
		expect(Buffer.byteLength(name)).toBeGreaterThan(250);
	}
	expect(namesOf("", "..", "../a/b\n.png", "\ud800.png", "É.png", "e\u0301.png")).toEqual([
		"file",
		"file (2)",
		"..-a-b-.png",
		"\ufffd.png",
		"É.png",
		"e\u0301 (2).png",
	]);
});

test("no file stays open or is opened once the archive is closed", async () => {
	const opened: string[] = [];
	let closed = 0;
	const answer = Promise.withResolvers<void>();
	const files = ["a", "b"].map((id) => ({ id, name: id, size: 1, savedAt: Date.now() }));
	const archive = openArchive(files, "all.zip", async (id) => {
		opened.push(id);
		await answer.promise;
		const close = async () => void closed++;
		return { name: id, type: "", size: 1, handle: { read: async () => ({ bytesRead: 1 }), close } };
	});
	const reading = archive.handle.read(new Uint8Array(9), 0, 9, 0).catch(() => {});
	while (!opened.length) await Bun.sleep(1);
	await archive.handle.close();
	answer.resolve();
	await reading;
	while (!closed) await Bun.sleep(1);
	await Bun.sleep(5);
	expect({ opened, closed }).toEqual({ opened: ["a"], closed: 1 });
});
