import type { Locator } from "@playwright/test";

// Read one progress event's accessible value, byte text and rendered fill together.
export function readProgress(bar: Locator) {
	return bar.evaluate((track) => ({
		value: track.getAttribute("aria-valuenow"),
		text: track.getAttribute("aria-valuetext"),
		fraction:
			(track.firstElementChild?.getBoundingClientRect().width ?? Number.NaN) /
			track.getBoundingClientRect().width,
	}));
}
