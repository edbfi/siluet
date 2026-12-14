import { expect, type Locator } from "@playwright/test";

/** The signed summary is readable without opening the redacted wire preview. */
export async function expectVideoOutput(panel: Locator, selected: string) {
	await expect(panel.locator("details").filter({ hasText: "Outgoing request" })).toHaveJSProperty(
		"open",
		false,
	);
	await expect(panel.getByText(`Selected output · ${selected}`, { exact: true })).toBeVisible();
	await expect(panel).not.toContainText(
		/fits Gallery|to fit Gallery|expects a starting frame|does not state .*frame size|confirm the same output dimensions/i,
	);
}
