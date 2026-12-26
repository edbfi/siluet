<script module lang="ts">
/** A rounded rectangle, as an icon path. */
function rectangle(x: number, y: number, width: number, height: number, radius: number) {
	const corner = `a${radius} ${radius} 0 0 1`;
	const w = width - 2 * radius;
	const h = height - 2 * radius;
	return `M${x + radius} ${y}h${w}${corner} ${radius} ${radius}v${h}${corner} -${radius} ${radius}h-${w}${corner} -${radius} -${radius}v-${h}${corner} ${radius} -${radius}z`;
}

const links = [
	{
		href: "/",
		label: "Studio home",
		path: [3, 14].flatMap((y) => [3, 14].map((x) => rectangle(x, y, 7, 7, 1))).join(""),
	},
	{
		href: "/image",
		label: "Image Studio",
		path: rectangle(3, 4, 18, 16, 2),
		detail: "M7 9a1.5 1.5 0 1 1 3 0a1.5 1.5 0 1 1-3 0zM4 17l5-4 3 2 4-4 5 5",
	},
	{
		href: "/video",
		label: "Video Studio",
		path: rectangle(2, 5, 14, 14, 2),
		detail: "M16 9l6-3v12l-6-3z",
	},
	{
		href: "/jobs",
		label: "Jobs",
		path: "m3 6 1.5 1.5L7 4m3 2h11M3 12h4m3 0h11M3 18h4m3 0h11",
	},
	{
		href: "/gallery",
		label: "Gallery",
		path: rectangle(6, 3, 15, 14, 2),
		detail: "M7 14l4-4 3 2 3-4 3 3M3 8v11a2 2 0 0 0 2 2h12",
	},
	{
		href: "/settings/providers",
		label: "Settings",
		path: "M4 6h16M4 12h16M4 18h16M8 4v4m8 2v4m-6 2v4",
	},
];
</script>

<script lang="ts">
import { useDialog } from "@ark-ui/svelte/dialog";
import { onMount, type Snippet } from "svelte";
import ActivityStrip from "#lib/activity/ActivityStrip.svelte";
import icon from "#lib/assets/siluet-icon.svg";
import { categoryOf } from "#lib/components/settings/categories.ts";
import { skipLink } from "#lib/styles/navigation.ts";
import { cx } from "#styled-system/css";
import { navigating } from "$app/state";
import * as shell from "./studio-shell-styles.ts";

let {
	pathname,
	menuOpen = $bindable(false),
	children,
}: {
	pathname: string;
	/** The mobile drawer; the layout closes it before the recovery-codes dialog opens. */
	menuOpen?: boolean;
	children: Snippet;
} = $props();
let menuReady = $state(false);
const settings = $derived(pathname.startsWith("/settings"));
const active = $derived(links.find((link) => current(link.href)));
const destination = $derived(
	settings ? (categoryOf(pathname)?.label ?? "Settings") : (active?.label ?? "Studio home"),
);

onMount(() => {
	menuReady = true;
	const mobile = matchMedia("(max-width: 760px)");
	const closeOnDesktop = () => {
		if (!mobile.matches) menuOpen = false;
	};
	mobile.addEventListener("change", closeOnDesktop);
	return () => mobile.removeEventListener("change", closeOnDesktop);
});

const menuId = $props.id();
const menu = useDialog(() => ({
	id: menuId,
	open: menuOpen,
	onOpenChange: ({ open }) => {
		menuOpen = open;
	},
}));
const triggerProps = $derived(menu().getTriggerProps());
function current(href: string) {
	if (href === pathname) return "page";
	if (href === "/settings/providers" && settings) return "location";
	if (href !== "/" && pathname.startsWith(`${href}/`)) return "location";
}
</script>

{#snippet navigation()}
	<nav class={shell.navigation} aria-label="Studio navigation">
		{#each links as link (link.href)}
			<a
				class={shell.navLink}
				href={link.href}
				aria-current={current(link.href)}
				onclick={() => (menuOpen = false)}
			>
				<svg class={shell.icon} viewBox="0 0 24 24" aria-hidden="true">
					<path d={link.path} />
					<path d={link.detail} />
				</svg>
				<span>{link.label}</span>
			</a>
		{/each}
	</nav>
{/snippet}

<a class={skipLink} href="#workspace-main">Skip to workspace</a>
<div
	class={shell.root}
	style:--workspace-width={settings
		? "calc(60rem + 2 * var(--gutter))"
		: pathname === "/" || pathname.startsWith("/jobs")
			? "calc(64rem + 2 * var(--gutter))"
			: "100%"}
>
	<aside class={cx(shell.rail, shell.sidebar)} aria-label="Studio sidebar">
		<span class={shell.identity}><img src={icon} alt="" width="40" height="40">Siluet</span>
		{@render navigation()}
	</aside>
	<div>
		<header class={shell.topbar}>
			<div class={cx(shell.frame, shell.location)}>
				<div class={shell.mobileMenu}>
					<button
						{...triggerProps}
						type="button"
						aria-controls={menu().open ? triggerProps["aria-controls"] : undefined}
						class={shell.drawer.trigger}
						aria-label="Menu"
						disabled={!menuReady}
					>
						<svg class={shell.icon} viewBox="0 0 24 24" aria-hidden="true">
							<path d="M4 6h16M4 12h16M4 18h16" />
						</svg>
					</button>
					{#if menu().open}
						<div {...menu().getBackdropProps()} class={shell.drawer.backdrop}></div>
						<div {...menu().getPositionerProps()} class={shell.drawer.positioner}>
							<div {...menu().getContentProps()} class={cx(shell.rail, shell.drawer.content)}>
								<header class={shell.drawerHeader}>
									<h2 {...menu().getTitleProps()} class={shell.drawer.title}>
										<span class={shell.identity}>
											<img src={icon} alt="" width="40" height="40">Siluet<span
												class={shell.screenReaderText}
											>
												navigation</span
											>
										</span>
									</h2>
									<button
										{...menu().getCloseTriggerProps()}
										type="button"
										class={shell.drawer.closeTrigger}
										aria-label="Close menu"
									>
										<svg class={shell.icon} viewBox="0 0 24 24" aria-hidden="true">
											<path d="m6 6 12 12M18 6 6 18" />
										</svg>
									</button>
								</header>
								{@render navigation()}
							</div>
						</div>
					{/if}
					<img src={icon} alt="" width="28" height="28">
				</div>
				<span class={shell.locationParent}>{settings ? "Settings" : "Workspace"}</span>
				<span class={shell.locationParent} aria-hidden="true">/</span>
				<span class={shell.locationCurrent}>{destination}</span>
			</div>
		</header>
		<ActivityStrip />
		{#if navigating.to}
			<div class={shell.loading} role="status">
				<span class={shell.screenReaderText}>Loading…</span>
			</div>
		{/if}
		<main id="workspace-main" tabindex="-1" class={cx(shell.frame, shell.content)}>
			{@render children()}
		</main>
	</div>
</div>
