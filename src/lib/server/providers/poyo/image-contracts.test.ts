import { expect, test } from "bun:test";
import { poyoQueueRows as queueRows } from "../../../shared/media-catalog/image-queue";
import { imageContract } from "./image-contracts";

test("each shipped image row's contract digest resolves on the server, and only there", () => {
	// 68 with G5 translation.
	expect(queueRows).toHaveLength(68);
	for (const row of queueRows) {
		expect(row).not.toHaveProperty("contract");
		expect(imageContract(row.key)).toMatch(/^[0-9a-f]{64}$/);
	}
	const digests = new Set(queueRows.map((row) => imageContract(row.key)));
	expect(digests.size).toBe(queueRows.length);
	expect(imageContract({ ...queueRows[0].key, model: "no-such-model" })).toBeUndefined();
});
