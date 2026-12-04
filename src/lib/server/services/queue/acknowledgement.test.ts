import { expect, test } from "bun:test";
import { d4Disclosure } from "../../../shared/media-catalog/filtering";
import { d4Blocked } from "./acknowledgement";

test("an open-absent row queues only with its own provider's disclosure bound", () => {
	const open = { d4: "open-absent" } as const;
	expect(d4Blocked(open, [d4Disclosure("poyo")], "poyo")).toBe(false);
	expect(d4Blocked(open, [d4Disclosure("toapis")], "toapis")).toBe(false);
	// Each provider's disclosure names that provider, so the other's never stands in for it.
	expect(d4Blocked(open, [d4Disclosure("poyo")], "toapis")).toBe(true);
	expect(d4Blocked(open, [d4Disclosure("toapis")], "poyo")).toBe(true);
	expect(d4Blocked({ d4: "declared" }, [], "toapis")).toBe(false);
});
