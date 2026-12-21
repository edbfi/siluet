<script lang="ts">
import type { Snippet } from "svelte";
import type { SeedreamReference } from "#lib/shared/image-studio/references.ts";
import type { SeedreamOperation } from "#lib/shared/image-studio/seedream.ts";
import {
	type PickerProvider,
	pickerToken,
	type ReviewOnlyRow,
	reviewOnlyFamily,
} from "#lib/shared/media-catalog/picker-row.ts";
import { releasedImageModels, zImageModel } from "#lib/shared/media-catalog/registry.ts";
import { providerIds } from "#lib/shared/providers/connections.ts";
import { css } from "#styled-system/css";
import { studioPanel } from "#styled-system/recipes";
import {
	fieldHeading,
	requestControl,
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
	queueImageRows,
	reviewOnlyImageRows,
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
}: {
	/** The selected shipped model's ID, or a derived row's `provider:model` token. */
	modelId: string;
	family: string;
	/** A derived row is selected: it has no request to preview. */
	reviewOnly: boolean;
	/** A Review or Queue is in flight, so the model stays put. */
	locked: boolean;
	queueImageRows: readonly Pick<ReviewOnlyRow, "provider" | "model">[];
	reviewOnlyImageRows: readonly ReviewOnlyRow[];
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
} = $props();
// Each provider's derived rows form their own groups, Poyo.ai's first; a provider's Queue group
// is left out while none of its rows can queue.
const ofProvider = <Row extends { provider: PickerProvider }>(
	rows: readonly Row[],
	provider: PickerProvider,
) => rows.filter((row) => row.provider === provider);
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
				<select
					class={requestControl}
					id={`${id}-model`}
					aria-describedby={`${id}-family`}
					value={modelId}
					disabled={locked}
					onchange={(event) => onModel(event.currentTarget.value)}
				>
					{#each releasedImageModels as choice (choice.id)}
						<optgroup label={choice.family}>
							<option value={choice.id}>{choice.label}</option>
						</optgroup>
					{/each}
					<!-- Per provider: derived rows with any operation that can Queue (text-to-image or a reference edit), then the Review-only rows. -->
					{#each providerIds as provider (provider)}
						{@const queued = ofProvider(queueImageRows, provider)}
						{#if queued.length}
							<optgroup label={`${reviewOnlyFamily("image", provider)} · Queue`}>
								{#each queued as row (pickerToken(row))}
									<option value={pickerToken(row)}>{row.model}</option>
								{/each}
							</optgroup>
						{/if}
						<optgroup label={reviewOnlyFamily("image", provider)}>
							{#each ofProvider(reviewOnlyImageRows, provider) as row (pickerToken(row))}
								<option value={pickerToken(row)}>{row.model} (Review only: {row.reason})</option>
							{/each}
						</optgroup>
					{/each}
				</select>
			</div>

			{@render fields()}
		</section>
		<div class={css({ display: "grid", minWidth: 0, gap: "1rem" })}>
			<div class={setAside} hidden={reviewOnly}>
				<ImageReferencePreview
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
