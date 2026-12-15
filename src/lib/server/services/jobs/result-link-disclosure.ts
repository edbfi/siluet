import type { Installation } from "../../db/installation";
import { type ResultLink, resultLinkStore } from "../../db/job-result-links";
import { requireSession } from "../../db/owner-proofs";
import { policy, transact } from "../../db/security-state";
import { staleProof } from "../owner/access-error";
import type { Bearers } from "../owner/bearers";

type Selection = Pick<ResultLink, "position" | "role"> & { id: string };

export function createResultLinkDisclosure(installation: Installation, bearers: Bearers) {
	const links = resultLinkStore(installation);
	return async (digest: string, bearer: string, { id, position, role }: Selection) => {
		// Sign-out, rotation and link replacement serialize with this read. Never
		// substitute a new session for the one that admitted the request.
		const link = await transact(installation, async (tx) => {
			if (bearers.session(bearer) !== digest) throw staleProof();
			await policy(tx);
			await requireSession(tx, digest, Date.now());
			const result = await links.disclose(tx, id, { position, role });
			if (result) await requireSession(tx, digest, Date.now());
			return result;
		});
		if (bearers.session(bearer) !== digest) throw staleProof();
		if (!link) return null;
		return {
			revision: link.revision,
			url: link.url,
			deadline: link.deadline,
			kind: link.kind,
			position,
			role,
		};
	};
}
