import { openInstallation } from "../../src/lib/server/db/installation";
import { priorMuseReview } from "../fixtures/toapis-muse";

// Install one earlier task and one unclaimed Review with the built studio stopped.
export async function installMuseTask(
	directory: string,
	operation: Parameters<typeof priorMuseReview>[1],
	task: string,
) {
	const db = await openInstallation(directory);
	try {
		const { id, request, click, record } = await priorMuseReview(db, operation, "creator");
		const unused = await priorMuseReview(db, operation, "creator");
		await record(Date.now() - 10_000, task);
		return { id, request, click, unused: unused.click };
	} finally {
		await db.close();
	}
}
