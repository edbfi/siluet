<script lang="ts">
import { requestLink } from "#lib/components/studio/request-styles.ts";
import * as styles from "#lib/components/studio/review-styles.ts";
import type { ReviewOnlyRow } from "#lib/shared/media-catalog/picker-row.ts";
import { providerNames } from "#lib/shared/providers/connections.ts";
import { css } from "#styled-system/css";

let {
	row,
	headingId,
	title = "Review request",
	detail,
	heldOperation,
}: {
	row: ReviewOnlyRow;
	headingId: string;
	title?: string;
	detail?: string;
	heldOperation?: string;
} = $props();

const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
// Format names in operation IDs keep their capitals: "Image to SVG", "Text to GIF".
const acronyms = new Set(["svg", "gif"]);
const operationLabel = (operation: string) =>
	sentence(
		operation
			.split("-")
			.map((word) => (acronyms.has(word) ? word.toUpperCase() : word))
			.join(" "),
	);
const operations = $derived(row.operations.map(operationLabel).join(", "));
const providerName = $derived(providerNames[row.provider]);
</script>

<!-- A Review-only row offers no Queue and sends no request. -->
<section class={styles.panel} aria-labelledby={headingId}>
	<h2 class={styles.heading} id={headingId} tabindex="-1">{title}</h2>
	<p role="status">
		<strong>Review only.</strong>
		{sentence(row.reason)}. Siluet sends nothing for this {heldOperation ? "operation" : "model"}.
	</p>
	{#if detail}
		<p>{detail}</p>
	{/if}
	<dl class={styles.facts}>
		<div class={styles.fact}>
			<dt class={styles.term}>API provider</dt>
			<dd class={styles.detail}>{providerName}</dd>
		</div>
		<div class={styles.fact}>
			<dt class={styles.term}>Model</dt>
			<dd class={styles.detail}><code>{row.model}</code></dd>
		</div>
		<div class={styles.fact}>
			<dt class={styles.term}>{heldOperation ? "Operation" : "Operations"}</dt>
			<dd class={styles.detail}>{heldOperation ?? operations}</dd>
		</div>
	</dl>
	<a
		class={css(requestLink, {
			display: "inline-flex",
			alignItems: "center",
			width: "fit-content",
			minHeight: "44px",
		})}
		href={`/settings/providers/${row.provider}`}
		>{providerName} connection in Settings</a
	>
</section>
