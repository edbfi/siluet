import { sql } from "drizzle-orm";
import { toapisOrigin } from "../../shared/providers/toapis-origin";

export const toapisCredentialPrefix = `v2:${toapisOrigin}:`;

/** Only the original ToAPIs slot has a stored credential without an origin prefix. */
export const legacyToapisSlot = sql`provider='toapis' AND instr(ciphertext, ':')=0`;
