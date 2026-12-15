import type { ResourceNode } from "../../core";

const common: ResourceNode = {
  action: {
    save: "Save",
    cancel: "Cancel",
    confirm: "Confirm",
    delete: "Delete",
    close: "Close",
    retry: "Retry",
    refresh: "Refresh",
    reload: "Reload",
    clear: "Clear",
    reset: "Reset",
    search: "Search",
    copy: "Copy",
    more: "More",
  },
  state: {
    loading: "Loading…",
    unknownError: "Unknown error",
  },
  language: {
    label: "Language",
    hint: "Interface language. Changes take effect immediately.",
  },
  server: {
    connected: "Server connected",
    disconnected: "Server disconnected",
    checking: "Checking server",
    connecting: "Connecting to server…",
    version: "Server v{{version}}",
  },
};

export default common;
