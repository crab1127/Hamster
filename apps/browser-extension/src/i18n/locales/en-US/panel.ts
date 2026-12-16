import type { ResourceNode } from "@hdm/i18n";

const panel: ResourceNode = {
  modes: {
    sniff: "Sniff",
    probe: "Resolve",
  },
  loading: {
    sniffing: "Sniffing page",
  },
  header: {
    tabUnreadable: "Cannot read the current tab",
    noTab: "No sniffable tab",
    readingTab: "Reading current tab…",
    refresh: "Refresh",
    refreshTitle: "Sniff the current page again",
  },
  errors: {
    tabContextLost:
      "Cannot read the current tab: this side panel lost its extension context after the extension reloaded. Click \"Reload panel\" below.",
    slowSniff:
      "No media from this page after {{seconds}} seconds (tab {{tabId}}). The page script may have expired: click \"Reload page\" first; if it is still spinning, click \"Reload panel\".",
  },
  health: {
    bannerTitle: "MediaForge server not connected",
    tried:
      "Tried ports {{tried}}, none responded. Start the desktop app or run pnpm dev:server first.",
    hint: "Start the MediaForge desktop app (or pnpm dev:server) first.",
  },
  notes: {
    separator: "; ",
    ignoredSegments: "Ignored {{count}} stream segments",
    networkTruncated: "Too many network records; only the first part was kept",
    skippedPrefix: "Ignored {{details}}",
    skippedSeparator: ", ",
    skippedInline: "{{count}} inline streams",
    skippedUnsupported: "{{count}} unsupported formats",
    skippedOther: "{{count}} unparseable items",
  },
  batch: {
    selectAllAria: "Select all filtered results",
    selectAll: "Select all",
    selected: "Selected {{count}}",
    importSelected: "Import selected",
    importSelectedCount: "Import selected ({{count}})",
    importing: "Importing…",
    importAria: "Import selected",
    collectPage: "Collect page",
    collectPageAria: "Collect page",
    collectPageTitle:
      "Send the whole page URL to yt-dlp (required for blob: streams on sites like Bilibili / YouTube)",
  },
  tasks: {
    aria: "Collection task progress",
    failed: "Failed",
    completed: "Done",
    paused: "Paused",
    cancelled: "Cancelled",
  },
  states: {
    emptyTitle: "No sniffable tab",
    errorTitle: "Unable to read media from this page",
    unsupportedDesc:
      "Browser internal pages, extension stores and PDF previews have no content script. Try a regular web page.",
    emptyDesc: "Switch to a regular web page tab, then open the side panel.",
    reloadPage: "Reload page",
    reloadPanel: "Reload panel",
    noItemsTitle: "No importable media found on this page",
    noItemsDesc:
      "Scanned page elements and network requests from this page; inline player streams (blob:) can only be collected as a whole page, or switch to \"Resolve\" to hand the page URL to yt-dlp.",
    truncated: "Too many media on this page; showing the first {{count}} only.",
    showMore: "Show {{pageSize}} more ({{remaining}} left)",
  },
  footer: {
    total: "{{count}} items",
    probeMode: "Link resolve",
    discovered: " · {{count}} extra found",
    shown: " · {{count}} shown",
    done: " · {{count}} imported",
    failed: " · {{count}} failed",
    notifications: "Notifications",
    notificationsAria: "Open notifications",
    library: "Library",
  },
  filters: {
    kinds: {
      all: "All",
      image: "Images",
      video: "Videos",
      audio: "Audio",
    },
    resolution: {
      aria: "Filter by resolution",
      all: "Resolution",
      "720": "≥ 720p",
      "1080": "≥ 1080p",
      "2k": "≥ 2K",
      "4k": "≥ 4K",
      custom: "Custom…",
    },
    size: {
      aria: "Filter by file size",
      all: "Size",
      small: "< 100 KB",
      medium: "100 KB–1 MB",
      large: "1–10 MB",
      xl: "> 10 MB",
      custom: "Custom…",
    },
    orientation: {
      aria: "Filter by orientation",
      all: "Orientation",
      landscape: "Landscape",
      portrait: "Portrait",
      square: "Square",
    },
    sort: {
      aria: "Sort by",
      default: "Page order",
      size: "Size",
      dimensions: "Dimensions",
      duration: "Duration",
    },
    format: "Format",
    formatAria: "Filter by file format",
    shown: "{{count}} items",
    clear: "Clear",
    clearTitle: "Clear all filters",
    minEdge: "Short edge ≥",
    minSize: "Size ≥",
    hideTiny: "Hide small images (short edge < {{edge}}px, {{count}})",
    emptyTitle: "No media under current filters",
    emptyDesc:
      "Items with unknown dimensions or size are not filtered out, so an empty list usually means the thresholds are too high.",
    clearFilter: "Clear filters",
  },
  card: {
    notImportable: "Cannot import",
    notImportableTitle:
      "The server has no decoder for this format (AVIF / HEIC); the import will be rejected",
    status: {
      queued: "Queued",
      running: "Importing…",
      done: "Imported",
      deduped: "Already exists",
      error: "Failed",
    },
    importStatusAria: "Import status: {{status}}",
    select: "Select",
    cannotImport: "Cannot import: ",
    sourceNetwork: "Network",
    sourcePerformance: "Performance",
    openOriginal: "Open the original file in a new tab",
  },
  probe: {
    offline:
      "MediaForge server not connected: start the desktop app (or pnpm dev:server) first",
    errorWithCode: "{{message}} ({{code}})",
    notLink: "Dropped item is not an http(s) link",
    clipboardEmpty: "Clipboard is empty",
    clipboardUnavailable:
      "Cannot read clipboard; paste directly into the input (Ctrl+V)",
    dropHint: "Release to resolve this link",
    inputPlaceholder:
      "Paste a video page / image URL, or drag a link into the side panel",
    inputAria: "Link to resolve",
    parseAria: "Resolve link",
    parse: "Resolve",
    noPageUrl: "Cannot read current tab URL",
    parsePageTitle: "Resolve {{title}}",
    parsePageAria: "Resolve current page",
    parsePage: "Resolve this page",
    pasteClipboard: "From clipboard",
    clearTitle: "Clear resolved history (does not affect created tasks)",
    clear: "Clear",
    serverYtdlp: "Server yt-dlp",
    noPageUrlHint:
      "Cannot read the current tab URL: paste or drop a link instead.",
    emptyTitle: "Drop a link here, or click \"Resolve this page\"",
    emptyDesc:
      "Pages like Bilibili / YouTube are handled by the server's yt-dlp, galleries by gallery-dl, and images / direct links via HTTP download. Results list selectable formats; pick one and download. Results stay until you clear them, so resolving the next link won't wipe them.",
    pending: "Resolving… (video pages run yt-dlp once; usually a few seconds)",
    parseFailed: "Resolve failed",
    image: "Image",
    galleryCount: "Gallery · {{count}} items",
    torrentCount: "Torrent · {{count}} files",
    formatsCount: "{{count}} formats",
    directLink: "Direct link",
    cached: "Cache hit",
    parseTime: "Resolved in {{seconds}}s",
    playlistSuffix: " · Playlist ({{count}} items)",
    playlistNotice:
      "This is a playlist. Only the first resolved item is downloaded this round (--no-playlist). To download the whole playlist, paste its URL on the Collect page in the library.",
    formatsTitle: "Available formats ({{count}})",
    noFormats:
      "No selectable formats were listed for this URL (usually a direct link). Downloading will use yt-dlp's default selector.",
    downloadAria: "Download this link",
    downloadDirect: "Download this link",
    downloadGallery: "Download whole gallery",
    downloadSelected: "Download selected format",
    downloadDefault: "Download (default quality)",
    reparseTitle:
      "Resolve again (server caches for 5 minutes; click for the latest formats)",
    reparseAria: "Resolve again",
    retryAria: "Retry resolve",
  },
};

export default panel;
