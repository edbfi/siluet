import { expect, test } from "bun:test";
import { createReferenceDraft, restoredRatioSource } from "./composer-draft.ts";

test("a remembered draft keeps its ratio source; one remembered without it counts as chosen (G15)", () => {
	const draft = {
		model: "z-image" as const,
		request: { operation: "generate", prompt: "", references: [] } as never,
		privateName: "",
	};
	expect(restoredRatioSource({})).toBe("default");
	expect(restoredRatioSource({ draft, ratioSource: "matched" })).toBe("matched");
	expect(restoredRatioSource({ draft })).toBe("chosen");
	expect(createReferenceDraft().slots).toHaveLength(1);
});
