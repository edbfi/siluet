import { expect, test } from "bun:test";
import { providerStore } from "../../db/provider-store";
import { completedNano } from "../queue/nano-continuation.fixture";
import { nanoPrefill } from "./nano-prefill";

test("Continue validates the local target before reading options and never copies conversation text", async () => {
	const { h, parent } = await completedNano();
	try {
		const query = new URLSearchParams({ continue: parent });
		let reads = 0;
		const saved = {
			claimId: parent,
			studio: "image" as const,
			savedAt: h.clock(),
			prompt: "private prompt",
			draft: JSON.stringify({
				v: 1,
				provider: "toapis",
				operation: "text-to-image",
				model: "gemini-nano-banana-2.1-official",
				options: { size: "3:2", "metadata.resolution": "2K", "metadata.grounding": "web" },
				text: { "metadata.systemInstruction": "private instructions" },
			}),
		};
		let enabled = true;
		const studio = {
			jobs: { nanoTarget: h.nanoTarget },
			prompts: {
				prefill: async () => {
					reads++;
					return { revision: 3, state: "available" as const, value: enabled ? saved : null };
				},
			},
		};
		for (const suffix of ["&from=x", "&slot=1", `&continue=${parent}`]) {
			expect(await nanoPrefill(studio, new URLSearchParams(query + suffix))).not.toHaveProperty(
				"composer",
			);
		}
		expect(reads).toBe(0);
		const filled = await nanoPrefill(studio, query);
		expect(filled).toMatchObject({
			revision: 3,
			composer: {
				request: {
					continues: parent,
					prompt: "",
					options: { size: "3:2", "metadata.resolution": "2K", "metadata.grounding": "none" },
				},
			},
		});
		expect(JSON.stringify(filled)).not.toMatch(/private |tsk_img_kite/);
		enabled = false;
		await h.restart();
		const blank = await nanoPrefill(studio, query);
		if (!("composer" in blank) || blank.composer.model !== "derived")
			throw Error("Missing blank continuation");
		expect(blank.composer.request.options).not.toHaveProperty("size");
		expect(blank.composer.request.options["metadata.resolution"]).toBeUndefined();
		expect(blank.composer.request.continues).toBe(parent);
		await providerStore(h.db).save("toapis", "replacement", h.clock(), false, 1);
		expect(await nanoPrefill(studio, query)).not.toHaveProperty("composer");
		expect(reads).toBe(2);
		expect(h.posts).toHaveLength(1);
	} finally {
		await h.close();
	}
});
