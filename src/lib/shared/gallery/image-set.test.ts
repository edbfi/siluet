import { expect, test } from "bun:test";
import { removalWords } from "./image-set";

test("Remove names exactly the saved members it deletes", () => {
	expect(removalWords(1, false)).toBe("the saved image");
	expect(removalWords(1, true)).toBe("the saved panel");
	expect(removalWords(2, true)).toBe("both panels");
	expect(removalWords(2, false)).toBe("all 2 saved images");
	expect(removalWords(14, false)).toBe("all 14 saved images");
});
