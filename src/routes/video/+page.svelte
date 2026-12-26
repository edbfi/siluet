<script lang="ts">
import StudioPage from "#lib/jobs/StudioPage.svelte";
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
</script>

<svelte:head><title>Video Studio · Siluet</title></svelte:head>
<StudioPage title="Video Studio" output="video" {...data} />
