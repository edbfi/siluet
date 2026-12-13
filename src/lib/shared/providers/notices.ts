import { type ProviderId, providerIds } from "./connections";

/** Only a hint to discard another tab's intent. Queue checks the credential revision itself. */
function channel(installation: string | null) {
	try {
		return installation ? new BroadcastChannel(`siluet-provider-${installation}`) : null;
	} catch {
		return null;
	}
}

export function notifyProviderChange(installation: string | null, provider: ProviderId) {
	const sender = channel(installation);
	try {
		sender?.postMessage(provider);
	} catch {
		// Missing cross-tab delivery must not interrupt Settings.
	} finally {
		sender?.close();
	}
}

export function listenForProviderChanges(
	installation: string | null,
	receive: (provider: ProviderId) => void,
) {
	const listener = channel(installation);
	if (listener)
		listener.onmessage = ({ data }) => {
			if (providerIds.includes(data)) receive(data);
		};
	return () => listener?.close();
}
