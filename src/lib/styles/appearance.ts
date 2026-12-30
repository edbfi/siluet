export function applyAppearance(appearance: string | null) {
	const { dataset } = document.documentElement;
	if (appearance === "system") delete dataset.appearance;
	else dataset.appearance = appearance === "light" ? "light" : "dark";
}
