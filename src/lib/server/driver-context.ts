import type { Driver, DriverContext } from "../core/driver";
import type { Diagnostics } from "./diagnostics";
import type { Network } from "./net/network";
import { createProviderFetch } from "./net/provider-fetch";

/** What a driver gets for its requests. Diagnostics note those that fail. */
export const driverContext = (
	driver: Driver,
	{
		key,
		signal,
		network,
		diagnostics,
		job,
	}: {
		key: string;
		signal: AbortSignal;
		network?: Network;
		diagnostics: Diagnostics;
		job?: string;
	},
): DriverContext => ({
	key,
	signal,
	fetch: createProviderFetch({
		network,
		signal,
		onExchange: (exchange) => diagnostics.recordExchange(driver, exchange, job),
	}),
});
