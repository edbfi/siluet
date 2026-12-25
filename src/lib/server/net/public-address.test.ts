import { expect, test } from "bun:test";
import { isPublicHost } from "./public-address";

const host = (value: string) => new URL(`https://${value}/`).hostname;

test.each([
	"files.example.com",
	"a.b-c.co.",
	"93.184.216.34",
	"172.32.0.1",
	"100.128.0.1",
	"[2606:4700:4700::1111]",
	"[2001:4860:4860::8888]",
])("%s is public", (value) => {
	expect(isPublicHost(host(value))).toBe(true);
});

test.each([
	"localhost",
	"studio.local",
	"api.internal",
	"router",
	"0.0.0.0",
	"10.1.2.3",
	"127.0.0.1",
	"0x7f.1",
	"2130706433",
	"100.64.0.1",
	"169.254.169.254",
	"172.16.0.1",
	"192.168.1.1",
	"192.0.2.1",
	"198.18.0.1",
	"203.0.113.9",
	"224.0.0.1",
	"255.255.255.255",
	"[::1]",
	"[::]",
	"[::ffff:127.0.0.1]",
	"[64:ff9b::7f00:1]",
	"[fc00::1]",
	"[fe80::1]",
	"[2001:db8::1]",
	"[2002:7f00:1::]",
])("%s is not public", (value) => {
	expect(isPublicHost(host(value))).toBe(false);
});
