<script lang="ts">
import { onDestroy, onMount } from "svelte";
import { activityPoller } from "#lib/activity/poller.ts";
import Icon from "#lib/components/Icon.svelte";
import type { RepeatOffer } from "#lib/core/contract.ts";
import { priceText } from "#lib/core/price-text.ts";
import { readRefusal } from "#lib/session/refusal.ts";
import { iconAction, note, textAction, toolAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { beforeNavigate, goto } from "$app/navigation";
import { page } from "$app/state";
import { filePage } from "./file-page.ts";
import RepeatFailure from "./RepeatFailure.svelte";
import { getWorkspace, reuseUrl } from "./workspace.svelte.ts";

let {
	job,
	offer,
	review,
	onfill,
	onhold,
}: {
	job: string;
	offer?: RepeatOffer;
	review?: "done" | "failed";
	onfill?: () => void;
	onhold?: () => void;
} = $props();

const workspace = getWorkspace();
const compact = $derived(!!onfill);
let loaded = $state.raw<RepeatOffer>();
const current = $derived(offer ?? loaded);
const pending = $derived(workspace.sends.repeating(job));
const failed = $derived(pending?.state === "failed");
let editing = $state(false);
let problem = $state("");
let accepted = $state("");
let opening: AbortController | undefined;
beforeNavigate(({ willUnload }) => {
	if (!willUnload) opening?.abort();
});
let reading = $state.raw<AbortController>();
const unavailable = $derived(!!pending || editing || !!reading);
onDestroy(() => {
	if (workspace.sends.visibleRepeat === job) workspace.sends.visibleRepeat = undefined;
	reading?.abort();
	opening?.abort();
});

async function read() {
	reading?.abort();
	reading = new AbortController();
	const { signal } = reading;
	problem = "";
	try {
		const response = await fetch(reuseUrl(job), { cache: "no-store", signal });
		const value = response.ok ? await response.json() : await readRefusal(response);
		if (signal.aborted) return;
		loaded = response.ok ? value : undefined;
		if (!response.ok) problem = value.message;
	} catch {
		if (signal.aborted) return;
		loaded = undefined;
		problem = "The job could not be read.";
	} finally {
		if (!signal.aborted) reading = undefined;
	}
}
onMount(() => {
	workspace.sends.visibleRepeat = job;
	if (offer) return;
	void read();
	let version = "";
	return activityPoller().subscribe(({ catalog, deletion, inputs, items, more }) => {
		const state = items.find((item) => item.job === job)?.state;
		const next = `${catalog} ${deletion} ${inputs} ${state ?? more}`;
		if (version && version !== next) void read();
		version = next;
	});
});

async function generate() {
	if (unavailable || !current || !("estimate" in current)) return;
	onhold?.();
	problem = "";
	accepted = "";
	const result = await workspace.sends.repeat(job, current);
	if (result) accepted = result.job;
}

async function edit(enhance = false) {
	if (editing) return;
	editing = true;
	problem = "";
	onhold?.();
	opening = new AbortController();
	const { signal } = opening;
	try {
		const result = await workspace.edit(job, signal);
		if (!result || signal.aborted) return;
		if ("message" in result) {
			problem = result.message;
			return;
		}
		const { output } = result;
		if (onfill && page.url.pathname === `/${output}`) onfill();
		else await goto(`/${output}${enhance && review ? `?enhancer=${review}` : ""}`);
	} catch {
		if (!signal.aborted) problem = "The draft could not be opened.";
	} finally {
		editing = false;
	}
}

const row = css({
	display: "flex",
	flexWrap: "wrap",
	alignItems: "center",
	gap: "0.35rem",
	minWidth: 0,
});
const message = css({ flexBasis: "100%", overflowWrap: "anywhere", fontSize: "0.85rem" });
</script>

<div class={row}>
	{#if !current && !problem}
		<span class={note} role="status">Checking job…</span>
	{:else if current && "estimate" in current}
		<button
			type="button"
			class={css({
				display: "inline-flex",
				alignItems: "center",
				gap: "0.5rem",
				minHeight: "44px",
				padding: "0.25rem 0.7rem",
				fontSize: "0.85rem",
				lineHeight: 1.25,
				textAlign: "start",
				_hover: { textDecoration: "underline" },
				_disabled: {
					background: "field",
					color: "muted",
					textDecoration: "none",
					cursor: "default",
				},
				"@media (max-width: 600px)": {
					gap: "0.25rem",
					paddingInline: "0.45rem",
					fontSize: "0.8rem",
				},
			})}
			title="Send one new job with the same request"
			aria-disabled={unavailable}
			onclick={generate}
		>
			<Icon name="again" />
			<span>
				{pending && !failed
					? pending.state === "retrying"
						? "Reconnecting…"
						: "Sending…"
					: "Generate again"}
				<span
					class={css({
						display: "block",
						fontSize: "0.8rem",
						fontWeight: 450,
						fontVariantNumeric: "tabular-nums",
					})}
				>
					{priceText(current.estimate, 1)}
				</span>
			</span>
		</button>
	{:else if current && "reason" in current && !compact}
		<p class={[note, message]}>{current.reason}</p>
	{/if}
	<button
		type="button"
		class={compact && current && "estimate" in current
			? [iconAction, css({ flex: "none", width: "44px" })]
			: [toolAction, css({ minHeight: "44px" })]}
		aria-label="Edit draft"
		title={current && "reason" in current
			? `Edit draft. ${current.reason}`
			: "Edit draft without sending"}
		disabled={editing || (!current && !problem)}
		onclick={() => edit()}
	>
		<Icon name="edit" />
		{#if !compact || !current || "reason" in current}
			Edit draft
		{/if}
	</button>
	{#if review}
		<button type="button" class={textAction} disabled={editing} onclick={() => edit(true)}>
			{review === "done" ? "Refine from result" : "Review prompt"}
		</button>
	{/if}
	{#if failed}
		<RepeatFailure {job} />
	{:else if problem}
		<p role="alert" class={message}>{problem}</p>
		{#if !current}
			<button type="button" class={textAction} onclick={read}>Try again</button>
		{/if}
	{:else if accepted}
		<p role="status" class={message}>
			<a href={filePage(accepted)} class={textAction}>Open new job</a>
		</p>
	{/if}
</div>
