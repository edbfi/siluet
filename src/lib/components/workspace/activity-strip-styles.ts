import { css } from "#styled-system/css";

const narrow = "@media (max-width: 760px)";
const divider = "1px solid {colors.line}";
const clipped = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const track = {
	height: "0.3125rem",
	borderRadius: "full",
	background: "line",
	"@media (forced-colors: active)": { outline: "1px solid CanvasText" },
};
const fill = {
	background: "accent",
	"@media (forced-colors: active)": { background: "Highlight", forcedColorAdjust: "none" },
} as const;
const attentionStyle = {
	"&[data-phase=failed], &[data-phase=stopped]": { color: "danger" },
	"&[data-phase=uncertain]": { color: "warning" },
};

export const root = css({ background: "surface", borderBlockEnd: divider, fontSize: "0.8125rem" });
export const body = css({
	display: "flex",
	// Fit the two-line count and three-line batch card before the first poll.
	minHeight: "5.25rem",
	[narrow]: {
		display: "none",
		minHeight: 0,
		paddingInline: 0,
		"&[data-open]": { display: "block" },
	},
});
export const heading = css({
	flex: "none",
	display: "grid",
	alignContent: "center",
	marginBlock: "0.75rem",
	paddingInlineEnd: "1rem",
	maxWidth: "10rem",
	borderInlineEnd: divider,
	[narrow]: { display: "none" },
});
export const title = css({ fontWeight: 650, fontSize: "0.875rem" });
export const muted = css({ color: "muted" });
export const toggle = css({
	display: "none",
	[narrow]: {
		display: "grid",
		gridTemplateColumns: "auto minmax(0, 1fr) auto",
		alignItems: "center",
		gap: "0 0.5rem",
		width: "100%",
		minHeight: "44px",
		padding: "0.45rem var(--gutter)",
		border: 0,
		borderRadius: 0,
		background: "surface",
		color: "ink",
		textAlign: "start",
		_focusVisible: { outlineOffset: "-3px" },
		"& > :nth-child(2)": { justifySelf: "end", fontWeight: 400 },
		"&[aria-expanded=true] svg": { transform: "rotate(180deg)" },
	},
});
export const lead = css({
	...clipped,
	gridColumn: "1 / -1",
	color: "muted",
	fontWeight: 400,
	...attentionStyle,
});
export const items = css({
	flex: 1,
	minWidth: 0,
	display: "flex",
	margin: 0,
	padding: 0,
	listStyle: "none",
	overflowX: "auto",
	scrollSnapType: "x proximity",
	scrollbarWidth: "thin",
	"& > li": { display: "flex", flex: "none", scrollSnapAlign: "start" },
	[narrow]: { display: "block", overflow: "visible", "& > li": { display: "block" } },
});
export const item = css({
	display: "grid",
	gridTemplateColumns: "minmax(0, 1fr) auto",
	alignContent: "center",
	gap: "0.25rem 0.5rem",
	width: "16.25rem",
	minHeight: "44px",
	padding: "0.5rem 1rem",
	borderInlineEnd: divider,
	color: "ink",
	textDecoration: "none",
	_hover: { background: "canvas" },
	_focusVisible: { outlineOffset: "-3px" },
	"&[aria-current]": { background: "accentSurface" },
	"&[data-recent]": { gridTemplateColumns: "minmax(0, 1fr)", width: "14rem" },
	[narrow]: {
		width: "auto",
		"&[data-recent]": { width: "auto" },
		paddingInline: "var(--gutter)",
		borderInlineEnd: 0,
		borderBlockStart: divider,
	},
});
export const cancel = css({
	color: "accent",
	background: "transparent",
	border: 0,
	padding: 0,
	textDecoration: "underline",
	fontSize: "inherit",
});
export const icon = css({ width: "1rem", height: "1rem", alignSelf: "center", color: "accent" });
export const name = css({ ...clipped, fontWeight: 650 });
export const provider = css({ color: "muted", fontWeight: 400 });
export const status = css({ overflowWrap: "anywhere", gridColumn: "1 / -1", color: "muted" });
export const stages = css({
	gridColumn: "1 / -1",
	position: "relative",
	display: "flex",
	gap: "0.25rem",
	"& > *": { flex: 1 },
	"& [data-transfer-figure]": { width: "100%", position: "absolute" },
	"&:has([data-transfer-figure])": { paddingBlockEnd: "1lh" },
});
export const marker = css({ ...track, "&[data-done]": fill });
export const attention = css(attentionStyle);
export const all = css({
	flex: "none",
	display: "flex",
	alignItems: "center",
	minHeight: "44px",
	marginInlineStart: "auto",
	paddingInline: "1rem",
	color: "accent",
	fontWeight: 650,
	[narrow]: { borderBlockStart: divider, paddingInline: "var(--gutter)" },
});

export const progress = {
	track: css({ ...track, overflow: "hidden" }),
	range: css({
		...fill,
		height: "100%",
		borderRadius: "full",
		"&[data-state=indeterminate]": {
			width: "35%",
			animation: "activity-confirming 1.4s ease-in-out infinite alternate",
			"@media (prefers-reduced-motion: reduce)": { animation: "none" },
		},
	}),
	figure: css({ ...clipped, color: "muted" }),
};
