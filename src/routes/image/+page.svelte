<script lang="ts">
import StudioPage from "#lib/jobs/StudioPage.svelte";
import type { PageProps } from "./$types";

let { data }: PageProps = $props();
</script>

<svelte:head><title>Image Studio · Siluet</title></svelte:head>
<StudioPage title="Image Studio" output="image" {...data} />
