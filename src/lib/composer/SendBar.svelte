<script lang="ts">
import { tick } from "svelte";
import Icon from "#lib/components/Icon.svelte";
import type { Path } from "#lib/core/form/request.ts";
import { caution, headingAction, lineAction, note, textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { getComposer } from "./composer.svelte.ts";

let { detailsId, detailsOpen = $bindable() }: { detailsId: string; detailsOpen: boolean } =
	$props();

const composer = getComposer();

const [warning, ...others] = $derived(composer.warnings);
const failed = $derived(composer.failedSends);
const missing = $derived(composer.missingFiles);
const outcome = $derived.by(() => {
	if (!failed) return "";
	const { count, unknown } = failed;
	const refused = count - unknown;
	return [
		refused &&
			(count === 1
				? "Not sent."
				: `${refused} ${refused === 1 ? "send" : "sends"} did not go through.`),
		unknown &&
			`Nobody knows yet whether ${count === 1 ? "this" : `${unknown} ${unknown === 1 ? "send" : "sends"}`} arrived.`,
	]
		.filter(Boolean)
		.join(" ");
});

async function toggleDetails() {
	detailsOpen = !detailsOpen;
	if (detailsOpen) {
		await tick();
		const details = document.getElementById(detailsId);
		details?.focus({ preventScroll: true });
		details?.scrollIntoView({ block: "start" });
	}
}

/** Opens what folds the field away and focuses its control, or that of the field around it. */
function goTo(path: Path) {
	for (let depth = path.length; depth > 0; depth--) {
		const place = CSS.escape(JSON.stringify(path.slice(0, depth)));
		const row = document.querySelector<HTMLElement>(`[data-field="${place}"]`);
		if (!row) continue;
		const folded = row.closest("details");
		if (folded) folded.open = true;
		const control =
			row.querySelector<HTMLElement>("input, select, textarea") ??
			// Not the one that unfolds the help.
			row.querySelector<HTMLElement>("button:not([aria-expanded])");
		row.scrollIntoView({ block: "nearest" });
		return control?.focus({ preventScroll: true });
	}
}

/** Goes between the entries of a list in a sentence. */
const between = (at: number, count: number) => (at === 0 ? "" : at === count - 1 ? " and " : ", ");

const sendShape = css({
	display: "inline-flex",
	alignItems: "center",
	justifyContent: "center",
	gap: "0.6rem",
	minHeight: "48px",
	flex: "2 1 9rem",
	"@media (max-width: 360px)": { flexBasis: "7rem" },
	maxWidth: "100%",
	paddingInline: "0.8rem",
	background: "accent",
	color: "accentInk",
	borderRadius: "8px",
	fontSize: "0.94rem",
	fontWeight: 700,
	textDecoration: "none",
	overflowWrap: "anywhere",
	transition: "transform 100ms ease-out",
	_hover: { filter: "brightness(1.06)" },
	_focusVisible: { outlineOffset: "-4px", outlineColor: "accentInk" },
	_active: { transform: "scale(0.97)" },
	_motionReduce: { transition: "none", _active: { transform: "none" } },
});
</script>

<div
	class={css({
		position: "sticky",
		"@media (max-width: 900px)": {
			paddingBlock: "0.5rem max(0.5rem, env(safe-area-inset-bottom))",
			marginInline: "calc(-1 * var(--gutter))",
			paddingInline: "var(--gutter)",
			boxShadow: "none",
		},
		boxShadow: "0 0 0 6px {colors.surface}",
		insetBlockEnd: 0,
		zIndex: 1,
		display: "grid",
		gap: "0.35rem",
		marginBlockStart: "auto",
		paddingBlock: "1.15rem",
		maxHeight: "50dvh",
		overflowY: "auto",
		borderBlockStart: "1px solid {colors.line}",
		background: "surface",
	})}
>
	<p
		class={[
			composer.sentLacking ? caution : note,
			css({ lineHeight: "1.75rem", _empty: { display: "none" } }),
		]}
		aria-live="polite"
	>
		{#if composer.needed.length}
			{composer.sentLacking ? "May be refused without" : "Still needed:"}
			{#each composer.needed as places, at (at)}
				{between(at, composer.needed.length)}{#each places as { label, path }, option (option)}
					{["", " (or "][option] ?? " or "}<button
						type="button"
						class={lineAction}
						aria-label={`Go to ${label}`}
						onclick={() => goTo(path)}
					>
						{label}
					</button>
				{/each}{places.length > 1 ? ")" : ""}
			{/each}
		{/if}
	</p>
	{#if warning}
		<p class={caution}>
			May be refused: {warning}{others.length ? ` And ${others.length} more.` : ""}
		</p>
	{/if}
	{#if missing.length}
		<p class={caution}>
			{missing.join(", ")}
			did not upload. Jobs that use {missing.length === 1 ? "it" : "them"} wait until you retry.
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
			gap: "0.5rem 1rem",
		})}
	>
		<button
			type="button"
			class={css({
				display: "grid",
				justifyItems: "start",
				minHeight: "44px",
				flex: "1 1 7rem",
				minWidth: 0,
				gap: "0.12rem",
				padding: 0,
				border: 0,
				color: "ink",
				background: "transparent",
				textAlign: "start",
				fontVariantNumeric: "tabular-nums",
				fontSize: "1rem",
				fontWeight: 650,
				overflowWrap: "anywhere",
				_hover: { color: "accent" },
				_focusVisible: { outlineOffset: "-2px" },
			})}
			aria-label="Estimate and Request details"
			aria-describedby={`${detailsId}-price`}
			title="Request details"
			aria-expanded={detailsOpen}
			aria-controls={detailsOpen ? detailsId : undefined}
			onclick={toggleDetails}
		>
			<span
				class={[
					note,
					css({
						display: "inline-flex",
						alignItems: "center",
						gap: "0.2rem",
						fontWeight: 450,
						"& svg": { width: "1rem", height: "1rem" },
					}),
				]}
				>Estimate <Icon name={detailsOpen ? "open" : "forward"} /></span
			>
			<span
				id={`${detailsId}-price`}
				class={composer.priceLine.waits ? css({ fontSize: "0.85rem", fontWeight: 500 }) : undefined}
				aria-live="polite"
				>{composer.priceLine.text}</span
			>
		</button>
		{#if composer.provider?.connected}
			<button
				type="button"
				class={sendShape}
				title="Ctrl or Cmd + Enter"
				onmousedown={(event) => event.preventDefault()}
				onkeydown={(event) => {
					if (event.repeat) event.preventDefault();
				}}
				onclick={() => composer.send()}
			>
				{composer.jobs > 1 ? `Send ${composer.jobs} jobs` : "Send"} <Icon name="send" />
			</button>
		{:else}
			<a class={sendShape} href="/settings/providers">
				Add a {composer.provider?.name ?? "provider"} key
			</a>
		{/if}
	</div>
	{#if failed}
		<div
			class={css({
				display: "flex",
				flexWrap: "wrap",
				alignItems: "center",
				justifyContent: "end",
				gap: "0 1rem",
			})}
		>
			<p
				class={css({ flex: "1 1 14rem", color: "danger", fontSize: "0.85rem", textAlign: "end" })}
				role="alert"
			>
				{outcome}
				{failed.message}
			</p>
			<span class={css({ display: "flex", gap: "1rem" })}>
				<button type="button" class={textAction} onclick={failed.retry}>Try again</button>
				<button type="button" class={textAction} onclick={failed.dismiss}>Dismiss</button>
			</span>
		</div>
	{/if}
	<div
		class={composer.reconnecting || composer.requested
			? css({
					display: "flex",
					flexWrap: "wrap",
					justifyContent: "end",
					gap: "0 0.85rem",
					fontSize: "0.8rem",
				})
			: css({ display: "none" })}
	>
		<p class={note} role="status">
			{#if composer.reconnecting}
				Siluet does not answer. Trying again…
			{:else if composer.requested}
				{composer.requested} {composer.requested === 1 ? "job" : "jobs"} requested from this page
			{/if}
		</p>
		{#if composer.requested && !composer.reconnecting && !failed}
			<button
				type="button"
				class={[
					headingAction,
					css({ display: "none", "@media (max-width: 900px)": { display: "inline" } }),
				]}
				onclick={() => composer.showProgress()}
			>
				View progress
			</button>
		{/if}
	</div>
</div>
