import { automaticHeader } from "../core/contract";

/** The owner did something that asks the studio for nothing, such as opening a file the page knows. */
export function countUse() {
	const headers = { [automaticHeader]: "false" };
	void fetch("/owner/session", { cache: "no-store", headers }).catch(() => {});
}
