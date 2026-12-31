import { defineConfig, defineRecipe } from "@pandacss/dev";
import { settingsRecipes, settingsSlotRecipes } from "./src/lib/styles/settings-recipes.ts";

// Explicit token conditions keep the palette and native controls on the same appearance in production.
// The base palette is light, so choosing Light only has to keep the system's dark palette out.
function appearanceColor(light: string, dark: string) {
	return { value: { base: light, _systemDark: dark, _studioDark: dark } };
}

export default defineConfig({
	presets: ["@pandacss/preset-base"],
	preflight: false,
	hash: true,
	include: ["./src/**/*.{ts,svelte}"],
	importMap: "#styled-system",
	outdir: "styled-system",
	conditions: {
		extend: {
			systemDark: {
				"@media (prefers-color-scheme: dark)": { '&:root:not([data-appearance="light"])': "@slot" },
			},
			studioDark: '&[data-appearance="dark"]',
		},
	},
	theme: {
		extend: {
			tokens: {
				fonts: {
					body: { value: '"DM Sans", system-ui, sans-serif' },
					display: { value: "Newsreader, Georgia, serif" },
				},
			},
			keyframes: {
				"activity-waiting": { to: { transform: "translateX(185%)" } },
				appear: { to: { opacity: 1 } },
				turn: { to: { rotate: "1turn" } },
				dim: { to: { opacity: 0.35 } },
				lift: { from: { opacity: 0, translate: "0 6px" } },
				develop: { from: { opacity: 0.15, filter: "blur(14px) saturate(0.3) brightness(1.4)" } },
			},
			semanticTokens: {
				colors: {
					canvas: appearanceColor("#f4f3f6", "#141416"),
					surface: appearanceColor("#ffffff", "#202024"),
					field: appearanceColor("#f8f7fb", "#29292f"),
					ink: appearanceColor("#25222e", "#f8f5f1"),
					muted: appearanceColor("#605b70", "#bcb8c5"),
					border: appearanceColor("#90889e", "#787581"),
					line: appearanceColor("#dfdce6", "#35353b"),
					accent: appearanceColor("#63479a", "#cebcf9"),
					accentInk: appearanceColor("#ffffff", "#231935"),
					accentSurface: appearanceColor("#ebe5f8", "#42384f"),
					danger: appearanceColor("#9a2c44", "#ffadbc"),
					warning: appearanceColor("#993a14", "#ffbf91"),
					success: appearanceColor("#1d6248", "#98dfbe"),
					successSurface: appearanceColor("#dbf2e8", "#223c36"),
					stale: appearanceColor("#765011", "#efc986"),
					staleSurface: appearanceColor("#fff3da", "#423422"),
					overlay: { value: "#1b1b20" },
					overlayInk: { value: "#f8f5f1" },
				},
			},
			recipes: {
				studioPanel: defineRecipe({
					className: "studio-panel",
					base: {
						background: "surface",
						border: "1px solid {colors.line}",
						borderRadius: "12px",
					},
				}),
				studioButton: defineRecipe({
					className: "studio-button",
					variants: {
						appearance: {
							secondary: {
								color: "ink",
								background: "field",
								borderColor: "border",
								_hover: { borderColor: "accent" },
							},
							danger: {
								color: "danger",
								background: "surface",
								borderColor: "danger",
								"&:hover": { background: "canvas" },
							},
							dangerSolid: { color: "surface", background: "danger" },
						},
					},
				}),
				...settingsRecipes,
			},
			slotRecipes: settingsSlotRecipes,
		},
	},
	globalCss: {
		":root": {
			colorScheme: "light dark",
			color: "ink",
			background: "canvas",
			font: "450 100% / 1.5 {fonts.body}",
			accentColor: "accent",
			scrollbarColor: "{colors.border} transparent",
		},
		':root[data-appearance="light"]': { colorScheme: "light" },
		':root[data-appearance="dark"]': { colorScheme: "dark" },
		"*": { boxSizing: "border-box" },
		"::selection": { background: "accent", color: "accentInk" },
		"a, button": { textUnderlineOffset: "0.18em" },
		"button:disabled": { cursor: "default" },
		body: { margin: "0" },
		"h1, h2, p": { margin: "0" },
		"h1, h2": {
			font: "470 2.7rem / 1.12 {fonts.display}",
			letterSpacing: "-0.035em",
			textWrap: "balance",
		},
		h1: {
			"@media (max-width: 700px)": { fontSize: "2.2rem" },
		},
		h2: { fontSize: "1.65rem" },
		"button, select, input": {
			font: "inherit",
			border: "1px solid {colors.border}",
			borderRadius: "9px",
			padding: "0.62rem 0.8rem",
		},
		"button, select": { cursor: "pointer" },
		"input, select": { background: "field", color: "ink" },
		button: {
			background: "accent",
			color: "accentInk",
			fontSize: "0.9rem",
			fontWeight: "650",
			borderColor: "transparent",
		},
		":focus-visible": {
			outline: "3px solid {colors.accent}",
			outlineOffset: "3px",
		},
	},
});
