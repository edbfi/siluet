<script lang="ts">
import ConfirmDialog from "#lib/components/settings/ConfirmDialog.svelte";
import {
	badges,
	secondaryAction,
	setting,
	settingsPanel,
} from "#lib/components/settings/settings-styles.ts";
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
				<form method="POST" action="?/check" use:enhance={run("check")}>
					<input type="hidden" name="provider" value={provider.id}>
					<button class={secondaryAction} type="submit" aria-disabled={!!pending}>Check key</button>
				</form>
			{/if}
		</div>
		<div class={setting.row} data-stack>
			<div class={setting.text}>
				<div class={setting.title}><h3 id={`${id}-key`}>API key</h3></div>
				<p class={setting.para} id={`${id}-help`}>
					Siluet checks the key with {provider.name} and stores it encrypted on this computer.
				</p>
			</div>
			<form method="POST" action="?/connect" use:enhance={run("connect")}>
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
					<div class={setting.title}><h3>Remove key</h3></div>
					<p class={setting.para}>Siluet deletes the key from this computer.</p>
				</div>
				<form method="POST" action="?/remove" use:enhance={run("remove")}>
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
