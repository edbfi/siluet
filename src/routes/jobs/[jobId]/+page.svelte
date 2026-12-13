<script lang="ts">
import { afterNavigate } from "$app/navigation";
import Jobs from "../Jobs.svelte";
import type { PageProps } from "./$types";

let { data, form }: PageProps = $props();
afterNavigate(({ from, to }) => {
	if (from && to?.params?.jobId && !to.url.hash)
		document.getElementById(`job-${to.params.jobId}`)?.focus({ preventScroll: true });
});
</script>

<Jobs {data} {form} />
