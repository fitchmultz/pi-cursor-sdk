// Vendor env must initialize before the static @cursor/sdk import below so
// tree-sitter natives resolve when Pi lives outside this package's node_modules.
import "./cursor-sdk-vendor-env.js";
import * as CursorSdk from "@cursor/sdk";

export default CursorSdk;
