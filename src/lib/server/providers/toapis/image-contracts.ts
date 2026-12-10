import type { QueueKey } from "../../../shared/media-catalog/queue-row";
import type { RowSchemas } from "../../../shared/media-catalog/schema";
import contracts from "./image-contracts.json";
import schemas from "./queue-schemas.json";

export type ToapisRowSchemas = { readonly top: RowSchemas; readonly metadata: RowSchemas };

function lookup<T>(rows: Readonly<Record<string, T>>, key: QueueKey): T | undefined {
	if (key.provider !== "toapis") return undefined;
	const id = `${key.model} ${key.operation}`;
	return Object.hasOwn(rows, id) ? rows[id] : undefined;
}

export const toapisImageContract = (key: QueueKey) => lookup(contracts.rows, key);
export const toapisSchemas = (key: QueueKey) =>
	lookup(schemas as unknown as Readonly<Record<string, ToapisRowSchemas>>, key);
