<script lang="ts">
import type { Snippet } from "svelte";
import ModelPicker from "#lib/components/media-catalog/ModelPicker.svelte";
import type { SeedreamReference } from "#lib/shared/image-studio/references.ts";
import type { ImageReviewGuidance } from "#lib/shared/image-studio/review-guidance.ts";
import type { SeedreamOperation } from "#lib/shared/image-studio/seedream.ts";
import type { ModelGroup } from "#lib/shared/media-catalog/picker-row.ts";
import { zImageModel } from "#lib/shared/media-catalog/registry.ts";
import { css } from "#styled-system/css";
import { studioPanel } from "#styled-system/recipes";
import {
	fieldHeading,
	requestField,
	requestLabel,
	requestLink,
	setAside,
} from "../studio/request-styles.ts";
import ImageReferencePreview from "./ImageReferencePreview.svelte";

const id = $props.id();
let {
	modelId,
	family,
	reviewOnly,
	locked,
	modelGroups,
	onModel,
	fields,
	reviewPanel,
	reviewHref,
	operation,
	reference,
	previewIndex,
	previewName,
	linksOnly = false,
	stageGif = false,
	previewCopy,
}: {
	/** The selected shipped model's ID, or a derived row's `provider:model` token. */
	modelId: string;
	family: string;
	/** A derived row is selected: it has no request to preview. */
	reviewOnly: boolean;
	/** A Review or Queue is in flight, so the model stays put. */
	locked: boolean;
	modelGroups: readonly ModelGroup[];
	onModel: (model: string) => void;
	fields: Snippet;
	reviewPanel: Snippet;
	reviewHref: string;
	operation: SeedreamOperation;
	reference: SeedreamReference | undefined;
	previewIndex: number;
	/** The previewed slot's name by role, on an edit whose composer names them. */
	previewName?: string;
	linksOnly?: boolean;
	stageGif?: boolean;
	previewCopy: ImageReviewGuidance["sourcePreview"];
} = $props();
let preview: ReturnType<typeof ImageReferencePreview>;
export function focusPreview() {
	preview.focus();
}
</script>

<div class={css({ containerType: "inline-size" })}>
	<header class={css({ marginBottom: "clamp(1.15rem, 2.8vw, 2rem)" })}>
		<h1>Image Studio</h1>
		<p class={css({ marginTop: "0.45rem", color: "muted" })}>
			Create a still or edit an image with references.
		</p>
	</header>

	<div
		class={css({
			display: "grid",
			gridTemplateColumns: "minmax(0, 0.94fr) minmax(0, 1.06fr)",
			alignItems: "start",
			gap: "clamp(1rem, 2.4vw, 1.9rem)",
			"@container (max-width: 41rem)": { gridTemplateColumns: "minmax(0, 1fr)" },
		})}
	>
		<section
			class={[
				studioPanel(),
				css({
					display: "grid",
					minWidth: 0,
					margin: 0,
					gap: "1rem",
					padding: "clamp(1rem, 2.25vw, 1.5rem)",
				}),
			]}
			aria-labelledby={`${id}-request`}
		>
			<div
				class={css({
					display: "flex",
					flexWrap: "wrap",
					justifyContent: "space-between",
					alignItems: "baseline",
					gap: "0.25rem 0.75rem",
				})}
			>
				<h2
					class={css({
						font: "680 1.18rem / 1.2 system-ui, sans-serif",
						letterSpacing: "-0.02em",
					})}
					id={`${id}-request`}
				>
					Request
				</h2>
				<a
					class={css(requestLink, {
						display: "none",
						"@container (max-width: 41rem)": {
							display: "inline-flex",
							minHeight: "44px",
							alignItems: "center",
						},
					})}
					href={reviewHref}
					>Review request</a
				>
			</div>

			<div class={[requestField, requestLabel]}>
				<div class={fieldHeading}>
					<label for={`${id}-model`}>Model</label>
					<span class={css({ color: "muted", fontWeight: 500 })} id={`${id}-family`}>{family}</span>
				</div>
				<ModelPicker
					groups={modelGroups}
					id={`${id}-model`}
					described={`${id}-family`}
					value={modelId}
					disabled={locked}
					onchange={onModel}
				/>
			</div>

			{@render fields()}
		</section>
		<div class={css({ display: "grid", minWidth: 0, gap: "1rem" })}>
			<div class={setAside} hidden={reviewOnly}>
				<ImageReferencePreview
					copy={previewCopy}
					bind:this={preview}
					urlOnly={linksOnly || modelId === zImageModel.id}
					{operation}
					index={previewIndex}
					name={previewName}
					{stageGif}
					{reference}
				/>
			</div>
			{@render reviewPanel()}
		</div>
	</div>
</div>
