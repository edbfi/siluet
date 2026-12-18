import { openRuntimeInstallation, runtimeEntry } from "./runtime-installation";

/** Only for the extension suites using stubbed provider and media transports. */
export async function openExtensionFixture(directory: string) {
	const db = await openRuntimeInstallation(directory);
	runtimeEntry(db).extensionTrial = true;
	return db;
}
