import { css } from "#styled-system/css";

const railHover = {
	background: "railHover",
	color: "railInk",
};
const railFocus = { outlineColor: "railFocus" };

export const root = css({
	"--gutter": "clamp(1.25rem, 3vw, 2.625rem)",
	minHeight: "100dvh",
	display: "grid",
	gridTemplateColumns: "15rem minmax(0, 1fr)",
	"@media (max-width: 760px)": { display: "block" },
});
export const rail = css({
	background: "rail",
	color: "railInk",
	padding: "1.625rem 1.0625rem",
	overflow: "auto",
});
export const sidebar = css({
	position: "sticky",
	insetBlockStart: 0,
	height: "100dvh",
	"@media (max-width: 760px)": { display: "none" },
});
export const identity = css({
	display: "inline-flex",
	alignItems: "center",
	gap: "0.625rem",
	margin: 0,
	color: "railInk",
	font: "650 1.43rem / 1.2 system-ui, sans-serif",
	letterSpacing: "-0.035em",
});
export const navigation = css({
	display: "grid",
	gap: "0.25rem",
	marginBlockStart: "2.4375rem",
	"@media (max-width: 760px)": { marginBlockStart: "1.625rem" },
});
export const navLink = css({
	display: "flex",
	alignItems: "center",
	gap: "0.6875rem",
	minHeight: "2.75rem",
	padding: "0.5rem 0.75rem",
	border: "1px solid transparent",
	borderRadius: "8px",
	color: "railMuted",
	fontSize: "0.875rem",
	fontWeight: 600,
	textDecoration: "none",
	"&:not([aria-current]):hover": railHover,
	"&[aria-current]": {
		borderColor: "railCurrentBorder",
		background: "railCurrent",
		color: "railCurrentInk",
	},
	_focusVisible: railFocus,
});
export const icon = css({
	width: "1.25rem",
	height: "1.25rem",
	flex: "none",
	fill: "none",
	stroke: "currentColor",
	strokeWidth: 1.65,
	strokeLinecap: "round",
	strokeLinejoin: "round",
});
export const topbar = css({
	borderBlockEnd: "1px solid {colors.line}",
	background: "surface",
});
export const frame = css({
	width: "min(100%, var(--workspace-width))",
	marginInline: "auto",
	paddingInline: "var(--gutter)",
});
export const location = css({
	display: "flex",
	minHeight: "3.875rem",
	alignItems: "center",
	gap: "0.625rem",
	fontSize: "0.875rem",
	"@media (max-width: 760px)": { minHeight: "3.625rem" },
});
export const locationParent = css({
	color: "muted",
	"@media (max-width: 760px)": { display: "none" },
});
export const locationCurrent = css({ fontWeight: 650 });
export const content = css({
	containerType: "inline-size",
	paddingBlock: "2rem",
	"@media (max-width: 760px)": { paddingBlock: "1.5rem" },
});
export const mobileMenu = css({
	display: "none",
	"@media (max-width: 760px)": {
		display: "flex",
		alignItems: "center",
		gap: "0.5rem",
		marginInlineStart: "-0.5rem",
	},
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
	backdrop: css({ ...overlay, background: "rgb(10 20 40 / 54%)" }),
	positioner: css(overlay),
	content: css({ width: "min(20rem, 90vw)", height: "100%" }),
	title: css({ margin: 0 }),
	closeTrigger: css({ ...iconButton, _hover: railHover, _focusVisible: railFocus }),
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
