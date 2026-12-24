import { flashGrid } from "../../../../src/lib/server/providers/poyo/catalog/frames/flash-text";
import {
	flux3Api,
	flux3Overview,
} from "../../../../src/lib/server/providers/poyo/catalog/frames/flux3-text";
import {
	flux31Api,
	flux31Overview,
} from "../../../../src/lib/server/providers/poyo/catalog/frames/flux31-text";
import { runwayInputs } from "../../../../src/lib/server/providers/poyo/catalog/frames/seedance2-frames";
import {
	type OutputNote,
	outputNotes,
} from "../../../../src/lib/server/providers/poyo/catalog/outputs";
import {
	type ReviewedFieldExclusion,
	type ReviewedOverride,
	reviewedFieldExclusions,
	reviewedOverrides,
} from "../../../../src/lib/server/providers/poyo/catalog/overrides";
import {
	type ReferenceNote,
	type RoleNote,
	reviewedReferenceNotes,
	reviewedRoleNotes,
} from "../../../../src/lib/server/providers/poyo/catalog/references";
import { reviewedRules } from "../../../../src/lib/server/providers/poyo/catalog/rules";
import { videoDispositions } from "../../../../src/lib/server/providers/poyo/catalog/video/dispositions";
import { hailuoHost } from "../../../../src/lib/server/providers/poyo/catalog/video/hailuo";
import { kling25Maker } from "../../../../src/lib/server/providers/poyo/catalog/video/kling25";
import {
	klingO3Following,
	klingO3Manual,
} from "../../../../src/lib/server/providers/poyo/catalog/video/kling30-pair";
import {
	klingTurboHost,
	klingTurboManual,
} from "../../../../src/lib/server/providers/poyo/catalog/video/kling30-turbo";
import { poyoLayerEvidence } from "../../../../src/lib/server/providers/poyo/layer-evidence";
import { frameRoleNotes } from "../../../../src/lib/shared/media-catalog/frame-role-notes";
import type { FrameRoleNote } from "../../../../src/lib/shared/media-catalog/frame-roles";
import type {
	ConstructDisposition,
	ReviewedRule,
	Schema,
} from "../../../../src/lib/shared/media-catalog/schema";
import { kling21Host, klingO3Guide } from "../../sources/first-frame-pages.json";
import pageReviews from "../../sources/page-reviews.json";
import type catalog from "../../sources/poyo-51e1b35.json";
import openapi from "../../sources/poyo-openapi-2026-12-22.json";

type Entry = (typeof catalog.entries)[number];

/** A ledger row's fields a derived row keeps. */
export type LedgerRow = { media: string; route: string | null; operations: string[] };
/** A catalog entry's projected fields. */
export type CatalogEntry = Pick<
	Entry,
	"model_id" | "category" | "status" | "service_type" | "execution_mode"
> & { input_schema: Schema; billing: unknown };

/** The Output Schema conditions a bound model page's body met, at the SHA-256 checked. */
type OutputSchemaVerdict = {
	readonly sha256: string;
	readonly problems: readonly string[];
	/** The frame modes' verdict, recorded where the page's rows take frame operations (G8). */
	readonly frames?: readonly string[];
	/** Reference mode's verdict, recorded where the page's rows take reference-to-video (G8b). */
	readonly references?: readonly string[];
	/** The edits' verdict, recorded where an image page's rows take reference edits. */
	readonly edits?: readonly string[];
	/** An image page, whose `problems` are text-to-image's: its example holds one image. */
	readonly media?: "image";
	/** Each sentence read by hand as no promise of several outputs, with why. */
	readonly reviewed?: Readonly<Record<string, string>>;
};

/** A page review's one-output findings: per model, per operation, a quote or "silent". */
type PageOutputs = Readonly<Record<string, Readonly<Record<string, string>>>>;
/** A page review's recorded constraint text, per model and field, for a rule's `page` quotes. */
export type PageConstraints = Readonly<Record<string, Readonly<Record<string, string>>>>;

/** The evidence one row derives from: the OpenAPI projection and the reviewed rules. */
export type RowSources = {
	readonly models: Readonly<Record<string, { input: string; spec: string; shared?: true }>>;
	readonly schemas: Readonly<Record<string, Schema>>;
	readonly rules: readonly ReviewedRule[];
	readonly overrides?: readonly ReviewedOverride[];
	/** Each in-scope spec's `info.description`, by spec path. */
	readonly descriptions?: Readonly<Record<string, string>>;
	/** Each listed spec's SHA-256, by path. */
	readonly manifest?: Readonly<Record<string, string>>;
	/**
	 * Reviewed model pages by URL: their SHA-256 and, per model and operation, the recorded
	 * one-output quote or "silent".
	 */
	readonly pages?: Readonly<
		Record<
			string,
			{
				sha256: string;
				outputs: PageOutputs;
				constraints?: PageConstraints;
				/** Per model and field, the page's side of a combination the sources dispute. */
				disputed?: PageConstraints;
				/** Per model and field, the page words a reviewed override quotes. */
				overrides?: PageConstraints;
				/** A Poyo.ai model page's `outputSchemaProblems()` verdict, at the body's SHA-256. */
				outputSchema?: OutputSchemaVerdict;
				/**
				 * Per model and wire, the page's sentence on what a second-role input does (G6b), or the
				 * words that give a frame slot its role (G8).
				 */
				roles?: PageConstraints;
				/** Per model, the page's words that a frame operation follows its frame (G8). */
				following?: Readonly<Record<string, string>>;
				/** Per model and operation, the page's frame-mode example that sends a ratio (G8). */
				ratios?: PageConstraints;
				/** Per model and wire, the page's words a video reference note quotes (G8b). */
				references?: PageConstraints;
				/**
				 * Per model and operation, a held page's example container (G8b): `none` where its
				 * example names no file. No one-output note binds a held page.
				 */
				examples?: PageConstraints;
			}
		>
	>;
	readonly outputNotes?: readonly OutputNote[];
	readonly fieldExclusions?: readonly ReviewedFieldExclusion[];
	readonly referenceNotes?: readonly ReferenceNote[];
	readonly roleNotes?: readonly RoleNote[];
	/** Reviewed frame role notes (G8). */
	readonly frameRoleNotes?: readonly FrameRoleNote[];
	/** Reviewed readings of a top-level construct on some operations (`x-server-validation`). */
	readonly dispositions?: readonly ConstructDisposition[];
};
// Include the full-document frame pins with the model pages at both admission checks.
const fullPages = [
	...pageReviews.pages,
	flashGrid,
	flux3Overview,
	flux3Api,
	flux31Overview,
	flux31Api,
	runwayInputs,
	hailuoHost,
	kling25Maker,
	klingTurboManual,
	klingTurboHost,
	klingO3Manual,
	{
		...klingO3Following.source,
		following: { [klingO3Following.model]: klingO3Following.source.quote },
	},
];

export const guidePages = [...fullPages, kling21Host, klingO3Guide];

export const pinned: RowSources = {
	models: openapi.models as RowSources["models"],
	schemas: openapi.schemas as RowSources["schemas"],
	rules: reviewedRules,
	overrides: reviewedOverrides,
	descriptions: openapi.descriptions,
	manifest: Object.fromEntries(openapi.manifest.map(({ path, sha256 }) => [path, sha256])),
	// A page watched by its quoted sections has no digest, so no evidence binds it.
	pages: Object.fromEntries(
		// Translator shares the status guide watched for Layerize.
		[...fullPages, poyoLayerEvidence.status].flatMap(({ sha256, ...page }) => {
			if (sha256 === undefined) return [];
			return [
				[
					page.url,
					{
						sha256,
						outputs: (("outputs" in page && page.outputs) || {}) as PageOutputs,
						constraints: (("constraints" in page && page.constraints) || {}) as PageConstraints,
						disputed: (("disputed" in page && page.disputed) || {}) as PageConstraints,
						overrides: (("overrides" in page && page.overrides) || {}) as PageConstraints,
						roles: (("roles" in page && page.roles) || {}) as PageConstraints,
						following: (("following" in page && page.following) || {}) as Record<string, string>,
						ratios: (("ratios" in page && page.ratios) || {}) as PageConstraints,
						references: (("references" in page && page.references) || {}) as PageConstraints,
						examples: (("examples" in page && page.examples) || {}) as PageConstraints,
						...("outputSchema" in page && {
							outputSchema: page.outputSchema as OutputSchemaVerdict,
						}),
					},
				],
			];
		}),
	),
	outputNotes,
	fieldExclusions: reviewedFieldExclusions,
	referenceNotes: reviewedReferenceNotes,
	roleNotes: reviewedRoleNotes,
	frameRoleNotes,
	dispositions: videoDispositions,
};

/** Every string at any depth of a catalog entry's billing record. */
export const billingText = (value: unknown): string[] =>
	typeof value === "string"
		? [value]
		: value && typeof value === "object"
			? Object.values(value).flatMap(billingText)
			: [];

/** What a one-output note may bind besides the projected specs and pages: the row's own sources. */
export type RowEvidence = {
	readonly catalog: { readonly schema: Schema; readonly sha256: string } | null;
	readonly rest: { readonly schema: Schema; readonly sha256: string } | null;
	readonly basis: string | null;
	readonly billing: unknown;
};
