<script lang="ts">
import { css } from "#styled-system/css";
import { getComposer, jobLimit } from "./composer.svelte.ts";
import { priceText } from "./price.ts";
import { caution, controlBase, note, textAction } from "./styles.ts";

let { detailsId, detailsOpen = $bindable() }: { detailsId: string; detailsOpen: boolean } =
	$props();

const composer = getComposer();
const id = $props.id();
const [warning, ...others] = $derived(composer.warnings);
</script>

<div
	class={css({
		position: "sticky",
		insetBlockEnd: 0,
		zIndex: 1,
		display: "grid",
		gap: "0.35rem",
		padding: "0.75rem clamp(1rem, 2.25vw, 1.5rem)",
		borderBlockStart: "1px solid {colors.line}",
		borderRadius: "0 0 15px 15px",
		background: "surface",
	})}
>
	{#if warning}
		<p class={caution}>
			May be refused: {warning}{others.length ? ` And ${others.length} more.` : ""}
		</p>
	{/if}
	{#if composer.jsonError && !detailsOpen}
		<p class={caution}>The edited JSON has an error. Send uses the values in the form.</p>
	{/if}
	<div
		class={css({
			display: "flex",
			flexWrap: "wrap",
			alignItems: "center",
			justifyContent: "space-between",
			gap: "0 1rem",
		})}
	>
		<div
			class={css({
				display: "flex",
				flex: "1 1 9rem",
				flexWrap: "wrap",
				alignItems: "center",
				justifyContent: "space-between",
				gap: "0 1rem",
				"@container (min-width: 34rem)": { justifyContent: "start" },
			})}
		>
			<p class={css({ fontWeight: 650, fontVariantNumeric: "tabular-nums" })} aria-live="polite">
				{priceText(composer.estimate, composer.jobs)}
			</p>
			<button
				type="button"
				class={textAction}
				aria-expanded={detailsOpen}
				aria-controls={detailsId}
				onclick={() => (detailsOpen = !detailsOpen)}
			>
				Request details
			</button>
		</div>
		<div
			class={css({
				display: "flex",
				flex: "1 1 17rem",
				"@container (min-width: 34rem)": { flex: "none" },
				alignItems: "center",
				justifyContent: "end",
				gap: "0.6rem",
			})}
		>
			<label class={[note, css({ whiteSpace: "nowrap" })]} for={`${id}-jobs`}>Jobs per Send</label>
			<input
				class={css(controlBase, { width: "4.5rem", flex: "none" })}
				id={`${id}-jobs`}
				type="number"
				inputmode="numeric"
				min="1"
				max={jobLimit}
				value={composer.jobsText}
				aria-invalid={!composer.jobsValid}
				aria-describedby={composer.jobsValid ? undefined : `${id}-jobs-help`}
				oninput={({ currentTarget }) => {
					composer.jobsText = currentTarget.value;
				}}
			>
			<button
				type="button"
				class={css({
					flex: "1 1 auto",
					"@container (min-width: 34rem)": { flex: "none", minWidth: "8rem" },
					minHeight: "44px",
					paddingInline: "1.25rem",
					transition: "transform 100ms ease-out",
					_hover: { background: "#1c3ea6" },
					_active: { transform: "scale(0.97)" },
					_motionReduce: { transition: "none", _active: { transform: "none" } },
				})}
				title="Ctrl or Cmd + Enter"
				onmousedown={(event) => event.preventDefault()}
				onkeydown={(event) => {
					if (event.repeat) event.preventDefault();
				}}
				onclick={() => composer.send()}
			>
				{composer.jobs > 1 ? `Send ${composer.jobs} jobs` : "Send"}
			</button>
		</div>
	</div>
	{#if !composer.jobsValid}
		<p class={caution} id={`${id}-jobs-help`} role="status">
			Enter 1 to {jobLimit} jobs. Until then, Send makes one job.
		</p>
	{/if}
	<p class={[note, css({ textAlign: "end", _empty: { display: "none" } })]} role="status">
		{#if composer.requested}
			{composer.requested} {composer.requested === 1 ? "job" : "jobs"} requested from this page
		{/if}
	</p>
</div>
