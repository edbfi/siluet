import { css } from "#styled-system/css";

/** For controls that change part of it. */
export const controlBase = css.raw({
	width: "100%",
	minWidth: 0,
	minHeight: "44px",
	font: "inherit",
	fontSize: "0.925rem",
	fontWeight: 450,
	fontVariantNumeric: "tabular-nums",
	padding: "0.6rem 0.8rem",
	border: "1px solid {colors.border}",
	borderRadius: "9px",
	background: "field",
	color: "ink",
	caretColor: "accent",
	_placeholder: { color: "muted", opacity: 1 },
	"&[aria-invalid=true]": { borderColor: "stale" },
});
export const control = css(controlBase);

export const label = css({ margin: 0, fontSize: "0.85rem", fontWeight: 650 });
export const note = css({ color: "muted", fontSize: "0.8rem", overflowWrap: "anywhere" });
export const caution = css({ color: "stale", fontSize: "0.8rem", overflowWrap: "anywhere" });

/** A quiet action in the text colour of links, with a full touch target. */
export const textAction = css({
	display: "inline-flex",
	alignItems: "center",
	width: "fit-content",
	minHeight: "44px",
	padding: 0,
	border: 0,
	background: "transparent",
	color: "accent",
	fontSize: "0.85rem",
	fontWeight: 650,
	textDecoration: "underline",
	textUnderlineOffset: "0.16em",
	cursor: "pointer",
	_disabled: { color: "muted", cursor: "default", textDecoration: "none" },
});

/** A small action in a line of text. It keeps a larger touch target without making the line taller. */
const smallAction = css.raw({
	position: "relative",
	padding: 0,
	border: 0,
	background: "transparent",
	color: "accent",
	fontSize: "0.8rem",
	fontWeight: 600,
	lineHeight: "inherit",
	textDecoration: "underline",
	textUnderlineOffset: "0.16em",
	_before: { content: '""', position: "absolute", insetBlock: "-0.6rem", insetInline: "-0.6rem" },
});
export const headingAction = css(smallAction);
/** For several in a row. The line gives them their height, so that none covers the next. */
export const lineAction = css(smallAction, { _before: { display: "none" } });
/** For an action that repeats under many fields. */
export const quietAction = css(smallAction, {
	color: "muted",
	fontWeight: 400,
	_hover: { color: "accent" },
});

export const iconAction = css({
	display: "grid",
	placeItems: "center",
	flex: "1 1 0",
	minWidth: "2.5rem",
	height: "44px",
	padding: 0,
	border: 0,
	borderRadius: "6px",
	background: "transparent",
	color: "muted",
	_hover: { background: "canvas", color: "ink" },
	_disabled: { opacity: 0.35, cursor: "default", _hover: { background: "transparent" } },
	_focusVisible: { outlineOffset: "-3px" },
});

/** An action with its name, beside icon actions in a toolbar. */
export const toolAction = css({
	display: "flex",
	alignItems: "center",
	justifyContent: "center",
	gap: "0.45rem",
	height: "2.5rem",
	paddingInline: "0.75rem",
	border: "1px solid {colors.border}",
	borderRadius: "7px",
	fontSize: "0.85rem",
	fontWeight: 600,
	whiteSpace: "nowrap",
	background: "transparent",
	color: "ink",
	_hover: { background: "surface" },
	_disabled: { color: "muted", cursor: "default", _hover: { background: "transparent" } },
	"&[aria-pressed=true]": { color: "accent", background: "accentSurface" },
	// The names stay where the icons before them do not fit.
	"@media (max-width: 600px)": {
		flex: "1 0 auto",
		paddingInline: "0.5rem",
		fontSize: "0.8rem",
		"& > svg:first-child": { display: "none" },
	},
});

export const addAction = css({
	position: "relative",
	display: "inline-flex",
	alignItems: "center",
	justifyContent: "center",
	gap: "0.5rem",
	width: "fit-content",
	minHeight: "44px",
	padding: "0.5rem 0.9rem",
	border: "1px dashed {colors.border}",
	borderRadius: "8px",
	background: "transparent",
	color: "ink",
	fontSize: "0.85rem",
	fontWeight: 600,
	cursor: "pointer",
	_hover: { borderColor: "accent", color: "accent" },
	_focusWithin: { outline: "3px solid {colors.accent}", outlineOffset: "3px" },
	_disabled: { color: "muted", borderColor: "line", cursor: "default" },
});

export const panel = css({
	minWidth: 0,
	background: "surface",
	border: "1px solid {colors.line}",
	borderRadius: "12px",
});
export const panelHeading = css({
	font: "500 1.5rem / 1.2 {fonts.display}",
	letterSpacing: "-0.02em",
});
