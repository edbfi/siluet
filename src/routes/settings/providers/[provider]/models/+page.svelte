<script lang="ts">
import { models, secondaryAction, setting } from "#lib/components/settings/settings-styles.ts";
import { disconnectedText, listingCaveat } from "#lib/shared/providers/inventory.ts";
import { refreshAll } from "$app/navigation";
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
// A section's outcome is announced only after its own Check again, until the key changes.
type InventoryScope = "image" | "video";
type InventoryFeedback = { ok: boolean; message: string };
const inventoryFeedback = $state<Partial<Record<InventoryScope, InventoryFeedback>>>({});
const checkingInventory = $state<Partial<Record<InventoryScope, boolean>>>({});
const inventorySections = [
	{ scope: "image", title: "Image models", action: "Check again: image models" },
	{ scope: "video", title: "Video models", action: "Check again: video models" },
] as const;
const statusWords = { listed: "listed", absent: "absent", unknown: "unknown" };

async function checkInventory(scope: InventoryScope) {
	if (checkingInventory[scope]) return;
	checkingInventory[scope] = true;
	try {
		const response = await fetch("/providers/inventory", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ scope }),
		});
		const answer: { outcome?: string; ok?: boolean; message?: string } | null = await response
			.json()
			.catch(() => null);
		if (answer?.outcome === "recorded" || answer?.outcome === "superseded") await refreshAll();
		// A recorded check shows its section's refreshed line; any other answer says why.
		inventoryFeedback[scope] = {
			ok: answer?.ok === true,
			message:
				answer?.outcome === "recorded"
					? ""
					: typeof answer?.message === "string"
						? answer.message
						: "The model check is unavailable. Try again.",
		};
	} catch {
		inventoryFeedback[scope] = { ok: false, message: "The model check is unavailable. Try again." };
	} finally {
		delete checkingInventory[scope];
	}
}
</script>

<svelte:head><title>ToAPIs models · Settings · Siluet</title></svelte:head>

{#if data.inventory}
	<p class={[setting.para, setting.band]}>{listingCaveat}</p>
	<div class={setting.rows}>
		{#each inventorySections as section (section.scope)}
			{@const current = data.inventory[section.scope]}
			{@const announced = inventoryFeedback[section.scope]}
			<section class={setting.row} aria-labelledby={`inventory-${section.scope}`}>
				<div class={setting.text}>
					<div class={setting.title}>
						<h3 id={`inventory-${section.scope}`}>{section.title}</h3>
					</div>
					<p
						class={announced && !announced.ok ? setting.alert : setting.para}
						role={announced ? (announced.ok ? "status" : "alert") : undefined}
					>
						{announced?.message || current.line}
					</p>
				</div>
				<div class={setting.control}>
					<button
						type="button"
						class={secondaryAction}
						aria-label={checkingInventory[section.scope]
							? section.action.replace("Check again", "Checking")
							: section.action}
						aria-disabled={!!checkingInventory[section.scope]}
						onclick={() => checkInventory(section.scope)}
					>
						{checkingInventory[section.scope] ? "Checking…" : "Check again"}
					</button>
				</div>
				<details class={models.disclosure}>
					<summary>Every ToAPIs {section.scope} model ({current.models.length})</summary>
					<ul class={models.list}>
						<!-- The model Studio ships comes first. -->
						{#each current.models as model, index (model.id)}
							<li>
								<span
									><code>{model.id}</code>{#if index === 0}
										<span class={setting.para}> · in Studio</span>
									{/if}</span
								>
								<span class={models.word} data-status={model.status}
									>{statusWords[model.status]}</span
								>
							</li>
						{/each}
					</ul>
				</details>
			</section>
		{/each}
	</div>
{:else}
	<p class={[setting.para, setting.band]}>
		{disconnectedText}
		<a href="/settings/providers/toapis" data-sveltekit-reset="false">Connect ToAPIs</a>
	</p>
{/if}
