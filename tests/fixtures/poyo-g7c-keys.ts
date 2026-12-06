/**
 * The 29 rate keys G7c (#102) added to the published Poyo.ai feed at revision 053ca47: the keys of
 * `poyo-g7c.json` absent from the feed bundled before its re-bundle (4f9fc6ea). The bundled feed
 * now carries them too. Each case records the minimum number of offered combinations and the
 * observed quote statuses from the exhaustive pricing sweep.
 */
export const g7cPricingCases = [
	["bria-rmbg-3.0:image-background-removal", 1, ["known"]],
	["flux-3-klein-edit:reference-image-edit", 810, ["known"]],
	["gpt-4o-image-edit:reference-image-edit", 30, ["known"]],
	["gpt-4o-image:reference-image-edit", 30, ["known"]],
	["gpt-image-1.5-edit:reference-image-edit", 30, ["known"]],
	["gpt-image-1.5:reference-image-edit", 30, ["known"]],
	["gpt-image-2", 90, ["known"]],
	["gpt-image-2-edit:reference-image-edit", 900, ["known"]],
	["gpt-image-2.5-flare", 2200, ["maximum", "unknown"]],
	["gpt-image-2.5-sunburst", 2200, ["maximum", "unknown"]],
	["gpt-image-2.6-flare", 13200, ["maximum", "unknown"]],
	["gpt-image-2.6-sunburst", 13200, ["maximum", "unknown"]],
	["grok-imagine-image-2.0:reference-image-edit", 60, ["known"]],
	["grok-imagine-image-quality:reference-image-edit", 30, ["known"]],
	["ideogram-v4.5-edit:reference-image-edit", 220, ["known"]],
	["ideogram-v4.6", 46, ["known"]],
	["ideogram-v4.6-edit:reference-image-edit", 250, ["known", "maximum"]],
	["kling-4.0-image:reference-image-edit", 270, ["known"]],
	["kling-o1-image-edit:reference-image-edit", 540, ["known"]],
	["kling-o3-image-edit:reference-image-edit", 810, ["known"]],
	["minimax-h3-image", 180, ["known"]],
	["minimax-h3-image:reference-image-edit", 1536, ["known"]],
	["nano-banana-2-edit:reference-image-edit", 300, ["known"]],
	["nano-banana-pro-edit:reference-image-edit", 1848, ["known"]],
	["seedream-4-edit:reference-image-edit", 240, ["known"]],
	["seedream-4.5-edit:reference-image-edit", 100, ["known"]],
	["seedream-5.0-lite-edit:reference-image-edit", 100, ["known"]],
	["wan-2.7-image-pro:reference-image-edit", 4, ["known"]],
	["wan-2.7-image:reference-image-edit", 4, ["known"]],
] as const;
export const g7cRateKeys: readonly string[] = g7cPricingCases.map(([key]) => key);
