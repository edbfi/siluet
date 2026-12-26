import type { OwnerSession } from "./lib/server/owner/access";
import type { Studio } from "./lib/server/studio";

declare global {
	namespace App {
		interface Locals {
			studio: Studio;
			/** The live session a private request came with. */
			session: OwnerSession | null;
		}
		interface PageState {
			/** The file that is open in Gallery. */
			file?: string;
		}
		interface Error {
			message: string;
			/** Where a signed-out tab goes next. */
			location?: string;
		}
	}
}
