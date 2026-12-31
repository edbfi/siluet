import type { Door } from "./lib/server/door";
import type { OwnerSession } from "./lib/server/owner/access";
import type { BrowserSessions } from "./lib/server/owner/browser-session";
import type { Studio } from "./lib/server/studio";

declare global {
	namespace App {
		interface Locals {
			door: Door;
			browserSessions: BrowserSessions;
			/** Admission lets a request that needs it through only while the studio is open. */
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
			/** Nothing was done, as in `Refusal`. */
			unsent?: true;
		}
	}
}
