import { automaticHeader } from "#lib/core/contract.ts";
import { type MediaItem, mediaUrl } from "#lib/core/media.ts";

type SaveWindow = {
	showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>;
};

/** Only some browsers let a page write to a place the user picks. */
export const canSaveTo = () => !!(window as SaveWindow).showSaveFilePicker;

/** Asks for a place and writes the file there. False when the user closed the dialog. */
export async function saveTo({ id, name }: MediaItem) {
	let handle: FileSystemFileHandle | undefined;
	try {
		handle = await (window as SaveWindow).showSaveFilePicker?.({ suggestedName: name });
	} catch (error) {
		if (error instanceof DOMException && error.name === "AbortError") return false;
		throw error;
	}
	const headers = { [automaticHeader]: "false" };
	const response = await fetch(mediaUrl(id), { cache: "no-store", headers });
	if (!handle || !response.ok || !response.body) throw new Error("The file is not available.");
	// The place gets the file only once every byte is written.
	await response.body.pipeTo(await handle.createWritable());
	return true;
}
