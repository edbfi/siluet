<script lang="ts">
import { useDialog } from "@ark-ui/svelte/dialog";
import type { Snippet } from "svelte";
import type { ClassValue } from "svelte/elements";
import {
	dangerAction,
	dangerButton,
	dialog,
	secondaryButton,
} from "#lib/components/settings/settings-styles.ts";

/**
 * Asks before one destructive action, and has the button that leads to it unless something else does.
 * Render it inside the action's form: confirming
 * submits that form. Cancel takes focus first, and the dialog stays open while the action runs.
 * `other` stands beside the action, for another way to do it.
 */
let {
	open = $bindable(false),
	title,
	action,
	pending = false,
	error = null,
	trigger = dangerAction,
	other,
	children,
}: {
	open?: boolean;
	title: string;
	/** Labels the button that confirms, and the one that opens the dialog. */
	action: string;
	pending?: boolean;
	/** Why the last attempt failed. */
	error?: string | null;
	/** Style of the button that opens the dialog, or null when something else sets `open`. */
	trigger?: ClassValue | null;
	other?: { action: string; run: () => unknown };
	/** What will happen. */
	children: Snippet;
} = $props();
let cancel = $state<HTMLButtonElement>();

const id = $props.id();
const control = useDialog(() => ({
	id,
	open,
	role: "alertdialog",
	initialFocusEl: () => cancel ?? null,
	onOpenChange: (details) => {
		open = details.open;
	},
	closeOnEscape: !pending,
	closeOnInteractOutside: !pending,
}));
const triggerProps = $derived(control().getTriggerProps());
</script>

{#if trigger !== null}
	<button
		{...triggerProps}
		aria-controls={control().open ? triggerProps["aria-controls"] : undefined}
		type="button"
		class={trigger}
	>
		{action}
	</button>
{/if}
{#if control().open}
	<div {...control().getBackdropProps()} class={dialog.backdrop}></div>
	<div {...control().getPositionerProps()} class={dialog.positioner}>
		<div {...control().getContentProps()} class={dialog.content}>
			<h2 {...control().getTitleProps()} class={dialog.title}>{title}</h2>
			<div {...control().getDescriptionProps()} class={dialog.description}>
				{@render children()}
			</div>
			{#if error}
				<p class={dialog.error} role="alert">{error}</p>
			{/if}
			<div class={dialog.actions} data-pending={pending || undefined}>
				<button
					bind:this={cancel}
					type="button"
					class={secondaryButton}
					aria-disabled={pending}
					onclick={() => {
						if (!pending) open = false;
					}}
				>
					Cancel
				</button>
				{#if other}
					<button
						type="button"
						class={secondaryButton}
						aria-disabled={pending}
						onclick={() => {
							if (!pending) other.run();
						}}
					>
						{other.action}
					</button>
				{/if}
				<!-- aria-disabled keeps focus on the button while the form ignores a second submit. -->
				<button type="submit" class={dangerButton} aria-disabled={pending}>{action}</button>
			</div>
		</div>
	</div>
{/if}
