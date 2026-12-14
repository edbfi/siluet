// Muse Video and HappyHorse 1.1 accept ordered public image links without roles.
export const toapisImageLinks = {
	min: 1,
	max: 9,
	order: { caveat: true },
	httpsOnly: true,
} as const;
