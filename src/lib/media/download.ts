import { mediaUrl } from "./types";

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
	form.submit();
	form.remove();
}
