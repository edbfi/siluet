import { expect, test } from "bun:test";
import { type AddressHistory, rememberAddress } from "./job-result-history";

const keys = { digest: (url: string) => Bun.SHA256.hash(url, "hex") };
const clip = "http://CDN.example.net:80/a/../item?version=1#video";
const same = "https://cdn.example.net/item?version=1#changed";
const frame = "https://cdn.example.net/item?version=2";
const fallback = "https://cdn.example.net/fallback";

function record(
	history: AddressHistory,
	position: number,
	url: string,
	deadline: number,
	role: "primary" | "alternate" = "primary",
) {
	return rememberAddress(history, { position, role, url }, deadline, keys, "pair");
}

test("pair history keeps a replaced address at its position through restart and role changes", () => {
	const history: AddressHistory = { entries: [] };
	expect(record(history, 1, clip, 20)).toEqual({ deadline: 20 });
	expect(record(history, 1, `${clip}2`, 25)).toEqual({ deadline: 20 });
	expect(record(history, 1, "https://cdn.example.net/new", 30)).toEqual({ deadline: 30 });
	expect(record(history, 1, fallback, 30, "alternate")).toEqual({ deadline: 30 });
	const saved = JSON.stringify(history);
	expect(saved).not.toContain("cdn.example.net");
	const restored = JSON.parse(saved);
	expect(record(restored, 2, same, 10)).toBeNull();
	expect(record(restored, 2, fallback, 10)).toBeNull();
	expect(record(restored, 2, frame, 30)).toEqual({ deadline: 30 });
	expect(record(restored, 1, same, 40, "alternate")).toEqual({ deadline: 20 });
	expect(record(restored, 1, same, 15, "alternate")).toEqual({ deadline: 15 });
	expect(record(restored, 1, clip, 40)).toEqual({ deadline: 15 });
	expect(restored.entries).toHaveLength(5);
});

test("pair history refuses ambiguous replacements at capacity and retains proven addresses", () => {
	const history: AddressHistory = { entries: [] };
	for (let i = 0; i < 32; i++)
		expect(record(history, 1, `https://cdn.example.net/${i}`, 20)).toEqual({ deadline: 20 });
	expect(record(history, 3, frame, 30)).toBeNull();
	expect(record(history, 2, frame, 25)).toEqual({ deadline: 25 });
	expect(record(history, 1, clip, 30)).toBeNull();
	const restored = JSON.parse(JSON.stringify(history));
	expect(record(restored, 2, same, 30)).toBeNull();
	expect(record(restored, 2, frame, 40)).toEqual({ deadline: 25 });
	expect(restored.entries).toHaveLength(33);
});
