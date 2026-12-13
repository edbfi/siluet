import { createCipheriv, randomBytes } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Installation } from "../../src/lib/server/db/installation";
import { prepareProviderKey } from "../../src/lib/server/db/provider-key";

/** Reproduce the pre-origin credential format independently of the current writer. */
export async function installLegacyToapis(
	installation: Installation,
	key: string,
	verifiedAt: number,
) {
	const prepared = await prepareProviderKey(installation.directory);
	try {
		const nonce = randomBytes(12);
		const cipher = createCipheriv("aes-256-gcm", prepared.key, nonce);
		cipher.setAAD(
			Buffer.from(JSON.stringify(["siluet-provider-credential-v1", "toapis", 1, verifiedAt, true])),
		);
		const encrypted = Buffer.concat([cipher.update(key, "utf8"), cipher.final()]);
		const ciphertext = Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString("base64");
		await installation.use((db) =>
			db.transaction(
				async (tx) => {
					if (!(await prepared.publishIfCurrent())) throw new Error("Fixture key changed.");
					const saved =
						await tx.get(sql`UPDATE provider_credential SET revision=1, ciphertext=${ciphertext},
				verified_at=${verifiedAt}, seedream=1 WHERE provider='toapis' AND revision=0 RETURNING revision`);
					if (!saved) throw new Error("Expected an unused ToAPIs slot.");
				},
				{ behavior: "immediate" },
			),
		);
	} finally {
		await prepared.discard();
	}
}
