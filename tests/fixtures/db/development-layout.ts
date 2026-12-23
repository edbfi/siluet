import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connect } from "@tursodatabase/database";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/tursodatabase/database";
import { initializeSchema } from "../../../src/lib/server/db/installation-schema";
import { schemaFingerprint } from "../../../src/lib/server/db/recovery-schema";

const withoutLayers = ["gallery_positioned", "gallery_layer_member"];
const withoutGallery = [...withoutLayers, "gallery_staging", "gallery_missing_retry"];
export const developmentLayouts = [
	{
		name: "stored prompts",
		version: 6,
		omitted: [...withoutGallery, "image_batch_activity", "image_batch_recent"],
		fingerprint: "7fb3c55fc83e772871ee425892dbe9efe03f219592d1573706c09dae6bd7e62b",
	},
	{
		name: "Activity",
		version: 6,
		omitted: [...withoutGallery, "prompt_storage"],
		fingerprint: "a613ebb06c60a336f36d965f97fc0a1736a08e4f8d00d4669f9a6ae66dc3b5da",
	},
	{
		name: "original",
		version: 7,
		omitted: withoutGallery,
		fingerprint: "8cdf10b44997816919666e88202c03df5f35f129ad70ddbbae935cb2ea15a26c",
	},
	{
		name: "Gallery staging",
		version: 7,
		omitted: [...withoutLayers, "gallery_missing_retry"],
		fingerprint: "a7e6502e7a0243e8905c06a33d8296b5e164edc4299c18a47906c706019bc0e3",
	},
	{
		name: "Gallery staging and missing retry",
		version: 7,
		omitted: withoutLayers,
		fingerprint: "4e700f58d375ac82842ee52f17805a17f1d847abffa14edaf72d1a36fc648cd6",
	},
	{
		name: "Gallery positioned layers",
		version: 7,
		omitted: [],
		fingerprint: "bfa66cfb55804325dc2cd59d74aea942f85d356c48cd057e966eb13355ad33fa",
	},
	{
		name: "Gallery positioned layers and provider waiting line",
		version: 8,
		omitted: [],
		fingerprint: "9889fa583deafc4655c172716eee07c4c87e02b0abef19bda8592287bbe7917e",
	},
	{
		name: "C2 video colour and codec",
		version: 9,
		omitted: [],
		fingerprint: "9434cf74757b6e48ba8ea187312f8925d8fd9b67cd6e71cf9631cb01b435b479",
	},
	{
		name: "Shared draft uploads",
		version: 10,
		omitted: [],
		fingerprint: "453aad98ff66b88543e519e92fe121d0799c3215ed57832608bbb99a89f107a6",
	},
	{
		name: "Gallery originals",
		version: 11,
		omitted: [],
		fingerprint: "ace9b3e6f632c083e0638393df3d8a402ff685500fc69b642c6249a86d7e181f",
	},
	{
		name: "31-position edits",
		version: 12,
		omitted: [],
		fingerprint: "275b71980b47cc3819e797fb57f9e26a6eac5ad2f2816458c84e610fdf4c6364",
	},
	{
		name: "private result links",
		version: 13,
		omitted: [],
		fingerprint: "34db039a9149ebf3d0093d5008ad3763add518618656ea433128326e7c83e7a4",
	},
	{
		name: "prompt schema v2",
		version: 14,
		omitted: [],
		fingerprint: "d2823616d46c57828b1def20128af295adb94b4964b7b83c6b109d5abd7b14a1",
	},
	{
		name: "paired Gallery originals",
		version: 15,
		omitted: [],
		fingerprint: "5c8392094544efde75ce93f265cf9e337f20f119db6184258b9b4df66dbe6b72",
	},
];

// Before v15 a staging row belonged to the whole job.
const staging = `CREATE TABLE gallery_staging (
	position INTEGER PRIMARY KEY,
	job_id TEXT NOT NULL UNIQUE REFERENCES image_job(id),
	attempt TEXT UNIQUE,
	bytes INTEGER NOT NULL DEFAULT 0 CHECK(typeof(bytes)='integer' AND bytes BETWEEN 0 AND 6647971840),
	CHECK (attempt IS NULL OR bytes>0)
)`;
const missingRetry = `CREATE TABLE gallery_missing_retry (
	job_id TEXT PRIMARY KEY NOT NULL REFERENCES gallery_staging(job_id),
	revision TEXT NOT NULL,
	due INTEGER NOT NULL CHECK(typeof(due)='integer')
)`;

export function developmentDdl(name: string, ddl: string, version: number) {
	if (version < 15 && name === "gallery_staging") return staging;
	if (version < 15 && name === "gallery_missing_retry") return missingRetry;
	let statement = ddl.replace("version=16", `version=${version}`);
	if (name === "image_job")
		statement = statement
			.replace(/skipped TEXT CHECK \(skipped IN \([^)]+\)\)/, "skipped TEXT")
			.replace(",'continuation-refused','continuation-unconfirmed'", "");
	if (version >= 13) return statement;
	if (name === "image_job") statement = statement.replace(" link_expires_at INTEGER,", "");
	if (version === 12) return statement;
	if (name === "file_slot") statement = statement.replace("typeof(position)='integer' AND ", "");
	if (name === "image_job")
		statement = statement.replace(
			/typeof\(file_(?:references|stop_slot|other_slot)\) IN \('integer','null'\) AND /g,
			"",
		);
	return statement.replaceAll("BETWEEN 1 AND 31", "BETWEEN 1 AND 16");
}

export async function createDevelopmentLayout(
	directory: string,
	layout: (typeof developmentLayouts)[number],
) {
	const id = crypto.randomUUID();
	const source = await connect(":memory:");
	let ddl: { name: string; sql: string }[];
	try {
		const db = drizzle({ client: source });
		await initializeSchema(db, id);
		ddl = await db.all<{ name: string; sql: string }>(sql`SELECT name,sql FROM sqlite_schema
			WHERE sql IS NOT NULL AND name NOT GLOB 'sqlite_*' ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END,name`);
	} finally {
		await source.close();
	}

	const database = join(directory, "studio.db");
	const client = await connect(database);
	try {
		const db = drizzle({ client });
		for (const entry of ddl) {
			if (
				entry.name === "nano_continuation" ||
				(layout.version < 15 &&
					(entry.name.startsWith("gallery_pair_") ||
						entry.name.startsWith("draft_overview_gallery_pair_"))) ||
				(layout.version < 13 && entry.name.startsWith("job_result_")) ||
				(layout.version < 11 &&
					(entry.name.startsWith("gallery_original") ||
						entry.name.startsWith("draft_overview_gallery_original_"))) ||
				(layout.version < 10 && entry.name.startsWith("draft_")) ||
				layout.omitted.includes(entry.name)
			)
				continue;
			let statement = developmentDdl(entry.name, entry.sql, layout.version);
			if (layout.version < 9)
				statement = statement
					.replace(
						" video_codec TEXT CHECK (video_codec='hevc-main10'), video_colour TEXT CHECK (video_colour IN ('bt709','hlg')),",
						"",
					)
					.replace(
						" CHECK ((video_codec IS NULL) = (video_colour IS NULL) AND (video_codec IS NULL OR mime='video/mp4')),",
						"",
					);
			if (layout.version < 8) {
				if (entry.name === "image_job_file_dispatch") continue;
				statement = statement
					.replace("('waiting','claimed'", "('claimed'")
					.replace(",'key-changed','cancelled'", "")
					.replace(/ file_dispatch_place INTEGER.*?, file_stop TEXT/, " file_stop TEXT");
			}
			await db.run(sql.raw(statement));
		}
		if ((await schemaFingerprint(db)) !== layout.fingerprint)
			throw new Error(`Fixture differs from the original ${layout.name} v${layout.version} DDL.`);
		await db.run(sql`INSERT INTO installation_schema VALUES (1,${layout.version})`);
		await db.run(sql`INSERT INTO installation VALUES (1,${id},1)`);
		await db.run(sql`INSERT INTO owner VALUES (1,'creator','fixture',0)`);
	} finally {
		await client.close();
	}
	const marker = join(directory, "installation.id");
	const text = `v${layout.version}\n${id}`;
	await writeFile(marker, text, { mode: 0o600 });
	return { database, marker, text };
}
