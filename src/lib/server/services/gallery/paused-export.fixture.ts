import { expect, spyOn } from "bun:test";
import * as fs from "node:fs/promises";

/** Pause the first exclusive open after export and writer reservations are visible. */
export async function pausedExport(start: () => Promise<unknown>, run: () => Promise<void>) {
	const opened = Promise.withResolvers<void>();
	const resume = Promise.withResolvers<void>();
	const openFile = fs.open;
	using _open = spyOn(fs, "open").mockImplementation(async (path, ...args) => {
		const file = await openFile(path, ...args);
		if (String(path).includes("/exports/.siluet-") && args[0] === "wx") {
			opened.resolve();
			await resume.promise;
		}
		return file;
	});
	const result = start();
	try {
		await Promise.race([
			opened.promise,
			result.then(() => {
				throw new Error("No copy opened");
			}),
		]);
		_open.mockRestore();
		await run();
	} finally {
		resume.resolve();
		expect(await result).toHaveProperty("path");
	}
}
