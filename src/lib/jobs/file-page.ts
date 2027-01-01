/** A file outlives its job. Keep its identity whichever page can still show it. */
export function filePage(job: string | undefined, file?: string) {
	const path = job ? `/jobs/${encodeURIComponent(job)}` : "/gallery";
	return file ? `${path}?file=${encodeURIComponent(file)}` : path;
}
