<script lang="ts">
import type { PageProps } from "./$types";
import Jobs from "./Jobs.svelte";

let { data, form }: PageProps = $props();
</script>

<Jobs {data} {form} />
