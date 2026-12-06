import { toapisVideoQueueRowFor } from "../../src/lib/server/providers/toapis/video-rows";
import { toapisVideoRows } from "../../src/lib/shared/media-catalog/toapis-video-rows";
import type { DerivedOption, DerivedRow } from "./derive";
import { offeredToapisVideo, type VerifiedOptions } from "./verified";

const rows = toapisVideoRows.flatMap(({ key }) => {
	const row = toapisVideoQueueRowFor(key);
	return row ? [row] : [];
});

export const toapisVideoOptions: readonly VerifiedOptions[] = rows.map((row) => ({
	key: row.key,
	offered: offeredToapisVideo(row),
}));

/**
 * The options documented for standard Seedance 2 Mini text-to-video which the first composer
 * withholds. Keep these beside the options generated from the exact server descriptor.
 * https://docs.toapis.com/docs/en/api-reference/videos/seedance-2/generation
 */
const adaptive = {
	values: '"adaptive"',
	state: "unknown",
	reason: "the adaptive ratio has no documented output frame bound",
	question: 11,
} as const;

const sharedOmissions: DerivedOption[] = [
	{
		field: "return_last_frame",
		kind: "enum",
		domain: { values: [false, true] },
		default: { state: "resolved", value: false },
		held: {
			values: [true],
			slice: "G11a",
			reason: "Gallery cannot save the separate last-frame image",
			envelope: true,
		},
	},
	{
		field: "seed",
		kind: "integer",
		domain: { minimum: -1, maximum: 4_294_967_295 },
		default: { state: "unresolved", reason: "seed default is not documented" },
	},
	{
		field: "watermark",
		kind: "boolean",
		domain: { values: [false, true] },
		default: { state: "unresolved", reason: "Mini's watermark default is not documented" },
	},
];

const textTools: DerivedOption = {
	field: "tools",
	kind: "construct",
	domain: { values: ["web_search"] },
	default: { state: "unresolved", reason: "optional tools may be omitted" },
	gap: { state: "pending", reason: "uses nested object" },
};

// Each reference image, reference video or frame may carry a likeness group.
const likenessGroup: DerivedOption = {
	field: "real_avatar_group_id",
	kind: "free-text",
	domain: {},
	default: { state: "unresolved", reason: "optional likeness group may be omitted" },
};

export function toapisVideoCoverageRows(): DerivedRow[] {
	return rows.map((row) => {
		const options = row.fields.map(
			(field): DerivedOption => ({
				field: field.wire,
				kind: field.kind,
				domain:
					field.wire === "duration" && field.min !== undefined && field.max !== undefined
						? {
								values: [
									-1,
									0,
									...Array.from(
										{ length: field.max - field.min + 1 },
										(_, index) => Number(field.min) + index,
									),
								],
							}
						: { values: [...(field.values ?? [false, true])] },
				default: {
					state: "resolved",
					value: field.wire === "aspect_ratio" ? "adaptive" : (field.preselect ?? null),
				},
				...(field.wire === "aspect_ratio" && { unlisted: adaptive }),
			}),
		);
		return {
			model: row.key.model,
			media: "video",
			route: row.key.route,
			operations: [row.key.operation],
			category: null,
			catalog: null,
			rest: null,
			spec: null,
			basis: row.basis ?? null,
			d4: row.d4,
			pending: [],
			counts: { [row.key.operation]: row.count },
			inputs: [],
			options: [
				{
					field: "prompt",
					kind: "free-text",
					domain: {},
					default: { state: "unresolved", reason: "a prompt is required" },
					gap: {
						state: "unknown",
						reason:
							"the page recommends up to 500 Chinese characters or 1,000 English words; Siluet enforces its 4,000-byte envelope",
						question: 11,
					},
				},
				...options,
				...sharedOmissions,
				row.key.operation === "text-to-video" ? textTools : likenessGroup,
				...(row.references
					? [
							{
								field: row.references.wire,
								kind: "integer",
								domain: {
									minimum: 1,
									maximum: row.references.documentedMax ?? undefined,
								},
								default: { state: "unresolved", reason: "a reference is required" },
							} satisfies DerivedOption,
						]
					: []),
			],
		};
	});
}
