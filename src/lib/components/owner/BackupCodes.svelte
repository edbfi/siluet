<script lang="ts">
import type { CodesNotice } from "#lib/session/session-client.ts";
import { css } from "#styled-system/css";
import StayingDialog from "./StayingDialog.svelte";

/** Newly issued backup codes, shown until Done. */
let { codes, notice, ondone }: { codes: string[]; notice: CodesNotice; ondone: () => void } =
	$props();
let done = $state<HTMLButtonElement>();

const content = css({
	"& > * + *": { marginBlockStart: "1rem" },
	"& ul": {
		display: "grid",
		gap: "0.5rem",
		listStylePosition: "inside",
		"& li::marker": { color: "accent" },
		overflowWrap: "anywhere",
		userSelect: "all",
		fontFamily: "monospace",
		padding: "1rem",
		background: "field",
		borderRadius: "8px",
		fontSize: "clamp(0.8125rem, 2.6vw, 0.9375rem)",
		marginBlockEnd: 0,
	},
	"& button": { width: "100%", minBlockSize: "2.875rem" },
});
const caveat = css({ color: "warning", fontWeight: 650 });
</script>

<StayingDialog titleId="backup-codes-title" first={() => done}>
	<div class={content}>
		<h2 id="backup-codes-title">Save your backup codes</h2>
		<p>
			A backup code replaces your authenticator once. Keep these ten somewhere private. They are
			shown only now.
		</p>
		{#if notice === "replaced"}
			<p class={caveat} role="alert">
				A later Security change replaced these codes. Do not keep these.
			</p>
		{:else if notice === "signed-out" || notice === "changed"}
			<p class={caveat} role="alert">
				{notice === "signed-out" ? "Signed out." : "Session changed."} These codes hold only if
				two-step sign-in has not changed since.
			</p>
		{/if}
		<ul>
			{#each codes as code (code)}
				<li>{code}</li>
			{/each}
		</ul>
		<button bind:this={done} type="button" onclick={ondone}>Done</button>
	</div>
</StayingDialog>
