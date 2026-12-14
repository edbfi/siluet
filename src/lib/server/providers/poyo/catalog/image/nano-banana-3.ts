import type { ReviewedRule } from "../../../../../shared/media-catalog/schema";
import { checkRule, transparentFormats } from "./fields";

export const nanoBanana3Rules: readonly ReviewedRule[] = [
	// Nano Banana 3 offers png and jpeg; its schemas require png for a transparent background.
	...(
		[
			[
				"catalog",
				"7b9d2ad33342fb65a79d5c3f7ab7f8feb23a38dc5b5b26e61c3e8544ea771a04",
				"Use transparent at 1K, 2K, or 4K with output_format png",
			],
			[
				"rest",
				"6729a2757e61002e9cba612d3423c8fc495293f73b11ecfa41e17a8d11de8b7c",
				"Pair transparent with 1K, 2K, or 4K resolution and output_format png",
			],
		] as const
	).map(([source, schemaSha256, quote]) =>
		checkRule({
			id: `nano-banana-3-background-${source}`,
			model: "nano-banana-3",
			source,
			schemaSha256,
			field: "background",
			...transparentFormats(quote, "transparent requires png output"),
		}),
	),
];
