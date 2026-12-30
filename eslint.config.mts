import obsidianmd from "eslint-plugin-obsidianmd";
import globals from "globals";
import { defineConfig, globalIgnores } from "eslint/config";

export default defineConfig(
  globalIgnores([
    "node_modules",
    "dist",
    "tests",
    "work",
    "esbuild.config.mjs",
    "version-bump.mjs",
    "versions.json",
    "package.json",
    "package-lock.json",
    "tsconfig.json"
  ]),
  {
    languageOptions: {
      globals: {
        ...globals.browser
      },
      parserOptions: {
        projectService: {
          allowDefaultProject: ["eslint.config.mts", "manifest.json"]
        },
        tsconfigRootDir: import.meta.dirname,
        extraFileExtensions: [".json"]
      }
    }
  },
  ...obsidianmd.configs.recommended,
  {
    // Automatic cleanup intentionally uses local .trash instead of the user's
    // deletion preference so the original remains recoverable.
    rules: {
      "obsidianmd/prefer-file-manager-trash-file": "off"
    }
  }
);
