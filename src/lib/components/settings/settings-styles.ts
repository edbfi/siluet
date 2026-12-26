import {
	badge,
	dialog as dialogRecipe,
	eventList,
	settingSwitch,
	settings,
	settingsTabs,
	studioButton,
	studioPanel,
	themePicker,
} from "#styled-system/recipes";

export const setting = settings();
export const settingsPanel = `${studioPanel()} ${setting.panel}`;
export const categoryTabs = settingsTabs();
export const picker = themePicker();
export const switchControl = settingSwitch();
export const dialog = dialogRecipe();
export const events = eventList();

export const secondaryButton = studioButton({ appearance: "secondary" });
export const dangerButton = studioButton({ appearance: "dangerSolid" });
export const secondaryAction = `${secondaryButton} ${setting.action}`;
export const dangerAction = `${studioButton({ appearance: "danger" })} ${setting.action}`;

export const badges = {
	neutral: badge({ tone: "neutral" }),
	warning: badge({ tone: "warning" }),
	danger: badge({ tone: "danger" }),
	success: badge({ tone: "success" }),
};
