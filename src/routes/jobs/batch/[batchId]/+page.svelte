<script lang="ts">
import Jobs from "../../Jobs.svelte";
import type { PageProps } from "./$types";

let { data, form }: PageProps = $props();
</script>

<Jobs {data} {form} />
