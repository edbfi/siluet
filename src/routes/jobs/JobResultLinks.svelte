<script lang="ts">
import { onDestroy } from "svelte";
import { createNotices } from "#lib/shared/owner/notices.ts";
import { sessionClient } from "#lib/shared/owner/session-client.ts";
import { css } from "#styled-system/css";
import { beforeNavigate } from "$app/navigation";
import { styles } from "./jobs-styles.ts";
import { discloseLink, linkMessage, type ResultFile } from "./result-link.ts";

let { id, files, now }: { id: string; files: readonly ResultFile[]; now: number } = $props();

let active = $state.raw<ReturnType<typeof discloseLink>>();
let text = $state("");
let notice = $state("");
let preview = $state<HTMLParagraphElement>();
let at = $state(0);
const time = $derived(Math.max(at, now));

// A late timer or a local clock behind the server cannot extend a disclosure.
const clock = $derived.by(() => {
	const start = now;
	const mounted = performance.now();
	return () => Math.max(Date.now(), start + performance.now() - mounted);
});
function close() {
	active?.close();
	active = undefined;
	text = notice = "";
}
beforeNavigate(close);
onDestroy(close);

$effect.pre(() => {
	let timer: number;
	function check() {
		const current = clock();
		at = current;
		const next = Math.min(
			...files
				.filter((f) => f.state === "available" && f.deadline > current)
				.map((f) => f.deadline),
		);
		// The retention window can exceed the browser's maximum timeout.
		if (next < Infinity) timer = window.setTimeout(check, Math.min(next - current, 2_147_483_647));
	}
	check();
	return () => clearTimeout(timer);
});

function matches(file: ResultFile, other: ResultFile) {
	return (
		file.position === other.position &&
		file.role === other.role &&
		file.revision === other.revision &&
		file.deadline === other.deadline &&
		file.kind === other.kind &&
		file.state === other.state
	);
}

const opened = $derived.by(() => {
	const link = active;
	return link && files.find((file) => matches(file, link.file));
});
$effect.pre(() => {
	if (active && (active.id !== id || !opened || opened.deadline <= time)) close();
});

async function toggle(file: ResultFile) {
	const hiding = opened === file;
	close();
	if (hiding) return;

	const client = sessionClient();
	const { installation, remountKey } = client;
	const unchanged = client.watchSession();
	const job = id;
	if (!installation || client.mode !== "bound") return;
	const link = discloseLink(id, file, () =>
		job === id && !client.leaving && client.remountKey === remountKey && unchanged()
			? clock()
			: null,
	);
	active = link;
	const notices = createNotices(installation, close);
	link.signal.addEventListener("abort", notices.close);
	notice = "Loading provider link…";
	const value = await link.show();
	if (active !== link) return;
	if (value === undefined) return close();
	text = value;
	notice = value ? "" : "Provider link unavailable";
}

async function copy() {
	const link = active;
	if (!link) return;
	const copied = await link.copy((value) => navigator.clipboard.writeText(value));
	if (active !== link) return;
	if (copied === undefined) return close();
	notice = copied ? "Link copied" : "Copy failed. Copy the selected link manually.";
	if (!copied && preview) window.getSelection()?.selectAllChildren(preview);
}
</script>

<svelte:window onpagehide={close} />
<svelte:document
	onvisibilitychange={() => {
		if (document.hidden) close();
	}}
/>

<!-- biome-ignore lint/a11y/noRedundantRoles: Safari needs a role when list markers are hidden. -->
<ul class={styles.slots} role="list" aria-label="Provider links">
	{#each files as file (file.position + file.role)}
		{@const open = opened === file}
		{@const label = `link-${id}-${file.position}-${file.role}`}
		<li class={css({ display: "grid", gap: "0.5rem", paddingBlock: "0.5rem" })}>
			<p class={styles.meta} id={label}>
				<strong>{file.label}{file.role === "alternate" ? " · Alternate" : ""}</strong> ·
				{file.local ? `${file.local} · ` : ""}{linkMessage(file, time)}
			</p>
			{#if file.state === "available" && file.deadline > time}
				<div class={styles.actions}>
					<button
						class={styles.button}
						type="button"
						aria-expanded={open}
						aria-describedby={label}
						onclick={() => toggle(file)}
					>
						{open ? "Hide provider link" : "Show provider link"}
					</button>
					{#if open && text}
						<button class={styles.button} type="button" aria-describedby={label} onclick={copy}>
							Copy link
						</button>
					{/if}
				</div>
				{#if open}
					{#if text}
						<p class={styles.note}>
							Anyone with this link may get the file. Paste it into a browser to view it. The
							destination sees your visit. Your clipboard and browser history may keep the link.
						</p>
						<p
							class={css({ overflowWrap: "anywhere", whiteSpace: "pre-wrap", userSelect: "all" })}
							bind:this={preview}
							translate="no"
						>
							{text}
						</p>
					{/if}
					{#if notice}
						<p class={styles.meta} role="status">{notice}</p>
					{/if}
				{/if}
			{/if}
		</li>
	{/each}
</ul>
