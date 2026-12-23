import { expect, test } from "bun:test";
import { providerStorageRepairMessage } from "../../../shared/providers/connections";
import { connectionView, legacyConnection } from "./connection-view";

const reconnect = { id: "toapis", state: "reconnect" } as const;

test("only legacy keys require replacement consent, including a zero count", () => {
	expect(legacyConnection()).toBeNull();
	for (const jobs of [0, 1, 3]) {
		const legacy = legacyConnection(jobs);
		expect(legacy?.note.text).toBe(
			"The key was saved for https://toapis.com. Reconnect to start new work.",
		);
		expect(legacy?.title).toBe(
			jobs === 1 ? "1 job still needs the legacy key." : `${jobs} jobs still need the legacy key.`,
		);
		expect(legacy?.text).toContain("cannot resume, even if you enter the same key again.");
		expect(legacy?.keep.includes("Keep the key")).toBe(jobs > 0);
	}
});

test("current keys distinguish missing access, active jobs and storage repair", () => {
	const current = connectionView(reconnect, false);
	expect(current.keyHelp).toContain("https://api.toapis.com");
	expect(current.warning).toBeNull();
	expect(current.note).toEqual({
		text: "Enter a key again to restore this connection.",
		alert: true,
	});
	const poyo = { id: "poyo", state: "connected", verifiedAt: 123 } as const;
	const view = connectionView({ ...poyo, seedream: false }, true);
	expect(view.warning?.title).toBe("Jobs still need this key.");
	expect(view.warning?.text).toContain("pauses status checks");
	expect(view.note).toEqual({ text: "Seedream 5.5 access unavailable.", alert: true });
	expect(view.keyHelp).toContain("with Poyo.ai");
	expect(view.removeHelp).toContain("leaves existing provider links in Jobs until they expire");
	expect(connectionView({ ...poyo, seedream: true }, false).note).toBeNull();
	expect(connectionView({ id: "poyo", state: "repair", hasCredential: true }, false).repair).toBe(
		providerStorageRepairMessage,
	);
});
