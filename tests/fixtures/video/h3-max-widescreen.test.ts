import { expect, test } from "bun:test";
import { open } from "node:fs/promises";
import { widescreenTransferBytes, withWidescreenTransferFixture } from "./h3-max-widescreen";
import { topLevelBox } from "./mp4-boxes";

test("the 64 MiB fixture preserves its encoded MP4, followed by one free box", async () => {
	await withWidescreenTransferFixture(async (fixture) => {
		const file = await open(fixture.path, "r");
		try {
			const prefix = Buffer.alloc(fixture.encodedBytes + 8);
			const { bytesRead } = await file.read(prefix, 0, prefix.length, 0);
			expect(bytesRead).toBe(prefix.length);
			const encoded = prefix.subarray(0, fixture.encodedBytes);
			expect(new Bun.CryptoHasher("sha256").update(encoded).digest("hex")).toBe(
				"bf6ebb430b6dbb36bafe03d65fe5ff75489f42a2295cfd6bc98c20e4f27cfa53",
			);
			expect(topLevelBox(encoded, "moov").length).toBe(8957);
			expect(prefix.toString("ascii", fixture.encodedBytes + 4)).toBe("free");
			expect(prefix.readUInt32BE(fixture.encodedBytes)).toBe(
				widescreenTransferBytes - fixture.encodedBytes,
			);
			expect((await file.stat()).size).toBe(widescreenTransferBytes);
		} finally {
			await file.close();
		}
	});
});
