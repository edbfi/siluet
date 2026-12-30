<script lang="ts">
import { untrack } from "svelte";
import ConfirmDialog from "#lib/components/ConfirmDialog.svelte";
import Hint from "#lib/components/settings/Hint.svelte";
import {
	badges,
	secondaryAction,
	setting,
	settingsPanel,
} from "#lib/components/settings/settings-styles.ts";
import { amountText } from "#lib/core/price-text.ts";
import type { ProviderKeys } from "#lib/server/provider-keys.ts";
import { css } from "#styled-system/css";
import { enhance, type SubmitFunction } from "$app/forms";
import type { ActionData, PageData } from "./$types";

let { provider }: { provider: PageData["providers"][number] } = $props();
type Feedback = NonNullable<ActionData>;
let pending = $state<"connect" | "check" | "remove" | null>(null);
let message = $state("");
let problem = $state("");
let removing = $state(false);

const id = $props.id();
const states = {
	disconnected: { label: "Not connected", badge: badges.neutral },
	connected: { label: "Connected", badge: badges.success },
	unreadable: { label: "Enter the key again", badge: badges.warning },
};
const progress = { connect: "Checking the key…", check: "Checking the key…", remove: "Removing…" };
const time = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

type Balance = Awaited<ReturnType<ProviderKeys["balance"]>>;
/** Undefined while it is read, and null when the provider did not say. */
let balance = $state.raw<Balance>();
let reading: AbortController | undefined;
async function readBalance() {
	reading?.abort();
	reading = new AbortController();
	const { signal } = reading;
	balance = undefined;
	const answer = await fetch(`/settings/providers/${provider.id}/balance`, { signal })
		.then((response): Promise<Balance> | null => (response.ok ? response.json() : null))
		.catch(() => null);
	if (!signal.aborted) balance = answer;
}
const showsBalance = $derived(provider.hasBalance && provider.state === "connected");
$effect(() => {
	// Another key can belong to another account.
	void provider.checkedAt;
	if (showsBalance) untrack(readBalance);
	return () => reading?.abort();
});

const run =
	(action: "connect" | "check" | "remove"): SubmitFunction<Feedback, Feedback> =>
	({ cancel, formElement }) => {
		if (pending) return cancel();
		pending = action;
		message = problem = "";
		// The form is already read. A key does not stay on the page, whatever the answer.
		formElement.reset();
		return async ({ result, update }) => {
			await update();
			pending = null;
			if (result.type === "success") {
				message = result.data?.message ?? "";
				removing = false;
			} else if (result.type === "failure") problem = result.data?.message ?? "";
			else if (result.type === "error") problem = "The studio could not do this. Try again.";
		};
	};
</script>

<section
	class={[settingsPanel, css({ marginBlockEnd: "1.5rem" })]}
	aria-labelledby={`${id}-name`}
	aria-busy={pending !== null}
>
	<div class={setting.rows}>
		<div class={setting.row}>
			<div class={setting.text}>
				<div class={setting.title}>
					<h2 id={`${id}-name`}>{provider.name}</h2>
					<span class={states[provider.state].badge}>{states[provider.state].label}</span>
				</div>
				{#if provider.checkedAt}
					<p class={setting.para}>
						Key last accepted
						<time datetime={new Date(provider.checkedAt).toISOString()}
							>{time.format(provider.checkedAt)}</time
						>
					</p>
				{/if}
			</div>
			{#if provider.state === "connected"}
				<form method="POST" action="?/check" {@attach enhance(run("check"))}>
					<input type="hidden" name="provider" value={provider.id}>
					<button class={secondaryAction} type="submit" aria-disabled={!!pending}>Check key</button>
				</form>
			{/if}
		</div>
		{#if showsBalance}
			<div class={setting.row}>
				<div class={setting.text}>
					<div class={setting.title}>
						<h3>Balance</h3>
						<Hint label={`${provider.name} balance`}
							>Refresh to see what {provider.name} reports for this key.</Hint
						>
					</div>
					<p class={setting.para} aria-live="polite">
						{#if balance}
							{amountText(balance.amount, balance.currency)}
						{:else if balance === null}
							{provider.name}
							did not give your balance. Try again later.
						{:else}
							Reading…
						{/if}
					</p>
				</div>
				<button
					class={secondaryAction}
					type="button"
					aria-disabled={balance === undefined}
					onclick={() => balance !== undefined && readBalance()}
				>
					Refresh balance
				</button>
			</div>
		{/if}
		<div class={setting.row} data-stack>
			<div class={setting.text}>
				<div class={setting.title}>
					<h3 id={`${id}-key`}>API key</h3>
					<Hint label={`${provider.name} credentials`}
						>Use a key from {provider.name} for image and video jobs. Set up text separately in
						Prompt enhancer.</Hint
					>
				</div>
				<p class={setting.para} id={`${id}-help`}>
					Siluet checks the key with {provider.name} and stores it encrypted on this computer.
				</p>
			</div>
			<form method="POST" action="?/connect" {@attach enhance(run("connect"))}>
				<input type="hidden" name="provider" value={provider.id}>
				<div class={setting.control}>
					<input
						type="password"
						name="key"
						autocomplete="off"
						spellcheck="false"
						required
						readonly={!!pending}
						aria-labelledby={`${id}-key`}
						aria-describedby={`${id}-help`}
					>
					<button class={setting.action} type="submit" aria-disabled={!!pending}>
						{provider.state === "connected" ? "Replace key" : "Connect"}
					</button>
				</div>
			</form>
		</div>
		{#if provider.state !== "disconnected"}
			<div class={setting.row}>
				<div class={setting.text}>
					<div class={setting.title}>
						<h3>Remove key</h3>
						<Hint label={`removing the ${provider.name} key`}
							>To revoke the key everywhere, delete it at {provider.name} too.</Hint
						>
					</div>
					<p class={setting.para}>Siluet deletes the key from this computer.</p>
				</div>
				<form method="POST" action="?/remove" {@attach enhance(run("remove"))}>
					<input type="hidden" name="provider" value={provider.id}>
					<ConfirmDialog
						bind:open={removing}
						title={`Remove the ${provider.name} key?`}
						action="Remove key"
						pending={pending === "remove"}
						error={removing && problem ? problem : null}
					>
						<p>Siluet cannot use {provider.name} until you connect a key again.</p>
					</ConfirmDialog>
				</form>
			</div>
		{/if}
	</div>
	<p class={[setting.band, setting.para]} role="status">
		{pending ? progress[pending] : message}
	</p>
	<p class={[setting.band, setting.alert]} role="alert">{removing ? "" : problem}</p>
</section>
