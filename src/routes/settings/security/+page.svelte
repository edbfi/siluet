<script lang="ts">
import { onDestroy, onMount } from "svelte";
import Hint from "#lib/components/settings/Hint.svelte";
import { setting, settingsPanel } from "#lib/components/settings/settings-styles.ts";
import { sessionClient } from "#lib/session/session-client.ts";
import { textAction } from "#lib/styles/controls.ts";
import { css } from "#styled-system/css";
import { enhance, type SubmitFunction } from "$app/forms";
import { page } from "$app/state";
import type { PageProps } from "./$types";
import LockAfter from "./LockAfter.svelte";

let { data, form }: PageProps = $props();
const result = $derived(form ?? data.candidate);
const panel = css({
	display: "grid",
	gap: "1rem",
	paddingBlock: "var(--pad)",
	gridTemplateColumns: "minmax(0, 1fr)",
	"& p": { color: "muted", fontSize: "0.95rem" },
	"& p[role=alert]": { color: "danger" },
});
const fields = css({
	display: "grid",
	gap: "1rem",
	maxWidth: "26rem",
	gridTemplateColumns: "minmax(0, 1fr)",
	"& label": { display: "grid", gap: "0.4rem", fontSize: "0.875rem", fontWeight: 650 },
	"& :is(select,input)": {
		width: "100%",
		minWidth: 0,
		minHeight: "44px",
		fontWeight: 450,
		fontSize: "0.95rem",
	},
});
const manual = css({ overflowWrap: "anywhere", userSelect: "all", fontFamily: "monospace" });
const banner = css({
	padding: "0.75rem 1rem",
	borderRadius: "0.5rem",
	backgroundColor: "field",
	border: "1px solid {colors.line}",
});

// sessionStorage names this tab's candidate by its digest, so a reload can offer Resume.
const candidateKey = "siluet-security-candidate";
let saved = $state<string | null>(null);
let submitting = $state(false);
let mounted = true;
let secretArea = $state<HTMLElement>();
const offerQuery = $derived(data.offer ? "&offer" : "");
$effect(() => {
	const shown =
		result?.kind === "candidate"
			? result.digest
			: result?.kind === "error" && result.proof
				? result.proof
				: null;
	try {
		if (shown) sessionStorage.setItem(candidateKey, shown);
		else if (result?.kind === "changed" || (page.url.searchParams.has("resume") && !data.candidate))
			sessionStorage.removeItem(candidateKey);
		saved = sessionStorage.getItem(candidateKey);
	} catch {}
});
/** Clear a shown candidate when the page goes, so history cannot reveal its seed. */
function forget() {
	if (!secretArea?.childElementCount) return;
	secretArea.replaceChildren();
	sessionClient().registerDestination(`/settings/security${data.offer ? "?offer" : ""}`);
}
onMount(() => {
	window.addEventListener("pagehide", forget);
	return () => window.removeEventListener("pagehide", forget);
});
onDestroy(() => {
	mounted = false;
});

const submit: SubmitFunction = ({ cancel }) => {
	if (submitting) return cancel();
	submitting = true;
	const client = sessionClient();
	const from = location.href;
	client.beginSecurity();
	const release = client.keepPage();
	return async ({ result: outcome, update }) => {
		try {
			if (outcome.type === "success" && outcome.data?.kind === "changed") {
				// Codes go to the dialog only, never into the form result.
				const changed = outcome.data as { sessionId: string; codes?: string[] };
				const codes = changed.codes ?? [];
				Reflect.deleteProperty(changed, "codes");
				const isAdopted = client.settleSecurity(
					{ sessionId: changed.sessionId, codes },
					mounted,
					from,
				);
				release();
				if (isAdopted) await update({ reset: true });
				return;
			}
			client.settleSecurity(null, mounted, from);
			const isHere = mounted;
			release();
			if (isHere) await update({ reset: false });
		} finally {
			submitting = false;
		}
	};
};
const choices = [
	["replace", "Replace authenticator"],
	["regenerate", "Get new backup codes"],
	["disable", "Turn off authenticator"],
] as const;
</script>
<svelte:head><title>Security · Settings · Siluet</title></svelte:head>
<div class={[settingsPanel, setting.rows]}>
	{#if !data.offer}
		<section class={setting.row} aria-labelledby="password-title">
			<div class={setting.text}>
				<div class={setting.title}><h2 id="password-title">Password</h2></div>
				<p class={setting.para}>
					Opens your studio. An old copy of your data still opens with the password it had then.
				</p>
			</div>
			<a class={textAction} href="/settings/security/password">Change password</a>
		</section>
		<section class={setting.row} aria-labelledby="recovery-key-title">
			<div class={setting.text}>
				<div class={setting.title}><h2 id="recovery-key-title">Recovery key</h2></div>
				<p class={setting.para}>
					24 words that replace a forgotten password. Without your password and your recovery key,
					nobody can open your studio.
				</p>
			</div>
			<a class={textAction} href="/settings/security/recovery-key">New recovery key</a>
		</section>
		<LockAfter minutes={data.lockAfter} />
	{/if}
	<section class={panel} aria-labelledby="security-title">
		<div class={setting.title}>
			<h2
				id="security-title"
				tabindex="-1"
				{@attach (node) => {
					// Only after an action's result: a navigation keeps the focus SvelteKit gave it.
					if (result?.kind === "changed") node.focus();
				}}
			>
				Two-step sign-in
			</h2>
			<Hint label="two-step sign-in"
				>A backup code replaces your authenticator once. It does not replace your password.</Hint
			>
		</div>
		{#if result?.kind === "error"}
			<p role="alert" tabindex="-1" {@attach (node) => node.focus()}>{result.message}</p>
		{/if}
		{#if result?.kind === "changed"}
			<div class={banner} role="status">
				<p>Security updated. Other sessions have been signed out.</p>
				{#if data.offer}
					<a href="/settings/privacy?offer">Continue to Privacy</a>
				{/if}
			</div>
		{/if}
		{#if result?.kind === "candidate" ||
			(result?.kind === "error" && result.proof && result.action)}
			<div
				bind:this={secretArea}
				class={css({ display: "grid", gap: "1rem", "& h3": { margin: 0, fontSize: "1rem" } })}
			>
				{#if result.kind === "candidate"}
					<h3 tabindex="-1" {@attach (node) => node.focus()}>Connect your authenticator</h3>
					<p>Scan the QR code or enter this setup key manually.</p>
					<img
						class={css({ width: "14rem", maxWidth: "100%", imageRendering: "pixelated" })}
						src={result.qr}
						alt="Authenticator setup QR code"
					>
					<p class={manual}><code>{result.manual}</code></p>
				{/if}
				<form class={fields} method="POST" {@attach enhance(submit)}>
					<input type="hidden" name="change" value={result.action}>
					<input
						type="hidden"
						name="proof"
						value={result.kind === "candidate" ? result.digest : result.proof}
					>
					<label
						>New authenticator code<input
							name="code"
							required
							inputmode="numeric"
							autocomplete="one-time-code"
							pattern={"[0-9]{6}"}
							maxlength="6"
						></label
					>
					<button type="submit" disabled={submitting}>Confirm authenticator</button>
				</form>
			</div>
			<a href={data.offer ? "/settings/security?offer" : "/settings/security"}
				>Return to Security</a
			>
		{:else}
			{#if saved && !data.candidate}
				<a href={`/settings/security?resume=${saved}${offerQuery}`}>Resume authenticator setup</a>
			{/if}
			{#if data.enabled}
				<p>
					Authenticator on · {data.remaining} backup
					{data.remaining === 1 ? "code" : "codes"} remaining.
				</p>
				{#if data.remaining === 1}
					<p>This is your last backup code. Get new ones after you use it.</p>
				{/if}
			{:else}
				<p>Add an authenticator to require a one-time code when you sign in.</p>
			{/if}
			<form class={fields} method="POST" {@attach enhance(submit)}>
				<label
					>Current password<input
						type="password"
						name="password"
						required
						autocomplete="current-password"
					></label
				>
				{#if data.enabled}
					<label
						>Authenticator or backup code<input
							name="code"
							required
							autocomplete="one-time-code"
							spellcheck="false"
						></label
					>
					<label
						>Security action<select name="change">
							{#each choices as [value, label] (value)}
								<option {value}>{label}</option>
							{/each}
						</select></label
					>
					<button type="submit" disabled={submitting}>Continue</button>
				{:else}
					<input type="hidden" name="change" value="enable">
					<button type="submit" disabled={submitting}>Set up authenticator</button>
				{/if}
			</form>
			{#if data.offer && !data.enabled && result?.kind !== "changed"}
				<a href="/settings/privacy?offer">Skip for now</a>
			{/if}
		{/if}
	</section>
</div>
