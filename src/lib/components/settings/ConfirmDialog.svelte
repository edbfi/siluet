<script lang="ts">
import { useDialog } from "@ark-ui/svelte/dialog";
import type { Snippet } from "svelte";
import { dangerButton, dialog, secondaryButton } from "#lib/components/settings/settings-styles.ts";

/**
 * Confirms one destructive action (docs/SPEC-settings.md "Accessibility"). Render it inside the
 * action's form: the confirm button submits that form. Cancel takes focus first, and focus
 * returns to the trigger, or to `fallback` if a refresh disabled it. Without a `trigger`, the
 * caller opens it, such as a switch turned off, and focus returns to `returnFocus`. The dialog
 * stays open while the action runs. Its classes come from the confirmDialog recipe
 * (src/lib/shared/styles/settings-recipes.ts).
 */
let {
	open = $bindable(false),
	title,
	trigger,
	triggerClass,
	disabled = false,
	describedBy,
	fallback,
	confirm,
	pendingLabel,
	pending = false,
	error = null,
	returnFocus,
	onCancel,
	children,
}: {
	open?: boolean;
	title: string;
	/** The trigger's label; without one, the caller opens the dialog. */
	trigger?: string;
	triggerClass?: string;
	/** Turns off the trigger and the confirm button (the form must ignore its submit); Cancel stays. */
	disabled?: boolean;
	/** The ID of the trigger's description, such as why it is disabled. */
	describedBy?: string;
	/** The ID of an element (`tabindex="-1"`) that takes focus on close if the trigger is disabled. */
	fallback?: string;
	/** The confirm button's label. */
	confirm: string;
	/** Its label while the action runs. */
	pendingLabel: string;
	/** While true, both buttons are inert and nothing closes the dialog. */
	pending?: boolean;
	/** A failure shown in the dialog as an alert. */
	error?: string | null;
	/** Where focus returns without a trigger. */
	returnFocus?: () => HTMLElement | null;
	/** Runs when the creator dismisses the dialog: Cancel, Escape or an outside click. */
	onCancel?: () => void;
	/** The description: every paragraph the dialog reads. */
	children: Snippet;
} = $props();
let cancel = $state<HTMLButtonElement>();

const id = $props.id();
const control = useDialog(() => ({
	id,
	open,
	role: "alertdialog",
	initialFocusEl: () => cancel ?? null,
	finalFocusEl: () =>
		returnFocus?.() ?? (disabled && fallback ? document.getElementById(fallback) : null),
	onOpenChange: ({ open: opened }) => {
		if (!opened && !pending) onCancel?.();
		open = opened;
	},
	closeOnEscape: !pending,
	closeOnInteractOutside: !pending,
}));
const triggerProps = $derived(control().getTriggerProps());
</script>

{#if trigger}
	<button
		{...triggerProps}
		aria-controls={control().open ? triggerProps["aria-controls"] : undefined}
		type="button"
		class={triggerClass}
		{disabled}
		aria-describedby={describedBy}
	>
		{trigger}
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
						if (pending) return;
						open = false;
						onCancel?.();
					}}
				>
					Cancel
				</button>
				<!-- aria-disabled keeps focus on the button; the form ignores a submit while pending or disabled. -->
				<button type="submit" class={dangerButton} aria-disabled={pending || disabled}>
					{pending ? pendingLabel : confirm}
				</button>
			</div>
		</div>
	</div>
{/if}
