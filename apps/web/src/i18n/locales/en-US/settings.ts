import type { ResourceNode } from "@hdm/i18n";

const settings: ResourceNode = {
  analysis: {
    limits: {
      total: {
        label: "Total in-flight tasks",
        hint: "Outermost limit across all task types",
      },
      image: {
        label: "Image processing",
        hint: "Thumbnails, color extraction and other light tasks",
      },
      video: {
        label: "Video processing",
        hint: "Video / audio frame extraction, most CPU-intensive",
      },
      hash: {
        label: "Full hash",
        hint: "Content hash used for duplicate detection",
      },
      embed: {
        label: "Image embeddings",
        hint: "CLIP inference; ONNX sessions are heavy, default 1",
      },
      text: {
        label: "Text embeddings",
        hint: "Title / description encoding, lighter than images",
      },
      asr: { label: "Speech transcription", hint: "whisper transcription, default 1" },
    },
    toggles: {
      thumbnail: {
        label: "Thumbnail generation",
        hint: "Generate previews for images / videos. New assets have no thumbnail when disabled.",
      },
      color: {
        label: "Dominant color extraction",
        hint: "Extract a dominant color for placeholder backgrounds.",
      },
      embed: {
        label: "Semantic embeddings",
        hint: "Image / text / subtitle vectors for semantic search. No new vectors are generated when disabled.",
      },
      asr: {
        label: "Speech transcription",
        hint: "Extract speech from videos into text. New tasks still queue when disabled but will not run; they resume automatically when re-enabled.",
      },
    },
    asrLanguages: {
      auto: "Auto detect",
      zh: "Chinese",
      yue: "Cantonese",
      en: "English",
      ja: "Japanese",
      ko: "Korean",
      fr: "French",
      de: "German",
      es: "Spanish",
      ru: "Russian",
    },
    toasts: {
      concurrencySaved: "Concurrency settings applied",
      concurrencySavedDesc: "Running tasks will not be interrupted",
      invalidThreads: "Invalid thread count",
      invalidThreadsDesc: "Enter an integer between 1 and 16",
      asrSaved: "Transcription preferences saved",
      asrSavedDesc: "Applies to the next transcription task; running tasks are unaffected",
    },
    togglesTitle: "Analysis switches",
    togglesDesc:
      "When a task type is disabled, queued and future tasks of that type stay pending and consume no resources; they resume automatically when re-enabled. Full hashing is required for deduplication and is always on.",
    enabled: "Enabled",
    disabled: "Disabled",
    limitsTitle: "Concurrency limits",
    limitsDesc:
      "Controls how many analysis tasks run at once. Changes apply immediately without interrupting running tasks. Higher values are faster but use more CPU / memory.",
    range: "Range {{min}}–{{max}}",
    apply: "Apply concurrency limits",
    discard: "Discard changes",
    asrTitle: "Transcription preferences",
    asrDesc:
      "Applies only to Speech transcription tasks and is read at the start of each run. The model is determined by the Whisper toggle under Models.",
    languageLabel: "Recognition language",
    languageHint:
      "Specifying a known language is more accurate; use auto detect when unsure.",
    threadsLabel: "whisper threads",
    threadsHint:
      "1–16, default 4. Leaving one or two cores for ffmpeg and the UI is usually more stable.",
    saveAsr: "Save transcription preferences",
    info: "These are global settings and apply to all libraries. Semantic embeddings require installed CLIP / text encoding models; speech transcription requires a whisper model, otherwise related tasks fail with a message.",
    loadError: "Failed to load settings; showing default values.",
    cpuHint:
      "Disabling expensive analysis or lowering concurrency can significantly reduce background CPU usage.",
  },
  importFilter: {
    savedTitle: "Filter rules saved",
    savedWarnings:
      "{{count}} lines with syntax errors were skipped; the remaining rules still apply",
    savedDesc: "Future scans and file watching will skip paths according to the new rules",
    saveFailed: "Save failed",
    rescanStarted: "Rescan started",
    rescanStartedDesc:
      "The scan runs in the background; existing assets are not deleted when rules change",
    rescanFailed: "Rescan failed",
    fileLoaded: "Loaded {{name}}",
    fileLoadedDesc: "The content is still a draft. Click Save after reviewing.",
    readFailed: "Failed to read file",
    p1: "This is the single import admission control: there is no extension whitelist; anything not excluded here is ingested (images, videos, audio, documents, .sql, etc.). Written in .gitignore syntax, a matching directory skips its entire subtree and is not traversed or ingested. Rules are relative to each scan root, so the same node_modules/ applies to D:\\ and D:\\media.",
    p2: "! negation only rescues sibling paths and cannot rescue files inside an excluded directory (same as git). Files starting with . or ~, and system files such as Thumbs.db, are built-in rules and always skipped. Files without an extension are also skipped (rules cannot express them). Existing assets are unaffected; use Trash to clean them up.",
    p3: "Check the default rules before scanning a system drive: Insert default rules covers Windows folders, Program Files, build output, logs and library files; clearing the rules means everything is ingested.",
    aria: "Import filter rules",
    warningLine: "Line {{line}}: {{message}} (line skipped)",
    loadFailed: "Failed to load rules: {{error}}",
    saving: "Saving…",
    save: "Save",
    undo: "Undo changes",
    insertDefaults: "Insert default rules",
    importGitignore: "Import .gitignore",
    rescan: "Rescan watched folders",
    rescanning: "Submitted…",
    rescanTitleNoRoots: "Add a watched folder first",
    rescanTitle: "Rescan watched folders with the current rules",
    dirty: "Unsaved changes",
  },
};

export default settings;
