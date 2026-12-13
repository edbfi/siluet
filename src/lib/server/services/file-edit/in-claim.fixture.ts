import type { Installation } from "../../db/installation";

/** Runs `after` with each result of `method` inside the claim transaction. */
export const inClaim =
	(method: "get" | "run" | "all", after: (result: unknown) => void) =>
	(db: Installation): Installation => ({
		...db,
		use: (work) =>
			db.use((tx) =>
				work(
					new Proxy(tx, {
						get(target, key) {
							if (key !== "transaction") return Reflect.get(target, key);
							return (run: (trx: unknown) => Promise<unknown>, options: unknown) =>
								target.transaction(
									(trx) =>
										run(
											new Proxy(trx, {
												get(inner, name) {
													if (name !== method) return Reflect.get(inner, name);
													return async (query: Parameters<typeof inner.get>[0]) => {
														const result = await (method === "all"
															? inner.all(query)
															: inner[method](query));
														after(result);
														return result;
													};
												},
											}),
										) as never,
									options as never,
								);
						},
					}),
				),
			),
	});
