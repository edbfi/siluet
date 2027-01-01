import { css } from "#styled-system/css";

const mobile = "@media (max-width: 48em)";
export const root = css({
	"--gutter": "clamp(1rem, 2.4vw, 3rem)",
	minHeight: "100dvh",
	"&[data-composing]": {
		"@media (min-width: 901px)": {
			display: "flex",
			flexDirection: "column",
			height: "100dvh",
			minHeight: "38rem",
		},
	},
});
export const workspace = css({
	minWidth: 0,
	minHeight: 0,
	flex: "1 1 auto",
	display: "grid",
	gridTemplateColumns: "minmax(0, 1fr)",
	gridTemplateRows: "minmax(0, 1fr)",
});
export const topbar = css({
	display: "grid",
	gridTemplateColumns: "1fr auto 1fr",
	alignItems: "center",
	paddingInline: "var(--gutter)",
	background: "surface",
	borderBlockEnd: "1px solid {colors.line}",
	minHeight: "4.625rem",
	flexShrink: 0,
	"@media (max-height: 820px)": { minHeight: "4rem" },
	[mobile]: { display: "flex", justifyContent: "space-between", minHeight: "3.75rem" },
});
export const brandGroup = css({
	display: "flex",
	alignItems: "center",
	gap: "0.75rem",
	minWidth: "12rem",
	containerType: "inline-size",
	containerName: "brand",
	"@container brand (max-width: 17rem)": {
		"&:has(button) [data-wordmark]": { display: "none" },
	},
	[mobile]: { minWidth: 0, flex: 1 },
});
export const identity = css({
	display: "inline-flex",
	flexShrink: 0,
	textDecoration: "none",
});
export const navigation = css({
	gridColumn: "2 / -1",
	display: "grid",
	gridTemplateColumns: "subgrid",
	alignItems: "center",
	"& > div": {
		display: "flex",
		alignItems: "center",
		justifyContent: "center",
		flexWrap: "wrap",
		gap: "0.25rem",
	},
	"& > a": { justifySelf: "end", border: "1px solid {colors.border}" },
	[mobile]: { display: "none" },
});
export const drawerNav = css({
	display: "grid",
	gap: "0.375rem",
	marginBlockStart: "1.5rem",
	"& > div": { display: "contents" },
});
export const navLink = css({
	display: "flex",
	alignItems: "center",
	gap: "0.5rem",
	borderRadius: "9px",
	color: "muted",
	textDecoration: "none",
	fontWeight: 550,
	fontSize: "0.9rem",
	minHeight: "2.55rem",
	padding: "0.5rem 0.875rem",
	"& svg": { width: "1.125rem", height: "1.125rem" },
	"&[aria-current]": { background: "accentSurface", color: "accent" },
	"&:not([aria-current]):hover": { background: "field", color: "ink" },
	"@media (min-width: 48em) and (max-width: 59em)": {
		paddingInline: "0.52rem",
		fontSize: "0.85rem",
	},
	[mobile]: { minHeight: "3rem", fontSize: "1rem" },
});
export const icon = css({
	width: "1.25rem",
	height: "1.25rem",
	fill: "none",
	stroke: "currentColor",
	strokeWidth: 1.65,
	strokeLinecap: "round",
	strokeLinejoin: "round",
});
export const frame = css({
	width: "min(100%, var(--workspace-width))",
	marginInline: "auto",
	paddingInline: "var(--gutter)",
});
export const content = css({
	containerType: "inline-size",
	paddingBlock: "2.5rem",
	[mobile]: { paddingBlock: "1.5rem" },
});
export const mobileMenu = css({
	display: "none",
	[mobile]: { display: "block", marginInlineEnd: "-0.5rem" },
});
export const drawerHeader = css({
	display: "flex",
	alignItems: "center",
	justifyContent: "space-between",
});
export const screenReaderText = css({ srOnly: true });

const iconButton = {
	display: "grid",
	width: "2.75rem",
	height: "2.75rem",
	placeItems: "center",
	padding: 0,
	background: "transparent",
	color: "inherit",
};

const overlay = {
	position: "fixed",
	inset: 0,
	zIndex: 10,
};

export const drawer = {
	trigger: css({ ...iconButton, _hover: { background: "canvas" } }),
	backdrop: css({ ...overlay, background: "rgb(12 10 16 / 64%)" }),
	positioner: css(overlay),
	content: css({
		width: "min(20rem, 90vw)",
		height: "100%",
		background: "surface",
		color: "ink",
		padding: "1rem",
		overflowY: "auto",
	}),
	title: css({ margin: 0 }),
	closeTrigger: css({ ...iconButton, _hover: { background: "field" } }),
};

/** A line under the header while the next page is read. A quick answer comes before it shows. */
export const loading = css({
	position: "fixed",
	insetBlockStart: 0,
	insetInline: 0,
	zIndex: 9,
	height: "3px",
	overflow: "hidden",
	opacity: 0,
	animation: "appear 1ms 250ms forwards",
	_before: {
		content: '""',
		display: "block",
		width: "35%",
		height: "100%",
		background: "accent",
		animation: "activity-waiting 1.4s ease-in-out infinite alternate",
		"@media (prefers-reduced-motion: reduce)": { width: "100%", animation: "none" },
	},
});
