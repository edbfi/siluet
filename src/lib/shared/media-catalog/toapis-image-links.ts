// Historical Muse Video and current HappyHorse 1.1 claims use ordered public image links without roles.
export const toapisImageLinks = {
	min: 1,
	max: 9,
	order: { caveat: true },
	httpsOnly: true,
} as const;
