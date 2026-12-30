import { css } from "#styled-system/css";

const divider = "1px solid {colors.line}";
const clipped = { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" };
const tones = {
	"&[data-tone=danger]": { color: "danger" },
	"&[data-tone=warning]": { color: "warning" },
};

export const root = css({ fontSize: "0.8125rem", minWidth: 0 });
export const toggle = css({
	display: "flex",
	alignItems: "center",
	gap: "0.3rem",
	paddingInline: "0.5rem",
	minHeight: "44px",
	fontSize: "inherit",
	whiteSpace: "nowrap",
	background: "accentSurface",
	color: "accent",
	fontVariantNumeric: "tabular-nums",
	"& svg": { width: "1rem", height: "1rem" },
	_hover: { borderColor: "accent" },
	...tones,
});
export const positioner = css({ zIndex: 8 });
export const body = css({
	width: "min(22rem, 100vw - 2rem)",
	maxHeight: "min(70dvh, 30rem)",
	overflowY: "auto",
	background: "surface",
	color: "ink",
	border: divider,
	borderRadius: "12px",
	boxShadow: "0 6px 24px rgb(0 0 0 / 24%)",
});
export const heading = css({
	display: "flex",
	justifyContent: "space-between",
	padding: "0.8rem 1rem",
	fontWeight: 650,
});
export const muted = css({ color: "muted", fontWeight: 450 });
export const items = css({ margin: 0, padding: 0, listStyle: "none" });
const link = {
	display: "grid",
	alignContent: "center",
	minHeight: "44px",
	padding: "0.7rem 1rem",
	borderBlockStart: divider,
	_hover: { background: "field" },
	_focusVisible: { outlineOffset: "-3px" },
};
export const item = css({
	...link,
	gridTemplateColumns: "minmax(0,1fr)",
	gap: "0.25rem",
	color: "ink",
	textDecoration: "none",
});
export const name = css({ ...clipped, fontWeight: 650 });
export const provider = css({ color: "muted", fontWeight: 400 });
export const status = css({ overflowWrap: "anywhere", color: "muted", ...tones });
export const all = css({ ...link, color: "accent", fontWeight: 650 });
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
