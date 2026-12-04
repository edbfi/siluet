import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import ledger from "../../docs/media-catalog.v1.json";
import { canonicalJson } from "../../src/lib/shared/media-catalog/canonical";
import { expandRows, type Tabulated } from "../../src/lib/shared/media-catalog/projection-tables";
import { renderToapisPicker, toapisPickerPath, toapisPickerRows } from "./toapis-derive";

const committed = readFileSync(toapisPickerPath, "utf8");
const picker = toapisPickerRows();
const reason = (model: string) => picker.find((row) => row.model === model)?.reason;

test("the ToAPIs picker projection reproduces byte for byte and round-trips", () => {
	expect(renderToapisPicker()).toBe(committed);
	expect(`${canonicalJson(JSON.parse(committed))}\n`).toBe(committed);
	// The compact format of projection-tables.ts: media and provider are constant, so they are
	// shared; operations and reasons repeat, so they are tabled. No row queues before G10a-2.
	const file = JSON.parse(committed) as Tabulated;
	expect(file.shared).toEqual({ media: "image", provider: "toapis" });
	expect(Object.keys(file.tables ?? {}).sort()).toEqual(["operations", "reason"]);
	const expanded = expandRows(file);
	expect(expanded).toStrictEqual(picker);
	expect(JSON.stringify(expanded)).toBe(canonicalJson(picker));
	expect(picker.some((row) => row.queue)).toBe(false);
});

test("the picker lists the 41 text-to-image IDs less released Seedream 5.5 and the two retired VIP IDs", () => {
	const textToImage = ledger.providers.toapis.rows
		.filter(
			(row) =>
				row.contract === "documented" &&
				(row.operations as readonly string[]).includes("text-to-image"),
		)
		.flatMap((row) => row.ids);
	expect(textToImage).toHaveLength(41);
	const left = [
		"doubao-seedream-5-5",
		"gemini-3-pro-image-preview-vip",
		"gemini-3.1-flash-image-preview-vip",
	];
	expect(picker.map((row) => row.model)).toEqual(textToImage.filter((id) => !left.includes(id)));
	expect(picker).toHaveLength(38);
	for (const row of picker) {
		const ledgerRow = ledger.providers.toapis.rows.find((entry) => entry.ids.includes(row.model));
		expect(row).toEqual({
			provider: "toapis",
			model: row.model,
			media: "image",
			operations: ledgerRow?.operations as string[],
			reason: expect.any(String),
		});
		expect(row.reason.length).toBeLessThanOrEqual(80);
	}
});

test("each ToAPIs row's reason comes from its page's verdict, else its slice", () => {
	for (const model of ["gpt-4o-image", "gpt-image-2", "gpt-image-2-official", "gpt-image-2-vip"])
		expect(reason(model)).toBe("ToAPIs does not say where to check this image's status");
	for (const model of ["flux-kontext-max", "flux-kontext-pro"])
		expect(reason(model)).toBe("ToAPIs does not document that it returns one image");
	for (const model of ["minimax-h3-image", "flux-2-pro", "gpt-image-2.5-flare"])
		expect(reason(model)).toBe("ToAPIs text-to-image is not verified yet (G10a)");
});
