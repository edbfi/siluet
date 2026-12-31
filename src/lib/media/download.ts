import type { Refusal } from "#lib/core/contract.ts";
import { readRefusal } from "#lib/jobs/refusal.ts";

let starting = false;
/** Whether a download caused this `beforeunload`. It fires once for the form, though the page stays. */
export function isDownloadUnload() {
	const caused = starting;
	starting = false;
	return caused;
}

/**
 * Save a file, or several as one ZIP, through the browser. Gives the refusal if there is one.
 * Nothing is saved once `signal` aborts. The one-use code goes in a form's body, so no address,
 * history entry or log ever holds it.
 */
export async function downloadFiles(ids: string[], signal?: AbortSignal): Promise<Refusal | null> {
	const response = await fetch("/media/code", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ ids }),
		signal,
	});
	if (!response.ok) return readRefusal(response);
	const body = await response.json();
	signal?.throwIfAborted();
	const form = document.createElement("form");
	form.method = "post";
	form.action = "/download";
	form.hidden = true;
	const code = document.createElement("input");
	code.name = "code";
	code.value = body.code;
	form.append(code);
	document.body.append(form);
	starting = true;
	form.submit();
	form.remove();
	return null;
}
export async function downloadFile(id: string) {
	if (await downloadFiles([id])) throw new Error("The download is not available.");
}
