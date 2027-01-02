<script lang="ts">
import { tick } from "svelte";
import ConfirmDialog from "#lib/components/ConfirmDialog.svelte";
import Icon from "#lib/components/Icon.svelte";
import Select from "#lib/components/Select.svelte";
import { secondaryAction, setting } from "#lib/components/settings/settings-styles.ts";
import {
	type CleanupPreview,
	maxRetentionDays,
	type RetentionKind,
	type StorageSummary,
} from "#lib/core/retention.ts";
import { sizeText, timeText } from "#lib/jobs/words.ts";
import { readRefusal } from "#lib/session/refusal.ts";
import { textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { refreshAll } from "$app/navigation";

let {
	kind,
	name,
	summary,
}: {
	kind: RetentionKind;
	name: string;
	summary: StorageSummary[RetentionKind];
} = $props();

const id = $props.id();
const duration = (days: number) => (days === 1 ? "1 day" : `${days} days`);
const presets = [7, 30, 90, 365];
type Mode = "configure" | "clean";
let mode = $state<Mode>();
let selected = $state("");
let custom = $state<number>();
let pending = $state(false);
let message = $state("");
let problem = $state("");
let preview = $state<CleanupPreview>();
let editor = $state<HTMLFormElement>();
let opener: HTMLButtonElement;
const days = $derived(
	selected === "custom"
		? custom
		: selected === "manual"
			? null
			: selected === "drafts"
				? 0
				: Number(selected),
);
const automatic = $derived(mode === "configure");
const running = $derived(summary.remaining > 0 && !summary.failed);

const amount = $derived(
	`${summary.count.toLocaleString("en-US")} ${summary.count === 1 ? "item" : "items"}`,
);

async function edit(button: HTMLButtonElement, next: Mode) {
	opener = button;
	preview = undefined;
	mode = next;
	message = problem = "";
	const current = summary.days;
	custom = current ?? undefined;
	selected =
		current === null
			? next === "clean"
				? "0"
				: "manual"
			: presets.includes(current)
				? String(current)
				: "custom";
	await tick();
	editor?.querySelector("select")?.focus();
}

function close() {
	mode = undefined;
	preview = undefined;
	void tick().then(() => opener.focus());
}

async function submit() {
	if (pending || !mode || days === undefined) return;
	pending = true;
	problem = message = "";
	const action = preview || days === null ? mode : "preview";
	try {
		const response = await fetch("/settings/storage/cleanup", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({
				action,
				kind,
				days,
				expected: preview,
				includeDrafts: selected === "drafts",
			}),
		});
		if (!response.ok) {
			problem = (await readRefusal(response)).message;
			preview = undefined;
			return;
		}
		if (action === "preview") {
			const review: CleanupPreview = await response.json();
			if (!automatic && !review.count)
				message = review.held
					? `Drafts protect ${review.held} ${review.held === 1 ? "input" : "inputs"}. Closed tabs can take a minute to release them.`
					: "Nothing to clean up.";
			else preview = review;
			return;
		}
		await refreshAll();
		close();
		if (!summary.failed && !running)
			message = action === "configure" ? "Rule saved." : "Cleanup complete.";
	} catch {
		preview = undefined;
		problem = "Could not check storage. Refresh before trying again.";
	} finally {
		pending = false;
	}
}
</script>

<section class={setting.row} aria-labelledby={id}>
	<div class={setting.text}>
		<div class={setting.title}><h2 {id}>{name}</h2></div>
		<p class={[setting.para, css({ fontVariantNumeric: "tabular-nums" })]}>
			{kind === "events" ? `${amount} of 5,000` : `${amount}, ${sizeText(summary.bytes)}`}
			{#if summary.lastRun}
				· Last cleanup {timeText(summary.lastRun)}
			{/if}
		</p>
		{#if summary.failed}
			<p class={setting.alert} role="alert">
				Cleanup paused with {summary.remaining} remaining. Siluet will retry automatically.
			</p>
		{/if}
		<p class={setting.para} role="status">
			{running ? `Cleaning up… ${summary.remaining} remaining.` : message}
		</p>
		<p class={setting.alert} role="alert">{problem}</p>
	</div>
	<div
		class={css({
			display: "flex",
			alignItems: "center",
			flexWrap: "wrap",
			gap: "0.25rem 1.25rem",
			justifyContent: "space-between",
		})}
	>
		<button
			class={[textAction, css({ gap: "0.4rem" })]}
			aria-label={`Retention for ${name}: ${summary.days ? duration(summary.days) : "Manual only"}`}
			type="button"
			disabled={pending || running}
			aria-expanded={automatic}
			onclick={(event) => edit(event.currentTarget, "configure")}
		>
			{summary.days ? `Keep for ${duration(summary.days)}` : "Manual only"} <Icon name="edit" />
		</button>
		<button
			class={secondaryAction}
			type="button"
			disabled={pending || running}
			aria-expanded={mode === "clean"}
			onclick={(event) => edit(event.currentTarget, "clean")}
		>
			Clean now
		</button>
	</div>
	{#if mode}
		<form
			bind:this={editor}
			class={[setting.control, css({ gridColumn: "1 / -1", gap: "0.75rem" })]}
			onsubmit={(event) => {
				event.preventDefault();
				void submit();
			}}
		>
			<label for={`${id}-age`}>{automatic ? "Keep for" : "Remove"}</label>
			<Select
				id={`${id}-age`}
				value={selected}
				disabled={pending}
				onchange={(event) => {
					selected = event.currentTarget.value;
					message = problem = "";
				}}
			>
				{#if !automatic}
					<option value="0">All eligible items</option>
					{#if kind === "inputs"}
						<option value="drafts">All, including draft inputs</option>
					{/if}
				{:else if kind !== "events"}
					<option value="manual">Manual only</option>
				{/if}
				{#each presets as age (age)}
					<option value={String(age)}>{automatic ? "" : "Older than "}{duration(age)}</option>
				{/each}
				<option value="custom">{automatic ? "Custom" : "Older than…"}</option>
			</Select>
			{#if selected === "custom"}
				<label
					class={css({
						display: "inline-flex",
						alignItems: "center",
						gap: "0.5rem",
						"& input": { width: "7rem" },
					})}
				>
					<input
						type="number"
						min="1"
						max={maxRetentionDays}
						bind:value={custom}
						required
						disabled={pending}
					>
					days
				</label>
			{/if}
			<button
				type="submit"
				class={setting.action}
				disabled={pending || (automatic && days === summary.days)}
			>
				{pending ? "Checking…" : days === null ? "Save rule" : "Review"}
			</button>
			<button type="button" class={textAction} disabled={pending} onclick={close}>Cancel</button>
			<ConfirmDialog
				bind:open={
					() => !!preview,
					(open) => {
						if (!open) preview = undefined;
					}
				}
				trigger={null}
				{pending}
				title={automatic ? `Auto-delete ${name.toLowerCase()}?` : `Clean up ${name.toLowerCase()}?`}
				action={automatic ? "Save rule" : "Delete items"}
			>
				{#if preview}
					{#if automatic && days}
						<p>
							Siluet will delete {name.toLowerCase()} older than {duration(days)} at each cleanup.
						</p>
					{/if}
					<p>
						{preview.count} {preview.count === 1 ? "item is" : "items are"} eligible now{kind ===
						"events"
							? "."
							: `, about ${sizeText(preview.bytes)}.`}
					</p>
					{#if preview.repeats}
						<p>
							{preview.repeats === 1 ? "1 job" : `${preview.repeats} jobs`} will lose saved material
							needed to generate again.
						</p>
					{/if}
					{#if preview.includeDrafts}
						<p>Open drafts in any tab may need files attached again. Active jobs are protected.</p>
					{:else if kind === "inputs"}
						<p>
							Active jobs are skipped. Drafts protect
							{preview.held
								? `${preview.held} ${preview.held === 1 ? "input" : "inputs"}`
								: "attached inputs"}
							for up to seven days.
						</p>
					{:else if kind === "prompts"}
						<p>
							Active jobs keep their prompts. Messages that may quote deleted prompts are hidden.
						</p>
					{:else if kind !== "events"}
						<p>Items still needed by active jobs are skipped.</p>
					{/if}
					<p>Deleted items cannot be recovered.</p>
				{/if}
			</ConfirmDialog>
		</form>
	{/if}
</section>
