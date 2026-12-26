import { css } from "#styled-system/css";

const narrow = "@media (max-width: 760px)";
const divider = "1px solid {colors.line}";
const clipped = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const tones = {
	"&[data-tone=danger]": { color: "danger" },
	"&[data-tone=warning]": { color: "warning" },
};

export const root = css({ background: "surface", borderBlockEnd: divider, fontSize: "0.8125rem" });
export const body = css({
	display: "flex",
	// The height of a card, so nothing moves when the first job appears.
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
	...tones,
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
	gridTemplateColumns: "minmax(0, 1fr)",
	alignContent: "center",
	gap: "0.25rem",
	width: "16.25rem",
	minHeight: "44px",
	padding: "0.5rem 1rem",
	borderInlineEnd: divider,
	color: "ink",
	textDecoration: "none",
	_hover: { background: "canvas" },
	_focusVisible: { outlineOffset: "-3px" },
	[narrow]: {
		width: "auto",
		paddingInline: "var(--gutter)",
		borderInlineEnd: 0,
		borderBlockStart: divider,
	},
});
export const icon = css({ width: "1rem", height: "1rem", alignSelf: "center", color: "accent" });
export const name = css({ ...clipped, fontWeight: 650 });
export const provider = css({ color: "muted", fontWeight: 400 });
export const status = css({ overflowWrap: "anywhere", color: "muted", ...tones });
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

export const track = css({
	height: "0.3125rem",
	overflow: "hidden",
	borderRadius: "full",
	background: "line",
	// It goes when the job is done. A press on it still has to open the job.
	pointerEvents: "none",
	"@media (forced-colors: active)": { outline: "1px solid CanvasText" },
});
export const range = css({
	height: "100%",
	borderRadius: "full",
	background: "accent",
	"@media (forced-colors: active)": { background: "Highlight", forcedColorAdjust: "none" },
	"&[data-state=indeterminate]": {
		width: "35%",
		animation: "activity-waiting 1.4s ease-in-out infinite alternate",
		"@media (prefers-reduced-motion: reduce)": { animation: "none" },
	},
});
