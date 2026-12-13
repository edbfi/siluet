import { expect, test } from "bun:test";
import { receiptUse } from "./receipt";

const hour = 3_600_000;
const now = Date.UTC(2026, 11, 13);

test("only ToAPIs allows reuse without a provider deadline", () => {
	expect(receiptUse("toapis", {}, now + 2 * hour)).toBe("reusable");
	expect(receiptUse("poyo", {}, now)).toBe("first-use-only");
	for (const provider of ["poyo", "toapis"] as const) {
		expect(receiptUse(provider, { invalidExpiry: true }, now)).toBe("first-use-only");
		const receipt = { expiresAt: now + 2 * hour };
		expect(receiptUse(provider, receipt, now + hour + 1)).toBe("reusable");
		expect(receiptUse(provider, receipt, receipt.expiresAt)).toBe("expired");
	}
});
