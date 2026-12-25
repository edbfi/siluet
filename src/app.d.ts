import type { OwnerSession } from "./lib/server/owner/access";
import type { Studio } from "./lib/server/studio";

declare global {
	namespace App {
		interface Locals {
			studio: Studio;
			/** The live session a private request came with. */
			session: OwnerSession | null;
		}
		interface Error {
			message: string;
			/** Where a signed-out tab goes next. */
			location?: string;
		}
	}
}
