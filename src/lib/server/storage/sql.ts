import { sql } from "drizzle-orm";

export const list = (values: readonly unknown[]) =>
	sql.join(
		values.map((value) => sql`${value}`),
		sql`, `,
	);
