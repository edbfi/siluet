// Shipped composers keep hand-written defaults; each must still start on its largest offered tier
// (G16, decision 5).
import { expect, test } from "bun:test";
import { createSeedreamDraft } from "../image-studio/seedream";
import { seedreamResolutions, toapisSeedreamResolutions } from "../image-studio/seedream-options";
import { createZImageDraft, zImageSizes } from "../image-studio/z-image";
import { offersCell } from "../video-studio/cells";
import { h3Max } from "../video-studio/h3-max";
import { seedanceResolutions, videoDefaults } from "../video-studio/seedance";
import { largestOffered, tierField } from "./largest-output";

const enumField = (wire: string, values: readonly string[]) => ({ wire, kind: "enum", values });

test("Seedream 5.5 starts on its largest tier on both providers", () => {
	for (const [provider, tiers] of [
		["poyo", seedreamResolutions],
		["toapis", toapisSeedreamResolutions],
	] as const) {
		const fields = [enumField("resolution", tiers)];
		const { resolution } = createSeedreamDraft(provider).options;
		expect(largestOffered({ fields }, { resolution })[0]).toEqual({ resolution });
	}
});

test("Z-Image offers ratios only, so it has no tier to start on", () => {
	expect(tierField([enumField("size", zImageSizes)])).toBeUndefined();
	expect(createZImageDraft("generate").options).toEqual({ size: "1:1" });
});

test("ToAPIs Seedance starts on its largest tier", () => {
	const fields = [enumField("resolution", seedanceResolutions)];
	const { resolution } = videoDefaults;
	expect(largestOffered({ fields }, { resolution })[0]).toEqual({ resolution: "720p" });
	expect(resolution).toBe("720p");
});

test("H3 Max text-to-video keeps the 1080p 16:9 default and also offers widescreen", () => {
	const row = {
		fields: [
			enumField("resolution", h3Max.fields.resolution.values),
			enumField("aspect_ratio", h3Max.fields.aspect_ratio.values),
		],
		cells: h3Max.cells,
	};
	const defaults = { ...h3Max.defaults };
	expect(defaults).toEqual({ duration: 5, resolution: "1080p", aspect_ratio: "16:9" });
	expect(largestOffered(row, defaults)[0]).toEqual(defaults);
	expect(offersCell(h3Max.cells, { resolution: "1080p", aspect_ratio: "21:9" })).toBe(true);
	for (const ratio of ["4:3", "3:4"])
		expect(offersCell(h3Max.cells, { resolution: "1080p", aspect_ratio: ratio })).toBe(false);
});
