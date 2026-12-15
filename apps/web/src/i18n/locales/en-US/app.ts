import type { ResourceNode } from "@hdm/i18n";

const app: ResourceNode = {
  theme: {
    system: "System",
    light: "Light",
    dark: "Dark",
    toggleTitle: "Theme: {{mode}} (click for \"{{next}}\")",
    toggleAria: "Theme: {{mode}}. Click to switch.",
    sidebar: "Theme · {{mode}}",
  },
  rail: {
    modulesAria: "App modules",
    librariesAria: "Libraries",
    commonAria: "Modules",
    libraryAria: "Assets · {{name}}",
    collect: "Collector",
    tasks: "Tasks",
    browser: "Browser",
    settings: "Settings",
    current: "(current)",
    disabledHint: "{{label}} (create a library first)",
  },
  settings: {
    title: "Settings",
    navAria: "Settings sections",
    navGroup: "Preferences",
    sections: {
      appearance: {
        label: "Appearance",
        description:
          "Theme, default view and sorting for the asset page. Preferences apply across libraries and are saved in app settings.",
      },
      search: {
        label: "Search",
        description:
          "Default engine for semantic asset search, and management of address bar search engines.",
      },
      collect: {
        label: "Collection defaults",
        description:
          "Default quality and concurrent download limit when resolving links; concurrency changes apply immediately.",
      },
      scan: {
        label: "Scan policy",
        description:
          "Default import mode, folder mirroring by source directory and per-file size limit; changes apply to the next scan.",
      },
      analysis: {
        label: "Background analysis",
        description:
          "Toggles, concurrency limits and transcription preferences for thumbnails, colors, embeddings and ASR; changes apply immediately without restart.",
      },
      libraries: {
        label: "Libraries",
        description:
          "Create, import, rename, unregister and back up libraries; the default library also decides where extension screenshots and collections go.",
      },
      watch: {
        label: "Watched folders",
        description:
          "Folders registered per library for automatic tracking; new files are continuously ingested by the watcher.",
      },
      notifications: {
        label: "Notifications",
        description:
          "Inbox for scan and analysis failures: mark read, mark all read and clear.",
      },
      about: {
        label: "About",
        description:
          "Server version, launch at login, Agent MCP and browser extension setup guide.",
      },
      general: {
        label: "Asset management",
        description:
          "Deleted assets go to the sidebar's Trash, where they can be restored or permanently removed. More cleanup policies below.",
      },
      models: {
        label: "Models",
        description:
          "Install and enable local models; download sources include domestic mirrors or official ones.",
      },
      tools: {
        label: "External tools",
        description:
          "ffmpeg and yt-dlp are not bundled; download them on demand and update in place.",
      },
      import: {
        label: "Import filter rules",
        description:
          "The single gate for imports: any file not excluded here is ingested; matching directories are skipped entirely.",
      },
      duplicates: {
        label: "Duplicates",
        description:
          "Grouped by full hash; by default removed from the library only, disk files deleted only when checked.",
      },
    },
    appearance: {
      languageLabel: "Language",
      languageHint: "Interface language. Changes take effect immediately.",
      themeLabel: "Theme",
      themeHint:
        "Pick light or dark, or follow the system. The theme button at the bottom of the sidebar has the same effect.",
      themes: {
        system: {
          label: "Follow system",
          hint: "Switches automatically with the system appearance",
        },
        light: { label: "Light", hint: "Always use the light theme" },
        dark: { label: "Dark", hint: "Always use the dark theme" },
      },
      viewLabel: "Default asset view",
      viewHint:
        "Only applies when the link has no view parameter; switching the view manually still takes precedence for this session.",
      views: {
        grid: { label: "Grid", hint: "Equal-width cards in a neat grid" },
        list: { label: "List", hint: "One item per row with denser details" },
        justified: {
          label: "Justified rows",
          hint: "Rows with flexible height filling the width",
        },
        masonry: {
          label: "Masonry",
          hint: "Staggered columns of varying heights",
        },
      },
      sortLabel: "Default asset sorting",
      sortHint:
        "Sorting used when opening the library. After changing the sort manually, that choice is kept in the link and is not affected by this preference.",
      sorts: {
        newest: "Recently added",
        oldest: "Oldest added",
        nameAsc: "Name A→Z",
        sizeDesc: "Size, largest first",
        durationDesc: "Duration, longest first",
      },
      loadError:
        "Failed to load preferences; showing built-in defaults.",
    },
  },
  errors: {
    wrapper: "{{p0}} ({{p1}})",
    detail: "{{p0}}: {{p1}}",
    ASSET_NOT_FOUND: "Asset not found",
    LIBRARY_NOT_FOUND: "Library not found",
    LIBRARY_UNAVAILABLE: "Library unavailable",
    TAG_NOT_FOUND: "Tag not found",
    SCAN_NOT_FOUND: "Scan not found",
    BOARD_NOT_FOUND: "Board not found",
    BOARD_NODE_NOT_FOUND: "Board node not found",
    INVALID_PATH: "Invalid path",
    INVALID_FILTER: "Invalid filter",
    INVALID_TAG_NAME: "Invalid tag name",
    INVALID_REQUEST: "Invalid request",
    INVALID_SETTING: "Invalid setting",
    INVALID_URL: "Invalid URL",
    UNSUPPORTED_TYPE: "Unsupported media type",
    FETCH_FAILED: "Failed to fetch remote resource",
    FILE_TOO_LARGE: "File is too large",
    DUPLICATE_TAG: "Tag already exists",
    DUPLICATE_WATCH_ROOT: "Watch folder already exists",
    WATCH_ROOT_OVERLAP: "Watch folder overlaps an existing folder",
    ASSET_PATH_CONFLICT: "Asset path conflict",
    THUMBNAIL_NOT_READY: "Thumbnail is not ready",
    UNSUPPORTED_FORMAT: "Unsupported file format",
    FFMPEG_UNAVAILABLE: "ffmpeg is unavailable",
    DATABASE_UNAVAILABLE: "Database is unavailable",
    MODEL_NOT_READY: "Model is not ready",
    UPSTREAM_UNAVAILABLE: "Upstream service is unavailable",
    TOOL_NOT_READY: "Required tool is not ready",
    DOWNLOAD_TASK_NOT_FOUND: "Download task not found",
    DOWNLOAD_TASK_STATE: "This action is not available in the task's current state",
    RANGE_NOT_SATISFIABLE: "Requested range is not satisfiable",
    SUBTITLE_NOT_FOUND: "Subtitle not found",
    NOTIFICATION_NOT_FOUND: "Notification not found",
    NO_SOURCE_URL: "This asset has no source URL",
    SUBTITLE_FETCH_FAILED: "Failed to fetch subtitles",
    NOT_IMPLEMENTED: "This feature is not implemented yet",
    INTERNAL_ERROR: "Internal server error",
  },
};

export default app;
