import {
	badge,
	confirmDialog,
	diagnosticLog,
	modelList,
	providerTabs,
	settingSwitch,
	settings,
	settingsTabs,
	studioButton,
	studioPanel,
	themePicker,
} from "#styled-system/recipes";

// Panda resolves these calls at build time, including each tone selected by live status.
export const setting = settings();
export const settingsPanel = `${studioPanel()} ${setting.panel}`;
export const categoryTabs = settingsTabs({ level: "category" });
export const sectionTabs = settingsTabs({ level: "section" });
export const providerCards = providerTabs();
export const models = modelList();
export const picker = themePicker();
export const switchControl = settingSwitch();
export const dialog = confirmDialog();
export const logStyles = diagnosticLog();

export const secondaryButton = studioButton({ appearance: "secondary" });
export const dangerButton = studioButton({ appearance: "dangerSolid" });
export const secondaryAction = `${secondaryButton} ${setting.action}`;
export const dangerAction = `${studioButton({ appearance: "danger" })} ${setting.action}`;

export const badges = {
	neutral: badge({ tone: "neutral" }),
	caution: badge({ tone: "caution" }),
	danger: badge({ tone: "danger" }),
	success: badge({ tone: "success" }),
	stale: badge({ tone: "stale" }),
};
