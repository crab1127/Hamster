/** 设置模块路由与页内锚点。 */

export const SETTINGS_PATH = "/settings";

export const SETTINGS_DUPLICATES_HASH = "duplicates";
export const SETTINGS_IMPORT_HASH = "import";
export const SETTINGS_MODELS_HASH = "models";
export const SETTINGS_TOOLS_HASH = "tools";

export const settingsDuplicatesPath = () => `${SETTINGS_PATH}#${SETTINGS_DUPLICATES_HASH}`;
