import { css, cx } from "#styled-system/css";
import { studioPanel } from "#styled-system/recipes";

export const uploads = css({ marginBlockStart: "1.5rem" });
export const thumbnails = css({
	display: "flex",
	gap: "0.5rem",
	flexWrap: "wrap",
	"& a": {
		display: "grid",
		placeItems: "center",
		width: "3rem",
		height: "3rem",
		borderRadius: "7px",
		background: "canvas",
	},
	"& a > :is(img,span)": { gridArea: "1 / 1" },
	"& img": {
		width: "3rem",
		height: "3rem",
		objectFit: "cover",
		borderRadius: "7px",
		background: "canvas",
	},
});
export const intro = css({ marginTop: "0.45rem", color: "muted" });
export const filters = css({
	display: "flex",
	flexWrap: "wrap",
	gap: "0.25rem",
	marginBlockStart: "1rem",
});
export const filter = css({
	display: "inline-flex",
	alignItems: "center",
	minHeight: "44px",
	paddingInline: "0.75rem",
	borderRadius: "7px",
	fontSize: "0.875rem",
	fontWeight: 650,
	color: "muted",
	textDecoration: "none",
	_hover: { color: "accent" },
	"&[aria-current]": { background: "accentSurface", color: "accent" },
});
export const list = cx(
	studioPanel(),
	css({ marginBlockStart: "1.5rem", paddingInline: "clamp(1rem, 3vw, 1.5rem)" }),
);
export const job = css({
	display: "grid",
	gap: "0.75rem",
	paddingBlock: "1.25rem",
	minWidth: 0,
	scrollMarginBlockStart: "1rem",
	"& + :is(article, section)": { borderBlockStart: "1px solid {colors.line}" },
});
export const header = css({
	display: "flex",
	flexWrap: "wrap",
	alignItems: "baseline",
	justifyContent: "space-between",
	gap: "0.4rem 1rem",
});
export const heading = css({
	overflowWrap: "anywhere",
	"& a": { color: "accent", textUnderlineOffset: "0.18em" },
	font: "650 1.125rem / 1.35 system-ui, sans-serif",
	letterSpacing: "-0.02em",
});
export const state = css({
	fontSize: "0.875rem",
	fontWeight: 650,
	color: "accent",
	"&[data-state=completed]": { color: "success" },
	"&:is([data-state=unknown], [data-state=failed], [data-state=rejected])": { color: "warning" },
});
export const meta = css({
	color: "muted",
	fontSize: "0.875rem",
	fontVariantNumeric: "tabular-nums",
	overflowWrap: "anywhere",
});
export const note = css({ maxWidth: "72ch", fontSize: "0.875rem" });
/** A set's outcome by position. */
export const positions = css({
	margin: 0,
	paddingInlineStart: "1.25rem",
	fontSize: "0.875rem",
	fontVariantNumeric: "tabular-nums",
});
export const slots = css({
	display: "grid",
	gap: "0.2rem",
	listStyle: "none",
	paddingInlineStart: 0,
	fontSize: "0.875rem",
	fontVariantNumeric: "tabular-nums",
});
export const library = css({
	fontSize: "0.875rem",
	fontWeight: 650,
	color: "accent",
	"&:is([data-library=saved])": { color: "success" },
	"&:is([data-library=failed], [data-library=unsupported], [data-library=webm], [data-library=expired], [data-library=unavailable])":
		{ color: "warning" },
	_focusVisible: { outline: "2px solid {colors.accent}", outlineOffset: "2px" },
});
export const billing = css({
	display: "grid",
	gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 13rem), 1fr))",
	gap: "0.7rem 1.25rem",
	margin: 0,
	paddingBlock: "0.75rem",
	borderBlock: "1px solid {colors.line}",
	fontSize: "0.875rem",
	fontVariantNumeric: "tabular-nums",
	"& dt": { color: "muted" },
	"& dd": { margin: 0, overflowWrap: "anywhere" },
});
export const actions = css({
	display: "flex",
	alignItems: "center",
	flexWrap: "wrap",
	gap: "0.75rem",
});
export const button = css({
	minHeight: "44px",
	fontSize: "0.875rem",
	_disabled: { color: "muted", background: "canvas", cursor: "not-allowed" },
});
export const link = css({
	display: "inline-flex",
	alignItems: "center",
	width: "fit-content",
	minHeight: "44px",
	color: "accent",
	fontWeight: 650,
	textUnderlineOffset: "0.18em",
});
