/**
 * @codepress/design-kit's programmatic API. The command line (`design-kit`)
 * is a thin layer over these.
 */
export {
  CONFIG_NAME,
  ConfigError,
  SCHEMA_PATH,
  findConfig,
  loadConfig,
  resolveConfig,
  validate,
} from "./config.mjs";
export { captureStories, playwrightVersion } from "./capture-stories.mjs";
export { assertPageSources, capturePages } from "./capture-pages.mjs";
export { captureIos, simctlDriver } from "./capture-ios.mjs";
export { normalizeElements, renderIosScreenHtml } from "./ios.mjs";
export {
  COMPONENTS_SCHEMA_VERSION,
  captureComponents,
  discoverSourceComponents,
  sanitizeProps,
  unifyComponents,
} from "./capture-components.mjs";
export { findForbidden, forbiddenNeedles } from "./pages.mjs";
export { compose, find, loadKit, run as runKit } from "./kit.mjs";
export {
  CANVAS_INDEX_FILE,
  CANVAS_INDEX_SCHEMA_PATH,
  CANVAS_INDEX_VERSION,
  buildCanvasIndex,
  canvasIndexSchema,
  documentPath,
  indexDocuments,
  parseDocumentPath,
  validateCanvasIndex,
} from "./canvas/kit-index.mjs";
