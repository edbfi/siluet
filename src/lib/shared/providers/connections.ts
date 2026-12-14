import type { toapisOrigin } from "./toapis-origin";

export const providerIds = ["poyo", "toapis"] as const;
export type ProviderId = (typeof providerIds)[number];
export const providerNames = { poyo: "Poyo.ai", toapis: "ToAPIs" } as const satisfies Record<
	ProviderId,
	string
>;

export const providerStorageRepairMessage =
	"Restore private access to the installation directory and its provider-credentials.key file. Move any link at the key path aside, then reload Settings.";

export type ProviderConnectionStatus =
	| { id: ProviderId; state: "disconnected" | "reconnect" }
	| { id: ProviderId; state: "repair"; hasCredential: boolean }
	| { id: ProviderId; state: "connected"; verifiedAt: number; seedream: boolean };

/** The current Settings form includes the exact destination and saved revision.
 * A count (including zero) is sent only on explicit consent to replace a legacy key. */
export type ToapisConsent = {
	origin: typeof toapisOrigin;
	revision: number;
	legacyJobs?: number;
};
