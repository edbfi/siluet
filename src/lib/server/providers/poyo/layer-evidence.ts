// The pinned catalog projection is distributed under scripts/media-catalog/sources/LICENSE.poyo.
// The status and model Markdown picked up the same 372-byte Mintlify agent front matter.
// Stripping exactly that block and its blank separator reproduces both approved body digests.
export const poyoLayerEvidence = {
	guide: {
		url: "https://docs.poyo.ai/api-manual/image-series/seedream-5-5-layerize.md",
		sha256: "4a302abebda2bfc1918a336bdf14b31dee8ba2c6ede414e53ec41f9951d815cd",
		bodySha256: "c40696727a8994bd6f3366954657192eec2151e3b421da2ebfce938d061cb5b2",
	},
	openapi: {
		url: "https://docs.poyo.ai/api-manual/image-series/seedream-5-5-layerize.json",
		sha256: "6903ac2e143b4b15f18322dba686070770b75db1c1c8bb93eb019dc6a4f1270e",
	},
	status: {
		url: "https://docs.poyo.ai/api-manual/task-management/status.md",
		sha256: "540295769ceee3d41c3b866f45086b10514ade31487a3877d4a7db11766cdcbb",
		bodySha256: "26a5e20eb2ab053df2c58dbee267bbbb5008d8ca03f84cc9cd9a0f12e0bd7b66",
	},
	upload: {
		url: "https://docs.poyo.ai/api-manual/file-series/upload-stream.md",
		sha256: "3211049805b24832606b766a66fcc59a7feac5599106e5bcfd3116155bb20499",
		bodySha256: "a451ed0045ffc5ab3ebedb8a17bdfdab7498a9484cfc54a0bd0ca36d9da52363",
	},
	catalog: {
		revision: "ecfa1803c30eb12678cc86fac18a51e5ce5fd697",
		sha256: "75893a2f0d1a356978ce024d7b9cc82c84c49d344b7f5812a57767c761d0ce5d",
	},
} as const;
