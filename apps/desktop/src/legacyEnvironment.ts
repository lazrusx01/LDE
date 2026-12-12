import { adoptLegacyEnvironment } from "@lde/shared/legacyEnvironment";

// Imported first so every module sees the LDE_ names even when the launcher still exports T3CODE_.
adoptLegacyEnvironment(process.env);
