import { error } from "@sveltejs/kit";
import { workspaceHeader } from "../../core/contract";

/** Only this tab's random ID belongs beside a draft's attachment in storage. */
export function workspaceId(request: Request) {
	const id = request.headers.get(workspaceHeader);
	if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))
		error(400, "The draft could not be identified. Reload the page.");
	return id;
}
