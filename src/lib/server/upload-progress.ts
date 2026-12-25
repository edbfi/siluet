import type { Transfer } from "../activity/activity";

/** How far each upload to a provider has come. Kept in memory, so a restart forgets it. */
export function createUploadProgress() {
	const transfers = new Map<string, Transfer>();
	return {
		/** Follow a new attempt. The returned function takes the bytes handed over so far. */
		start(id: string, total: number) {
			const transfer = { sent: 0, total };
			transfers.set(id, transfer);
			return (sent: number) => {
				transfer.sent = Math.min(sent, total);
			};
		},
		read: (id: string): Transfer | null => {
			const transfer = transfers.get(id);
			return transfer ? { ...transfer } : null;
		},
		clear: (id: string) => void transfers.delete(id),
	};
}
export type UploadProgress = ReturnType<typeof createUploadProgress>;
