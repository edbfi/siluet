<script lang="ts">
import { Dialog } from "@ark-ui/svelte/dialog";
import type { Snippet } from "svelte";

/**
 * Confirms one destructive action (docs/SPEC-settings.md "Accessibility"). Render it inside the
 * action's form: the confirm button submits that form. Cancel takes focus first, and focus
 * returns to the trigger, or to `fallback` if a refresh disabled it. Without a `trigger`, the
 * caller opens it, such as a switch turned off, and focus returns to `returnFocus`. While the action runs,
 * nothing closes the dialog. Its classes come from the confirmDialog recipe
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
</script>

<!-- While pending, Escape and outside clicks are off and Cancel does nothing. -->
<Dialog.Root
	bind:open
	role="alertdialog"
	initialFocusEl={() => cancel ?? null}
	finalFocusEl={() =>
		returnFocus?.() ?? (disabled && fallback ? document.getElementById(fallback) : null)}
	onOpenChange={({ open: opened }) => {
		if (!opened && !pending) onCancel?.();
	}}
	closeOnEscape={!pending}
	closeOnInteractOutside={!pending}
	lazyMount
	unmountOnExit
>
	{#if trigger}
		<Dialog.Trigger type="button" class={triggerClass} {disabled} aria-describedby={describedBy}
			>{trigger}</Dialog.Trigger
		>
	{/if}
	<Dialog.Backdrop class="confirm-dialog__backdrop" />
	<Dialog.Positioner class="confirm-dialog__positioner">
		<Dialog.Content class="confirm-dialog__content">
			<Dialog.Title class="confirm-dialog__title">{title}</Dialog.Title>
			<Dialog.Description class="confirm-dialog__description"
				>{@render children()}</Dialog.Description
			>
			{#if error}
				<p class="confirm-dialog__error" role="alert">{error}</p>
			{/if}
			<div class="confirm-dialog__actions" data-pending={pending || undefined}>
				<button
					bind:this={cancel}
					type="button"
					class="studio-button--appearance_secondary"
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
				<button
					type="submit"
					class="studio-button--appearance_dangerSolid"
					aria-disabled={pending || disabled}
				>
					{pending ? pendingLabel : confirm}
				</button>
			</div>
		</Dialog.Content>
	</Dialog.Positioner>
</Dialog.Root>
