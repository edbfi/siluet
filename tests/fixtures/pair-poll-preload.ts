import { fixturePreload } from "./fixture-preload";
export const {
	bind: bindPairPollPreload,
	ready: pairPollPreloadReady,
	send: fetchPairPollFixture,
} = fixturePreload(Symbol.for("siluet.fixture.pairPoll"), "pair polling");
