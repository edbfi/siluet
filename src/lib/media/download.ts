import { mediaUrl } from "../core/media";

let starting = false;
/** Whether a download caused this `beforeunload`. It fires once for the form, though the page stays. */
export function isDownloadUnload() {
	const caused = starting;
	starting = false;
	return caused;
}

/**
 * Save a file through the browser. The one-use code goes in a form's body, so no address, history
 * entry or log ever holds it.
 */
export async function downloadFile(id: string) {
	const response = await fetch(`${mediaUrl(id)}/code`, { method: "POST" });
	const body = response.ok ? await response.json() : null;
	if (typeof body?.code !== "string") throw new Error("The download is not available.");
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
}
