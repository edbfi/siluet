<script lang="ts">
import type { Attachment } from "svelte/attachments";
import { categoryOf, settingsCategories } from "#lib/shared/settings/categories.ts";
import { page } from "$app/state";
import type { LayoutProps } from "./$types";

let { children }: LayoutProps = $props();
const current = $derived(categoryOf(page.url.pathname));

/**
 * On a narrow screen the row scrolls: center the current link, and a link that takes focus,
 * clear of the edge fades, and mark which edges have more to show. Browsers leave a partly
 * visible link where it is on focus, under the fade. Rerun when the category changes, centering
 * the current link even if focus stayed on another (Back keeps focus), and re-center on resize.
 */
const keepCurrentInView =
	(id: string | undefined): Attachment<HTMLUListElement> =>
	(list) => {
		const center = (link: Element | null) => {
			if (link instanceof HTMLElement && list.scrollWidth > list.clientWidth)
				list.scrollLeft = link.offsetLeft - (list.clientWidth - link.offsetWidth) / 2;
		};
		const edges = () => {
			list.toggleAttribute("data-scrolled", list.scrollLeft > 1);
			list.toggleAttribute(
				"data-at-end",
				list.scrollLeft + list.clientWidth >= list.scrollWidth - 1,
			);
		};
		const focused = (event: FocusEvent) => center(event.target as Element);
		// A narrowed window brings the focused, else the current, link back clear of the fades.
		const fit = () => {
			center(list.querySelector(":focus") ?? list.querySelector(`[data-category="${id}"]`));
			edges();
		};
		center(list.querySelector(`[data-category="${id}"]`));
		edges();
		// The observer's first call reports the size it already has; only later calls are resizes.
		let observed = false;
		const resized = new ResizeObserver(() => {
			if (observed) fit();
			observed = true;
		});
		resized.observe(list);
		list.addEventListener("scroll", edges, { passive: true });
		list.addEventListener("focusin", focused);
		return () => {
			resized.disconnect();
			list.removeEventListener("scroll", edges);
			list.removeEventListener("focusin", focused);
		};
	};
</script>

<div class="settings__page">
	<h1 class="settings__heading">Settings</h1>
	<nav class="settings-tabs__nav settings-tabs__nav--level_category" aria-label="Settings">
		<ul
			class="settings-tabs__list settings-tabs__list--level_category"
			{@attach keepCurrentInView(current?.id)}
		>
			{#each settingsCategories as category (category.id)}
				<li>
					<a
						class="settings-tabs__link settings-tabs__link--level_category"
						href={category.href}
						data-category={category.id}
						data-sveltekit-reset="false"
						aria-current={category.href === page.url.pathname
							? "page"
							: category === current
								? "location"
								: undefined}
						>{category.label}</a
					>
				</li>
			{/each}
		</ul>
	</nav>
	{@render children()}
</div>
