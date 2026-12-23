/** Each way an installation can lose the key that signed a Review, and which refusal follows. */
export const signingKeyChanges = [
	["lost", "DELETE FROM image_review_key", "unreadable"],
	["damaged", "UPDATE image_review_key SET secret='damaged'", "unreadable"],
	["replaced", "UPDATE image_review_key SET secret=lower(hex(randomblob(32)))", "replaced"],
] as const;
