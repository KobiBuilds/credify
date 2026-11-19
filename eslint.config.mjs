import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/.next/**",
      "**/.turbo/**",
      "**/coverage/**",
      "**/generated/**",
      "**/*.d.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.cjs"],
    languageOptions: {
      sourceType: "commonjs",
      globals: {
        module: "readonly",
        exports: "readonly",
        require: "readonly",
        process: "readonly",
        __dirname: "readonly",
        __filename: "readonly",
      },
    },
  },
  {
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-explicit-any": "warn",
    },
  },
  {
    // Strict MIT License Boundary: sdks/* (MIT) must NEVER import AGPL-3.0 code from apps/* or libraries/server/*
    files: ["sdks/**/*.{ts,tsx,js,mjs,cjs}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: [
                "@credify/server",
                "@credify/server/*",
                "@credify/backend",
                "@credify/backend/*",
                "@credify/orchestrator",
                "@credify/orchestrator/*",
                "@credify/commands",
                "@credify/commands/*",
                "@credify/frontend",
                "@credify/frontend/*",
                "**/libraries/server/**",
                "**/apps/**",
              ],
              message:
                "MIT license boundary violation: packages under sdks/* cannot import AGPL-3.0 modules from apps/* or libraries/server/*.",
            },
          ],
        },
      ],
    },
  },
);
