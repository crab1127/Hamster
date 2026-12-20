import type { ResourceNode } from "@hdm/i18n";

const ext: ResourceNode = {
  api: {
    offline: "Not connected to the MediaForge server",
    httpError: "Server returned HTTP {{status}}",
    badResponse: "The server did not return JSON",
  },
  client: {
    noBackgroundReply:
      "No reply from the background service worker (it may still be starting)",
    noReceiver:
      "No content script is available on this page (browser internal pages, the extension store and PDF previews cannot be sniffed)",
    portClosed:
      "The page script did not respond (it may be navigating); refresh and try again",
    noScriptReply:
      "The page script did not reply: scripts from an older extension version become stale after an update. Click \"Refresh page\" to recover.",
    noScriptResponse:
      "The page script did not respond: scripts from an older extension version become stale after an update. Refresh the page to recover.",
    noBackgroundResponse:
      "The background service worker did not respond (it may still be starting). Refresh and try again later.",
    emptyBackendReply: "No reply from the background service worker",
  },
  errors: {
    OFFLINE: "Not connected to the MediaForge server. Start the desktop app first.",
    NETWORK: "Request to the local server failed (connection refused or timed out)",
    BAD_RESPONSE: "The server did not return JSON",
    INVALID_URL:
      "Invalid address: only public http(s) URLs are allowed; private and loopback addresses are rejected",
    UNSUPPORTED_TYPE:
      "Not image content (the server checks file headers, so HTML error pages etc. are rejected)",
    FILE_TOO_LARGE: "File exceeds the 100 MB limit",
    FETCH_FAILED:
      "Download failed: hotlink protection, timeout or an upstream error",
    TOOL_NOT_READY: "yt-dlp is not installed yet. Install it on the Settings page before collecting.",
    INVALID_REQUEST: "Invalid request parameters",
    NOT_IMPLEMENTED: "This capability is not implemented on the server yet",
    INTERNAL_ERROR: "Internal server error",
    httpStatus: "Server returned HTTP {{status}}",
    httpStatusWithMessage: "Server returned HTTP {{status}}: {{message}}",
  },
  media: {
    image: "Image",
    video: "Video",
    audio: "Audio",
    skippedPrefix: "Ignored {{details}}",
    skippedSeparator: ", ",
    skippedInline: "{{count}} inline streams",
    skippedUnsupported: "{{count}} unsupported formats",
    skippedOther: "{{count}} unparseable",
  },
  server: {
    httpError: "{{baseUrl}} returned HTTP {{status}}",
    notServer: "{{baseUrl}} is not a MediaForge server",
    offline: "Not connected to the MediaForge server",
  },
  menu: {
    saveImage: "Save image to MediaForge",
    savePage: "Clip page content to library",
    shotPage: "Save full-page screenshot to library",
    shotRegion: "Save selected-region screenshot to library",
    collectPage: "Download page media to MediaForge",
    saveLink: "Save this link to library",
    collectLink: "Download this link's media to MediaForge",
    collectMedia: "Download page media to MediaForge",
    saveText: "Save selected text to library",
  },
  recent: {
    linkExists: "Already in library",
    linkSaved: "Link saved",
    textExists: "Already in library",
    textSaved: "Excerpt saved",
    clipWithImages: "Clipped body · {{count}} images localized",
    clipUpdated: "Clip updated",
    clipSaved: "Body clipped",
    shotPage: "Full-page screenshot",
    shotRegion: "Region screenshot",
    noTab: "No active tab found",
    framesJoined: "{{count}} frames stitched",
    savedToLibrary: "Added to library",
    pageTooLong: "Page is too long; captured only the first 30000px",
    shotExists: "The same screenshot is already in the library",
    shotQueued: "Added screenshot task",
    taskTimeout: "Task did not finish in time; it may have failed or been removed",
  },
  screenshot: {
    unsupportedEncoding: "Unsupported encoding returned by the screenshot",
    captureFailed: "Screenshot failed",
    cannotScroll: "The page cannot be scrolled",
    noTab: "No active tab found",
    pageNotCapturable:
      "This page cannot be captured (browser internal page / web store)",
    canvasFailed: "Failed to create offscreen canvas",
    noFrames: "No frames were captured",
    regionUnsupported:
      "Region capture is not supported on this page (browser internal page / web store)",
    tooLarge:
      "Screenshot is {{size}} MB, exceeding the 32 MB limit (the page is too long; try a region screenshot)",
  },
  capture: {
    confirm: "Confirm",
    cancel: "Cancel",
    hintDraw: "Drag to select a region; adjust after release · Esc to cancel",
    hintAdjust: "Drag to move · eight handles to resize · Enter to confirm",
    tooSmall: "Selection is too small; drag a larger box",
    cancelled: "Cancelled",
    regionTooSmall: "Selection too small",
  },
  clip: {
    noContent: "Could not extract the page content",
    tooShort: "Content is too short to be an article",
  },
  tasks: {
    failed: "Failed",
    completed: "Done",
    paused: "Paused",
    cancelled: "Cancelled",
  },
  quickAdd: {
    add: "Add",
    aria: "Add to MediaForge",
    adding: "Adding…",
    added: "Added",
    failed: "Failed to add",
  },
  background: {
    missingTabId: "Missing tab ID",
    missingImageUrl: "Missing image URL",
    missingCollectUrl: "Missing collection task parameters",
    missingProbeUrl: "Missing URL to resolve",
  },
};

export default ext;
