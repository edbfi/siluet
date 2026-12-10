<script lang="ts">
import { onMount, untrack } from "svelte";
import { applyAction, enhance } from "$app/forms";
import type { PageProps } from "./$types";

let { data, form }: PageProps = $props();
// The stored value and revision this tab last saw. A save or a conflict updates them in place.
let stored = $state.raw(untrack(() => ({ enabled: data.enabled, revision: data.revision })));
let enabled = $state(untrack(() => data.enabled));
let status = $state<string | null>(null);
let enhanced = $state(false);
let pending = $state(false);
let element: HTMLFormElement;
$effect(() => {
	// A full load (no-JS submission or navigation) brings the stored value.
	stored = { enabled: data.enabled, revision: data.revision };
	enabled = data.enabled;
});
$effect(() => {
	if (form && "revision" in form && typeof form.revision === "number") {
		stored = { enabled: !!form.enabled, revision: form.revision };
		enabled = !!form.enabled;
	}
	status = form?.message ?? null;
});
onMount(() => {
	enhanced = true;
});
async function readStored() {
	const response = await fetch("/settings/privacy/state", { cache: "no-store" }).catch(() => null);
	const value: { enabled?: unknown; revision?: unknown } | null = response?.ok
		? await response.json().catch(() => null)
		: null;
	return typeof value?.enabled === "boolean" &&
		typeof value.revision === "number" &&
		Number.isSafeInteger(value.revision)
		? { enabled: value.enabled, revision: value.revision }
		: null;
}
</script>

<svelte:head><title>Privacy · Settings · Siluet</title></svelte:head>
<section class="studio-panel settings__panel" aria-labelledby="metadata-title">
	<form
		method="POST"
		bind:this={element}
		use:enhance={() => {
			pending = true;
			return async ({ result }) => {
				// A sign-in redirect or an access error replaces the page. Any other error, a lost
				// answer included, may follow a committed save, so the setting is read below.
				if (
					result.type === "redirect" ||
					(result.type === "error" &&
						typeof result.error === "object" &&
						result.error !== null &&
						"recoveryRequired" in result.error)
				) {
					pending = false;
					return applyAction(result);
				}
				const saved = (
					(result.type === "success" || result.type === "failure") && result.data ? result.data : {}
				) as { enabled?: boolean; revision?: number; message?: string };
				if (typeof saved.revision === "number") {
					stored = { enabled: !!saved.enabled, revision: saved.revision };
					enabled = stored.enabled;
					status = saved.message ?? null;
					pending = false;
					return;
				}
				// With no stored value in the answer the save may still have committed, so
				// read it. Outside the offer the switch shows it; the offer keeps the choice
				// until Continue.
				const current = await readStored();
				pending = false;
				if (!current) {
					status =
						"Siluet could not confirm whether this setting was saved. Reload Settings to check.";
					return;
				}
				// The stored value matches the choice: saved, or already stored (a kept default).
				const committed = current.enabled === enabled;
				stored = current;
				if (!data.offer) enabled = stored.enabled;
				status = committed
					? "Saved."
					: (saved.message ?? "Siluet could not save this setting. Try again.");
			};
		}}
	>
		<input type="hidden" name="expectedRevision" value={stored.revision}>
		<div class="settings__row">
			<div class="settings__text">
				<div class="settings__title">
					<h2 id="metadata-title">Remove metadata before upload</h2>
				</div>
				<p id="attached-files-effect" class="settings__para">
					{#if enabled}
						Siluet sends only a cleaned private copy, without location, camera, authorship or
						AI-source tags. An embedded color profile stays; its creator, copyright and device
						fields can survive.
					{:else}
						Siluet sends each file exactly as attached, including that metadata. Files are still
						checked on this computer first.
					{/if}
				</p>
				<p id="attached-files-review" class="settings__para">
					Changing this needs a new Review; jobs already queued keep the file they reviewed.
				</p>
			</div>
			<label class="settings__toggle">
				<input
					class="setting-switch"
					type="checkbox"
					role="switch"
					aria-checked={enabled}
					name="enabled"
					bind:checked={enabled}
					aria-labelledby="metadata-title"
					aria-describedby="attached-files-effect attached-files-review"
					disabled={pending}
					onchange={() => {
						if (!data.offer) element.requestSubmit();
					}}
				>
				<span aria-hidden="true">{enabled ? "On" : "Off"}</span>
			</label>
		</div>
		{#if data.offer || !enhanced}
			<div class="settings__band">
				{#if data.offer}
					<button class="settings__action" type="submit" disabled={pending}>
						Continue to studio
					</button>
				{:else}
					<button class="settings__action" type="submit">Save</button>
				{/if}
			</div>
		{/if}
		<p class="settings__para settings__band" role="status">{status ?? ""}</p>
	</form>
</section>
