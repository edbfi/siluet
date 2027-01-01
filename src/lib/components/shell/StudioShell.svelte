<script lang="ts">
import { useDialog } from "@ark-ui/svelte/dialog";
import { onMount, type Snippet } from "svelte";
import ActivityMenu from "#lib/activity/ActivityMenu.svelte";
import Icon from "#lib/components/Icon.svelte";
import Brand from "#lib/components/owner/Brand.svelte";
import RepeatFailure from "#lib/jobs/RepeatFailure.svelte";
import { getWorkspace } from "#lib/jobs/workspace.svelte.ts";
import { skipLink } from "#lib/styles/navigation.ts";
import { css, cx } from "#styled-system/css";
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
const workspace = getWorkspace();
const settings = $derived(pathname.startsWith("/settings"));
const composing = $derived(pathname === "/image" || pathname === "/video");
const destinations = [
	{ href: "/image", label: "Image Studio", icon: "image" },
	{ href: "/video", label: "Video Studio", icon: "video" },
	{ href: "/gallery", label: "Gallery", icon: "gallery" },
	{ href: "/jobs", label: "Jobs", icon: "jobs" },
] as const;
onMount(() => {
	menuReady = true;
	const mobile = matchMedia("(max-width: 48em)");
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

{#snippet navigation(drawer = false)}
	<nav class={drawer ? shell.drawerNav : shell.navigation} aria-label="Studio navigation">
		<div>
			{#each destinations as link (link.href)}
				<a
					class={shell.navLink}
					href={link.href}
					aria-current={current(link.href)}
					onclick={() => (menuOpen = false)}
				>
					<Icon name={link.icon} /><span>{link.label}</span>
				</a>
			{/each}
		</div>
		<a
			class={shell.navLink}
			href="/settings/providers"
			aria-current={current("/settings/providers")}
			onclick={() => (menuOpen = false)}
		>
			<Icon name="settings" />Settings
		</a>
	</nav>
{/snippet}
<a class={skipLink} href="#workspace-main">Skip to workspace</a>
<div
	class={shell.root}
	data-composing={composing || undefined}
	style:--workspace-width={settings
		? "calc(60rem + 2 * var(--gutter))"
		: pathname === "/" || pathname.startsWith("/jobs")
			? "calc(68rem + 2 * var(--gutter))"
			: "100%"}
>
	<header class={shell.topbar}>
		<div class={shell.brandGroup}>
			<a class={shell.identity} href="/" aria-label="Studio home" aria-current={current("/")}
				><Brand /></a
			>
			<ActivityMenu />
		</div>
		{@render navigation()}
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
					<div {...menu().getContentProps()} class={shell.drawer.content}>
						<header class={shell.drawerHeader}>
							<h2 {...menu().getTitleProps()} class={shell.drawer.title}>
								<Brand /><span class={shell.screenReaderText}> navigation</span>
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
						{@render navigation(true)}
					</div>
				</div>
			{/if}
		</div>
	</header>
	{#if workspace.missedRepeats.length}
		<div class={css({ background: "accentSurface", maxHeight: "30dvh", overflowY: "auto" })}>
			{#each workspace.missedRepeats as job (job)}
				<div
					class={[
						shell.frame,
						css({
							display: "flex",
							gap: "0 1rem",
							alignItems: "center",
							flexWrap: "wrap",
							paddingBlock: "0.5rem",
						}),
					]}
				>
					<RepeatFailure {job} away />
				</div>
			{/each}
		</div>
	{/if}
	{#if navigating.to}
		<div class={shell.loading} role="status">
			<span class={shell.screenReaderText}>Loading…</span>
		</div>
	{/if}
	<main
		id="workspace-main"
		tabindex="-1"
		class={composing ? shell.workspace : cx(shell.frame, shell.content)}
	>
		{@render children()}
	</main>
</div>
