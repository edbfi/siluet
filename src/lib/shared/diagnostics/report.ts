export type SupportReport = { filename: string; text: string };

export const promptHeading = "Prompt (included by you)\n";

export type ReportView = SupportReport | "unavailable" | "no-events" | "no-problem" | null;

export const reportWarning =
	"Siluet hides keys, links and paths it recognizes, but can miss a secret with no recognizable shape.";
