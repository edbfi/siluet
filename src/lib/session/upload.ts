import { authenticatedRequest, checkAbort } from "./authenticated-request";
import type { SessionClient } from "./session-client";

type UploadInit = {
	method?: string;
	headers?: HeadersInit;
	body?: File;
	signal?: AbortSignal;
	siluetSession?: string;
	onStart?: (resending: boolean) => void;
	onProgress?: (loaded: number, total: number) => void;
	onSent?: () => void;
	onRefused?: () => void;
};

/** Send a file to the studio with this tab's session, reporting progress, which `fetch` cannot. */
export function authenticatedUpload(client: SessionClient, create = () => new XMLHttpRequest()) {
	return async (input: string, init: UploadInit) => {
		const url = new URL(input, location.href);
		if (url.origin !== location.origin) throw new TypeError("Upload requires the studio's origin.");
		const { body, signal, siluetSession, onStart, onProgress, onSent, onRefused } = init;
		const method = (init.method ?? "GET").toUpperCase();
		let sent = false;
		return authenticatedRequest(client, { url, method, signal, siluetSession, onRefused }, () => {
			const headers = new Headers(init.headers);
			return {
				headers,
				transport: (outgoing = headers) =>
					new Promise<Response>((resolve, reject) => {
						checkAbort(signal);
						const xhr = create();
						const detach = () => {
							xhr.onabort = null;
							signal?.removeEventListener("abort", stop);
						};
						const fail = (error: unknown) => {
							detach();
							reject(error);
						};
						const abort = () => fail(new DOMException("The request was aborted.", "AbortError"));
						const stop = () => {
							abort();
							xhr.abort();
						};
						const unreachable = () => fail(new TypeError("The studio did not answer the upload."));
						xhr.onerror = unreachable;
						xhr.ontimeout = unreachable;
						xhr.onabort = abort;
						xhr.onload = () => {
							try {
								const headers = new Headers();
								for (const line of xhr.getAllResponseHeaders().split("\r\n")) {
									const separator = line.indexOf(":");
									if (separator > 0)
										headers.append(line.slice(0, separator), line.slice(separator + 1));
								}
								const { status, statusText } = xhr;
								const body =
									status === 204 || status === 205 || status === 304 ? null : xhr.response;
								const response = new Response(body, { status, statusText, headers });
								detach();
								resolve(response);
							} catch (error) {
								fail(error);
							}
						};
						let uploaded = false;
						const finishedSending = () => {
							if (uploaded) return;
							uploaded = true;
							onSent?.();
						};
						xhr.upload.onprogress = (event) => {
							if (!event.lengthComputable || uploaded) return;
							// Firefox can report all bytes before it dispatches the upload's load event.
							if (event.loaded === event.total) finishedSending();
							else onProgress?.(event.loaded, event.total);
						};
						xhr.upload.onload = finishedSending;
						xhr.open(method, url.href);
						xhr.responseType = "arraybuffer";
						for (const [name, value] of outgoing) xhr.setRequestHeader(name, value);
						signal?.addEventListener("abort", stop, { once: true });
						try {
							onStart?.(sent);
							checkAbort(signal);
							xhr.send(body ?? null);
							sent = true;
						} catch (error) {
							fail(error);
						}
					}),
			};
		});
	};
}
