// Vendor env must initialize before the static @cursor/sdk import below so
// tree-sitter natives resolve when Pi lives outside this package's node_modules.
// Importing this binding triggers cursor-sdk-vendor-env's top-level setup before @cursor/sdk evaluates.
import { ensureCursorTreeSitterVendorDir } from "./cursor-sdk-vendor-env.js";
import * as CursorSdk from "@cursor/sdk";

ensureCursorTreeSitterVendorDir();

export default CursorSdk;
