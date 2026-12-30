import { expect, test } from "bun:test";
import { createUploadProgress } from "./upload-progress";

test("progress follows the latest attempt and never passes the file's size", () => {
	const progress = createUploadProgress();
	expect(progress.read("a")).toBeNull();
	const first = progress.start("a", 100);
	first(40);
	expect(progress.read("a")).toEqual({ sent: 40, total: 100 });
	const second = progress.start("a", 100);
	first(90);
	expect(progress.read("a")).toEqual({ sent: 0, total: 100 });
	second(130);
	expect(progress.read("a")).toEqual({ sent: 100, total: 100 });
	progress.clear("a");
	expect(progress.read("a")).toBeNull();
});
