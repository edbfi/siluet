<script lang="ts">
import Icon from "#lib/components/Icon.svelte";
import { jobLimit } from "#lib/core/contract.ts";
import { caution, controlBase, iconAction, label } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { getComposer } from "./composer.svelte.ts";

const composer = getComposer();
const id = $props.id();
</script>

<div class={css({ display: "grid", gap: "0.35rem", minWidth: 0 })}>
	<label class={label} for={id}>Jobs per Send</label>
	<div
		class={css(controlBase, {
			display: "grid",
			alignItems: "center",
			gridTemplateColumns: "2.5rem minmax(0, 1fr) 2.5rem",
			padding: 0,
			"&:has(input[aria-invalid=true])": { borderColor: "stale" },
			"& button": { height: "42px" },
		})}
	>
		<button
			type="button"
			class={iconAction}
			aria-label="Fewer jobs"
			disabled={composer.jobs <= 1}
			onclick={() => composer.setJobs(String(composer.jobs - 1))}
		>
			<Icon name="minus" />
		</button>
		<input
			class={css({
				appearance: "textfield",
				minWidth: 0,
				width: "100%",
				height: "100%",
				padding: 0,
				background: "transparent",
				color: "ink",
				border: 0,
				font: "inherit",
				fontVariantNumeric: "tabular-nums",
				textAlign: "center",
				"&::-webkit-inner-spin-button, &::-webkit-outer-spin-button": { appearance: "none" },
				_focusVisible: { outlineOffset: "-3px" },
			})}
			{id}
			type="number"
			inputmode="numeric"
			min="1"
			max={jobLimit}
			value={composer.jobsText}
			aria-invalid={!composer.jobsValid}
			aria-describedby={composer.jobsValid ? undefined : `${id}-help`}
			oninput={({ currentTarget }) => composer.setJobs(currentTarget.value)}
		>
		<button
			type="button"
			class={iconAction}
			aria-label="More jobs"
			disabled={composer.jobs >= jobLimit}
			onclick={() => composer.setJobs(String(composer.jobs + 1))}
		>
			<Icon name="add" />
		</button>
	</div>
	{#if !composer.jobsValid}
		<p class={caution} id={`${id}-help`} role="status">
			Enter 1 to {jobLimit} jobs. Until then, Send makes one job.
		</p>
	{/if}
</div>
