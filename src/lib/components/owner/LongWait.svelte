<script lang="ts">
import { note } from "#lib/styles/controls.ts";

/** Says why a new password or recovery key takes long, which is only while a job is being sent. */
let { busy }: { busy: boolean } = $props();
let isLong = $state(false);
$effect(() => {
	if (!busy) return;
	const timer = setTimeout(() => {
		isLong = true;
	}, 4000);
	return () => {
		clearTimeout(timer);
		isLong = false;
	};
});
</script>

<p class={note} role="status" hidden={!isLong}>
	{isLong
		? "This takes longer while a job is being sent. Siluet waits for the provider's answer first, for up to 3 minutes."
		: ""}
</p>
