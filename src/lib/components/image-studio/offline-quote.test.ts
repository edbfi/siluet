import { expect, test } from "bun:test";
import derivedFixture from "../../../../tests/fixtures/poyo-derived-rates.v2.json";
import { reviewBinding } from "../../server/services/queue/review-binding";
import { buildDerivedRequest, createDerivedDraft } from "../../shared/image-studio/derived";
import { editDisclosure } from "../../shared/image-studio/edit-disclosure";
import { queueRows } from "../../shared/media-catalog/image-queue";
import type { ImageQueueRow } from "../../shared/media-catalog/queue-row";
import type { PricingFeeds } from "../../shared/pricing/feeds";
import { decodePoyoV2Feed, type PoyoPricingFeedV2 } from "../../shared/pricing/poyo-feed";
import { derivedOfflineQuote } from "./offline-quote";

const feed = decodePoyoV2Feed(derivedFixture) as PoyoPricingFeedV2;
const now = Date.parse(feed.confirmedAt) + 1000;

test("the browser's offline quote equals the server's for a row whose billed field is fixed", () => {
	const shipped = queueRows.find(({ rateKey }) => rateKey === "grok-imagine-image-2.0");
	if (!shipped) throw new Error("grok-imagine-image-2.0 is a queued text row.");
	// The quality the table reads is sent as the row's fixed value, never as a draft option.
	const row: ImageQueueRow = {
		...shipped,
		fields: shipped.fields.filter(({ wire }) => wire !== "quality"),
		fixed: { ...shipped.fixed, quality: "low" },
	};
	const feeds: PricingFeeds = {
		poyo: feed,
		poyoBasis: {
			revision: feed.revision,
			feedSha256: "0".repeat(64),
			digests: { [shipped.rateKey as string]: row.basis },
		},
	};
	const draft = createDerivedDraft(row, "A lighthouse at dusk");
	expect(draft.options).not.toHaveProperty("quality");
	const browser = derivedOfflineQuote(feeds, row, draft, now);
	const { derivedTerms } = reviewBinding(() => "digest", editDisclosure);
	const live = {
		derived: true,
		count: 1,
		retryLimit: 0,
		key: row.key,
		draft,
		acceptUnknown: false,
		acknowledgeD4: false,
		token: undefined,
		row,
	} as const;
	const server = derivedTerms(live, buildDerivedRequest(row, draft), {} as never, feeds, 1, now);
	// 1K at low quality, one image: 8 credits in the pinned price table.
	expect(browser).toMatchObject({ status: "known", perRequest: "8" });
	expect(server.quote).toEqual(browser);
});
