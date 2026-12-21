import { expect, spyOn, test } from "bun:test";
import * as proofs from "../../db/owner-proofs";
import { providerStore } from "../../db/provider-store";
import { openDelivery } from "../gallery/original-delivery.fixture";
import { createOwnerAccess } from "../owner/access";
import { createBearers } from "../owner/bearers";
import { pairFiles } from "../queue/happywan-pair.fixture";
import { setup } from "./pair-handoff.fixture";
import { createResultLinkDisclosure, createResultLinkWatch } from "./result-link-disclosure";

test("guarded Jobs keeps watched links after Save failure, key removal and restart", async () => {
	await using f = await openDelivery();
	const h = await setup(f);
	const { controls, id } = h;
	using _clock = spyOn(Date, "now").mockImplementation(() => controls.time);
	try {
		await h.refresh();
		// A frame redirect to the video fails Save without withdrawing either link.
		const capture = await h.jobs.capturePair?.(await h.claim(2), {
			resolve: async () => "93.184.216.34",
			request: async () => Response.redirect(pairFiles.url),
		});
		expect(capture).toBe("failed");
		await providerStore(f.db).remove("toapis");
		await h.reopen();
		const metadata = async () => (await h.jobs.resultMetadata([id])).get(id);
		const files = await metadata();
		expect(files).toHaveLength(4);
		expect(JSON.stringify(files)).not.toMatch(/cdn.example.net|QUERY_MARKER|FRAGMENT_MARKER/);
		const slot = { position: 2, role: "primary" } as const;
		const frame = files?.find((file) => file.position === slot.position && file.role === slot.role);
		if (!frame?.revision) throw Error("Missing frame revision");
		const bearers = createBearers();
		const owner = createOwnerAccess(f.db, Date.now, undefined, bearers);
		const { bearer } = await owner.claim(
			owner.rotate(),
			"owner",
			"a local fixture password",
			"browser",
		);
		const digest = bearers.session(bearer);
		if (!digest) throw Error("Missing session");
		const selection = { id, ...slot };
		const disclose = createResultLinkDisclosure(f.db, bearers, h.jobs.pairWorker?.enabled);
		const read = () => disclose(digest, bearer, selection);
		expect(await createResultLinkDisclosure(f.db, bearers)(digest, bearer, selection)).toBeNull();
		expect((await disclose(digest, bearer, { ...selection, position: 1 }))?.url).toBe(
			pairFiles.url,
		);
		expect(await read()).toEqual({
			...slot,
			revision: frame.revision,
			url: pairFiles.last_frame_url,
			deadline: controls.expiry,
			kind: "expiry",
			watch: true,
		});
		const stop = new AbortController();
		const watch = createResultLinkWatch(f.db, disclose, stop.signal);
		try {
			const response = await watch(digest, bearer, selection, stop.signal);
			expect(response?.headers.get("X-Revision")).toBe(frame.revision);
			expect(response?.headers.get("Cache-Control")).toBe("private, no-store");
		} finally {
			stop.abort();
		}
		const before = controls.time;
		for (const change of ["rollback", "expiry", "disable"]) {
			controls.time = before;
			const requireSession = proofs.requireSession;
			let checks = 0;
			using _session = spyOn(proofs, "requireSession").mockImplementation(async (...args) => {
				await requireSession(...args);
				if (++checks !== 2) return;
				if (change === "rollback") controls.time--;
				else if (change === "expiry") controls.time = controls.expiry;
				else controls.enabled = false;
			});
			expect(await read(), change).toBeNull();
			expect(checks).toBe(2);
		}
		expect(await metadata()).toEqual([]);
		expect(await read()).toBeNull();
		expect(controls.reads).toBe(1);
	} finally {
		await h.jobs.close();
	}
});
