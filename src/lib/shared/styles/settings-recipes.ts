// Panda recipes for Settings (docs/SPEC-settings.md), read by panda.config.ts. Recipes give
// each part one short class, which keeps Settings' CSS and markup small.
import { defineRecipe, defineSlotRecipe } from "@pandacss/dev";

const rowHeading = {
	margin: 0,
	font: "690 1rem / 1.4 system-ui, sans-serif",
	letterSpacing: "normal",
};
const narrow = "@media (max-width: 640px)";

export const settingsRecipes = {
	/** A state in words on a tinted pill. */
	badge: defineRecipe({
		className: "badge",
		base: {
			display: "inline-flex",
			padding: "0.125rem 0.5625rem",
			borderRadius: "999px",
			background: "canvas",
			color: "muted",
			font: "650 0.75rem / 1.5 system-ui, sans-serif",
			whiteSpace: "nowrap",
		},
		variants: {
			tone: {
				neutral: {},
				caution: { color: "caution" },
				danger: { color: "danger" },
				success: { background: "successSurface", color: "success" },
				stale: { background: "staleSurface", color: "stale" },
			},
		},
		defaultVariants: { tone: "neutral" },
	}),
	/** A native checkbox with role="switch". */
	settingSwitch: defineRecipe({
		className: "setting-switch",
		base: {
			appearance: "none",
			position: "relative",
			flex: "none",
			inlineSize: "2.75rem",
			blockSize: "1.5rem",
			margin: 0,
			padding: 0,
			border: "1.5px solid {colors.border}",
			borderRadius: "999px",
			background: "canvas",
			cursor: "pointer",
			_before: {
				content: '""',
				position: "absolute",
				insetBlockStart: "50%",
				insetInlineStart: "0.1875rem",
				inlineSize: "1rem",
				blockSize: "1rem",
				borderRadius: "50%",
				background: "muted",
				transform: "translateY(-50%)",
			},
			"&:checked": {
				borderColor: "accent",
				background: "accent",
				_before: { background: "surface", transform: "translate(1.25rem, -50%)" },
			},
			"&:disabled": { opacity: 0.6, cursor: "wait" },
		},
	}),
};

export const settingsSlotRecipes = {
	/** The Settings page: one panel of rows split by hairlines. */
	settings: defineSlotRecipe({
		className: "settings",
		slots: [
			"page",
			"heading",
			"panel",
			"head",
			"rows",
			"row",
			"text",
			"title",
			"para",
			"control",
			"action",
			"alert",
			"notice",
			"band",
			"toggle",
		],
		base: {
			page: { maxInlineSize: "60rem" },
			heading: { marginBlockEnd: "1.25rem", fontSize: "clamp(2.2rem, 5vw, 3.125rem)" },
			panel: {
				"--pad": "clamp(1rem, 3vw, 1.5rem)",
				borderRadius: "12px",
				paddingInline: "var(--pad)",
			},
			head: {
				display: "grid",
				gap: "0.25rem",
				paddingBlock: "var(--pad) 1rem",
				borderBlockEnd: "1px solid {colors.line}",
				// Sub-tabs draw their own line.
				"&:has(+ nav)": { borderBlockEnd: 0, paddingBlockEnd: "0.5rem" },
			},
			rows: { display: "grid", "& > * + *": { borderBlockStart: "1px solid {colors.line}" } },
			row: {
				display: "grid",
				gridTemplateColumns: "minmax(0, 1fr) auto",
				alignItems: "start",
				gap: "0.75rem 2rem",
				paddingBlock: "1.375rem",
				"&[data-stack]": { gridTemplateColumns: "minmax(0, 1fr)" },
				[narrow]: { gridTemplateColumns: "minmax(0, 1fr)", gap: "0.75rem" },
			},
			text: { display: "grid", gap: "0.3125rem", maxInlineSize: "62ch" },
			title: {
				display: "flex",
				flexWrap: "wrap",
				alignItems: "center",
				gap: "0.5rem",
				"& :is(h2, h3)": rowHeading,
			},
			para: { color: "muted", fontSize: "0.875rem" },
			control: {
				display: "flex",
				flexWrap: "wrap",
				alignItems: "center",
				gap: "0.5rem",
				minBlockSize: "2.75rem",
				"& input:not([type=checkbox])": {
					flex: "1 1 14rem",
					maxInlineSize: "24rem",
					minBlockSize: "2.75rem",
				},
			},
			action: {
				minBlockSize: "2.75rem",
				fontSize: "0.875rem",
				// Waiting while in flight; otherwise simply off.
				"&:is([aria-disabled=true], :disabled)": { opacity: 0.65, cursor: "not-allowed" },
				"&[aria-disabled=true]": { cursor: "wait" },
			},
			alert: { color: "warning", fontSize: "0.875rem" },
			notice: {
				padding: "0.75rem 0.875rem",
				border: "1px solid {colors.line}",
				borderRadius: "9px",
				background: "staleSurface",
				fontSize: "0.875rem",
				"& strong": { display: "block" },
			},
			/** Status lines, the caveat and the job-key notice: spaced only while they hold text. */
			band: { "&:not(:empty)": { paddingBlock: "1rem" } },
			toggle: {
				display: "inline-flex",
				alignItems: "center",
				gap: "0.625rem",
				minBlockSize: "2.75rem",
				fontSize: "0.875rem",
				fontWeight: 650,
				cursor: "pointer",
			},
		},
	}),
	/** Links styled as tabs; the current one carries aria-current. */
	settingsTabs: defineSlotRecipe({
		className: "settings-tabs",
		slots: ["nav", "list", "link"],
		base: {
			nav: { borderBlockEnd: "1px solid {colors.line}" },
			list: {
				position: "relative",
				display: "flex",
				gap: "0.25rem",
				margin: 0,
				padding: 0,
				listStyle: "none",
				overflowX: "auto",
				overscrollBehaviorInline: "contain",
				"& > li": { flex: "none" },
			},
			link: {
				position: "relative",
				display: "inline-flex",
				alignItems: "center",
				minBlockSize: "2.75rem",
				paddingInline: "0.75rem",
				color: "muted",
				fontWeight: 620,
				textDecoration: "none",
				whiteSpace: "nowrap",
				_after: {
					content: '""',
					position: "absolute",
					insetInline: "0.75rem",
					insetBlockEnd: 0,
					blockSize: "2px",
				},
				"&:hover": { color: "ink", _after: { background: "line" } },
				"&[aria-current]": { color: "accent", _after: { background: "accent" } },
				"&:focus-visible": { outlineOffset: "-3px" },
			},
		},
		variants: {
			level: {
				// At 320 px the row scrolls: a fade marks each edge with more to show.
				category: {
					nav: {
						marginBlockEnd: "1.75rem",
						[narrow]: { marginInline: "calc(-1 * var(--gutter))" },
					},
					list: {
						scrollbarWidth: "thin",
						"@media (pointer: coarse)": { scrollbarWidth: "none" },
						[narrow]: {
							"--fade-start": "0px",
							"--fade-end": "2rem",
							paddingInline: "calc(var(--gutter) - 0.75rem)",
							maskImage:
								"linear-gradient(90deg, #0000, #000 var(--fade-start) calc(100% - var(--fade-end)), #0000)",
							"&[data-scrolled]": { "--fade-start": "2rem" },
							"&[data-at-end]": { "--fade-end": "0px" },
						},
					},
					link: { fontSize: "0.9375rem" },
				},
				section: {
					nav: {
						marginInline: "calc(-1 * var(--pad))",
						paddingInline: "calc(var(--pad) - 0.75rem)",
					},
					link: { fontSize: "0.875rem" },
				},
			},
		},
	}),
	/** One card per provider, its connection state in words and in the mark's shape. */
	providerTabs: defineSlotRecipe({
		className: "provider-tabs",
		slots: ["list", "link", "name", "state"],
		base: {
			list: {
				display: "flex",
				flexWrap: "wrap",
				gap: "0.5rem",
				marginBlock: "0 1rem",
				padding: 0,
				listStyle: "none",
				"@media (max-width: 480px)": {
					display: "grid",
					gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
				},
			},
			link: {
				display: "grid",
				alignContent: "center",
				minBlockSize: "3rem",
				padding: "0.375rem 0.875rem",
				border: "1px solid {colors.line}",
				borderRadius: "10px",
				background: "surface",
				color: "ink",
				lineHeight: 1.25,
				textDecoration: "none",
				"&:hover": { borderColor: "border" },
				"&[aria-current]": {
					borderColor: "accent",
					background: "accentSurface",
					boxShadow: "inset 0 0 0 1px {colors.accent}",
				},
			},
			name: { fontSize: "0.9375rem", fontWeight: 680 },
			state: {
				display: "inline-flex",
				alignItems: "center",
				gap: "0.375rem",
				color: "muted",
				fontSize: "0.75rem",
				fontWeight: 560,
				// A ring when disconnected, a filled dot when connected, a diamond for attention.
				_before: {
					content: '""',
					flex: "none",
					inlineSize: "0.5rem",
					aspectRatio: "1",
					border: "1.5px solid",
					borderRadius: "50%",
				},
				"&[data-state=connected]": { color: "success", _before: { background: "success" } },
				"&:is([data-state=reconnect], [data-state=repair])": {
					color: "stale",
					_before: {
						background: "stale",
						borderRadius: "1px",
						transform: "rotate(45deg) scale(0.85)",
					},
				},
			},
		},
	}),
	/** ToAPIs › Models: every ledger ID in a disclosure, closed by default. */
	modelList: defineSlotRecipe({
		className: "model-list",
		slots: ["disclosure", "list", "word"],
		base: {
			disclosure: {
				gridColumn: "1 / -1",
				fontSize: "0.875rem",
				"& summary": {
					display: "flex",
					alignItems: "center",
					minBlockSize: "2.75rem",
					color: "accent",
					fontWeight: 650,
					cursor: "pointer",
				},
			},
			list: {
				display: "grid",
				gridTemplateColumns: "repeat(auto-fill, minmax(min(18rem, 100%), 1fr))",
				columnGap: "2rem",
				margin: 0,
				padding: 0,
				listStyle: "none",
				"& li": {
					display: "flex",
					justifyContent: "space-between",
					alignItems: "baseline",
					gap: "0.75rem",
					paddingBlock: "0.4375rem",
					borderBlockEnd: "1px solid {colors.line}",
				},
				"& code": { overflowWrap: "anywhere" },
			},
			word: {
				flex: "none",
				color: "muted",
				fontSize: "0.75rem",
				fontWeight: 600,
				"&[data-status=listed]": { color: "success" },
				"&[data-status=absent]": { color: "stale" },
			},
		},
	}),
	/** Appearance: System, Light and Dark as radio cards with fixed previews. */
	themePicker: defineSlotRecipe({
		className: "theme-picker",
		slots: ["choices", "help", "choice", "name", "preview"],
		base: {
			choices: {
				display: "grid",
				gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
				gap: "0.75rem",
				margin: 0,
				padding: "1.375rem 0",
				border: 0,
				// A floated legend joins the grid, so it sits inside the panel's padding.
				"& legend": { float: "left", gridColumn: "1 / -1", padding: 0 },
				"@media (max-width: 560px)": { gridTemplateColumns: "minmax(0, 1fr)" },
			},
			help: { gridColumn: "1 / -1" },
			choice: {
				display: "grid",
				gap: "0.625rem",
				padding: "0.625rem",
				border: "1px solid {colors.line}",
				borderRadius: "10px",
				cursor: "pointer",
				"&:hover": { borderColor: "border" },
				"&:has(:checked)": { borderColor: "accent", boxShadow: "inset 0 0 0 1px {colors.accent}" },
				"&:has(:focus-visible)": { outline: "3px solid {colors.accent}", outlineOffset: "3px" },
				"@media (max-width: 560px)": {
					gridTemplateColumns: "6.5rem minmax(0, 1fr)",
					alignItems: "center",
				},
			},
			name: {
				display: "flex",
				alignItems: "center",
				gap: "0.5rem",
				minBlockSize: "2.75rem",
				fontSize: "0.875rem",
				fontWeight: 650,
				"& input": { margin: 0, padding: 0, accentColor: "var(--colors-accent)" },
			},
			// Fixed pictures of each theme, never the page's own tokens: a rail, then a light
			// half, a dark half, or both for System. Each half is a top bar over a card.
			preview: {
				display: "grid",
				gridAutoFlow: "column",
				gridTemplateColumns: "22%",
				gridAutoColumns: "1fr",
				aspectRatio: "16 / 10",
				overflow: "hidden",
				border: "1px solid {colors.line}",
				borderRadius: "6px",
				background: "#111d33",
				"& > i": {
					display: "grid",
					gridTemplateRows: "18% 1fr",
					gap: "10%",
					paddingBlockEnd: "12%",
					"--canvas": "#f2f5fa",
					"--surface": "#fff",
					"--line": "#d9e1ec",
					background: "var(--canvas)",
				},
				"& > i[data-half=dark]": {
					"--canvas": "#151e2e",
					"--surface": "#1d293b",
					"--line": "#3c4b61",
				},
				"& > i:first-child": { background: "transparent" },
				"& i i": { background: "var(--surface)", border: "0 solid var(--line)" },
				"& i i:first-child": { borderBlockEndWidth: "1px" },
				"& i i:last-child": { marginInline: "10%", borderWidth: "1px", borderRadius: "4px" },
			},
		},
	}),
	/** An Ark Dialog that confirms one destructive action. */
	confirmDialog: defineSlotRecipe({
		className: "confirm-dialog",
		slots: ["backdrop", "positioner", "content", "title", "description", "error", "actions"],
		base: {
			backdrop: { position: "fixed", inset: 0, zIndex: 30, background: "rgb(10 16 28 / 0.55)" },
			positioner: {
				position: "fixed",
				inset: 0,
				zIndex: 31,
				display: "grid",
				placeItems: "center",
				padding: "1rem",
			},
			content: {
				display: "grid",
				gap: "0.875rem",
				inlineSize: "min(100%, 28rem)",
				// At high zoom or on a short screen it scrolls, keeping its buttons in reach.
				maxBlockSize: "calc(100dvh - 2rem)",
				overflowY: "auto",
				padding: "clamp(1.25rem, 4vw, 1.5rem)",
				border: "1px solid {colors.line}",
				borderRadius: "14px",
				background: "surface",
				color: "ink",
				boxShadow: "0 18px 48px -12px rgb(10 16 28 / 0.45)",
			},
			title: { font: "690 1.125rem / 1.35 system-ui, sans-serif", letterSpacing: "normal" },
			description: { display: "grid", gap: "0.5rem", color: "muted", fontSize: "0.875rem" },
			error: { color: "warning", fontSize: "0.875rem" },
			actions: {
				display: "flex",
				flexWrap: "wrap-reverse",
				justifyContent: "flex-end",
				gap: "0.5rem",
				"& button": { minBlockSize: "2.75rem" },
				"& [aria-disabled=true]": { opacity: 0.65, cursor: "not-allowed" },
				"&[data-pending] [aria-disabled=true]": { cursor: "wait" },
				"@media (max-width: 420px)": { display: "grid" },
			},
		},
	}),
};
