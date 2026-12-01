/**
 * SHA-256 of each released installation migration's SQL, then its name. A released
 * migration never changes; a new one sorts after the last name here and is appended
 * before its PR merges. (Digest first keeps secret scanners from reading a name as a key.)
 */
const released = [
	[
		"2ee9e2dd57cac4755d397b0e9071856a03ca7c57b927602e928b3f4363f8a945",
		"20261121000000_owner_access",
	],
	[
		"e8073b2dfd234a96827fdd49099c25b85fcd6cc11f5bc8de2b2a007daaa89865",
		"20261121191912_provider_credentials",
	],
	[
		"df980edbc5b43422b86db67fd15fc734858d3b1c7ac2449c3c0b2886d76d2775",
		"20261121223139_first_saved_image",
	],
	[
		"29c352c0ce92029c3d3cf7d2f4e9a79d6cc818268c63631f044ec71964af7ddf",
		"20261122000549_seedream_reference_failure",
	],
	[
		"dad1a27cb05bb7195697366604505ff5ef61b10b6c1a21e04328254553045015",
		"20261122030400_image_job_operation",
	],
	[
		"18d501ddecdf0778719580abbb29163cd6d1077e2d35c4f0f4538e78af669c8b",
		"20261122120000_live_image_batches",
	],
	[
		"effae76de3365e8c6f73090dd4fbcd215916b9bab3e8c9ea087657090af17ffd",
		"20261122121000_first_saved_video",
	],
	[
		"b9c450a8ed6a1bd565f47b6ad2846ae237849b0df001d123a95d49e65d0db9fd",
		"20261122122000_owner_authenticator",
	],
	[
		"d6ff8b8e4f564be35a674aa09c183cc9538401a6aa7381bdc0db29f39ac60073",
		"20261123120000_automatic_save",
	],
	[
		"513b51200311b83f96ad246233f0585a10637c8ffe2bf50885253c5a56cefd68",
		"20261123180000_seedream_file_edit",
	],
	[
		"e1429b7904954e458f4e00f0648f04bac254dd7ae8deedbead819601edf6e4c5",
		"20261124120000_seedream_ordered_files",
	],
	[
		"c4d05c681441475cfd9520da666e80060d1cc0b22d486918644187243e39b317",
		"20261125120000_video_profile_rearm",
	],
	[
		"62acac07668b6123488d13da82d9b39b9ea884c6720ee48016f454b8eff8b6d1",
		"20261126120000_video_save_limits",
	],
	[
		"3c1c94467e9b83d286c215a8428d7d17aba730facfadcf6e95b5368fa20533b5",
		"20261127120000_browser_key_sessions",
	],
	[
		"ce5954cd7ac767ce936e63d860ac71ab55e82927f4db58e2c72cc8d333eab887",
		"20261128120000_gallery_webp",
	],
	[
		"50eff2fff603417bbc2c0180a9bd881e04411fc5bf54e78145dc76ef1911a5e0",
		"20261129120000_image_contract",
	],
	[
		"36da23ac580026f7be64d82c0e4b29bb6a2ba8ddec5d69a69ebf12ab18d7ec5d",
		"20261130120000_toapis_inventory",
	],
	[
		"95a5ba73c01642174649d344f70b274a4375803449537830c28235729f7c1ad4",
		"20261201120000_reference_slots",
	],
	[
		"fb54c836e1b23b6bffc17a225843e3031db58e90160763e40efff1573ec3f7a5",
		"20261202120000_image_poll_window",
	],
] as const;

/** Released migration name → SQL digest. */
export const releasedMigrations: ReadonlyMap<string, string> = new Map(
	released.map(([digest, name]) => [name, digest]),
);
