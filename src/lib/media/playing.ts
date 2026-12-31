type Player = Pick<HTMLMediaElement, "paused" | "currentTime">;

/**
 * Tells whether a player has moved on since it was last looked at. One whose connection broke is not
 * paused either, but stands still.
 */
export function watchPlayers(players: () => Iterable<Player>) {
	const seen = new WeakMap<Player, number>();
	return () => {
		let isPlaying = false;
		for (const player of players()) {
			const { paused, currentTime } = player;
			if (!paused && seen.get(player) !== currentTime) isPlaying = true;
			seen.set(player, currentTime);
		}
		return isPlaying;
	};
}
