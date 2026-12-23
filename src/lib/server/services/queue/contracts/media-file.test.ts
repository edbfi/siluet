import { expect, test } from "bun:test";
import { mediaFile } from "./media-file";

const file = (link: string) => mediaFile(new URL(link));

test.each([
	[
		"https://store.example.com/me/a%20clip.mp4?sig=1#t=2",
		"https://store.example.com/me/a%20clip.mp4",
	],
	["https://store.example.com/me/a%20clip.mp4", "http://store.example.com/me/a clip.mp4?sig=2"],
	["https://store.example.com/me/clip.mp4", "https://STORE.example.com./me/clip%2Emp4"],
	["https://store.example.com/clip.mp4", "https://store.example.com:443/%63lip.mp4"],
	["https://store.example.com/clip.mp4", "http://store.example.com:443/clip.mp4"],
	["https://store.example.com/clip.mp4", "http://store.example.com.:443/clip.mp4"],
	["https://store.example.com:8443/clip.mp4", "http://store.example.com.:8443/clip.mp4"],
	["https://store.example.com/caf%E9.mp4", "https://store.example.com/caf%e9.mp4"],
	["https://store.example.com/caf%E9.mp4", "https://store.example.com/%63af%E9.mp4"],
	["https://store.example.com/%zz/%63.mp4", "https://store.example.com/%zz/c.mp4"],
	["https://store.example.com/caf%C3%A9.mp4", "https://store.example.com/café.mp4"],
	["https://store.example.com/me/clip.mp4", "https://store.example.com/me/clip.mp4/"],
	["https://store.example.com/me/clip.mp4", "https://store.example.com//me///clip.mp4"],
	["https://store.example.com/me/clip.mp4", "https://store.example.com/me%2Fclip.mp4"],
	["https://store.example.com/me/clip.mp4", "https://store.example.com/me/%2fclip.mp4%2F"],
	["https://store.example.com", "https://store.example.com/?sig=1"],
	["https://store.example.com/take.mp4", "https://store.example.com/unused/..%2ftake.mp4"],
	[
		"https://store.example.com/me/take.mp4",
		"https://store.example.com/me/a/b/..%2F..%2f.%2Ftake.mp4",
	],
	[
		"https://store.example.com/me/take.mp4",
		"https://store.example.com/me//a%2F%2F%2e%2E%2ftake.mp4",
	],
	["https://store.example.com/take.mp4", "https://store.example.com/a/..%2f..%2f..%2ftake.mp4"],
])("%s is the same file as %s", (a, b) => expect(file(a)).toBe(file(b)));

test.each([
	["https://store.example.com/me/clip.mp4", "https://store.example.com/me/Clip.mp4"],
	["https://store.example.com/me/clip.mp4", "https://store.example.com/you/clip.mp4"],
	["https://store.example.com/me/clip.mp4", "https://other.example.com/me/clip.mp4"],
	["https://store.example.com/me/clip.mp4", "https://store.example.com:8443/me/clip.mp4"],
	["https://store.example.com/caf%E9.mp4", "https://store.example.com/caf%C3%A9.mp4"],
	["https://store.example.com/me/clip.mp4", "https://store.example.com/meclip.mp4"],
	["https://store.example.com/me/take.mp4", "https://store.example.com/me/..%2ftake.mp4"],
	["https://store.example.com/me/take.mp4", "https://store.example.com/me/..take.mp4"],
])("%s is another file than %s", (a, b) => expect(file(a)).not.toBe(file(b)));
