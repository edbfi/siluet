import { css } from "#styled-system/css";

/** The column of a form on an owner page. */
export const credentials = css({
	width: "min(100%, 26rem)",
	minWidth: 0,
	display: "grid",
	gap: "1rem",
});
export const field = css({ display: "grid", minWidth: 0, gap: "0.5rem" });
export const fields = css({
	display: "grid",
	minWidth: 0,
	gap: "1.25rem",
	border: 0,
	padding: 0,
	margin: 0,
});
export const primary = css({ width: "100%", marginBlockStart: "0.5rem", minHeight: "3rem" });
export const leadText = css({ color: "muted", marginBottom: "0.5rem" });
