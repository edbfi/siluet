/** Each way an installation can lose the key that signed a Review. */
export const signingKeyChanges = [
	["lost", "DELETE FROM image_review_key"],
	["damaged", "UPDATE image_review_key SET secret='damaged'"],
	["replaced", "UPDATE image_review_key SET secret=lower(hex(randomblob(32)))"],
] as const;
