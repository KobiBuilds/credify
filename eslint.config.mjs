import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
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
      "**/playwright-report/**",
      "**/test-results/**",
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
    files: ["**/*.mjs"],
    languageOptions: {
      globals: {
        process: "readonly",
        console: "readonly",
        URL: "readonly",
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
  {
    // Temporal Workflow Sandbox Determinism (CONSTITUTION.md Law #7)
    files: ["apps/orchestrator/src/workflows/**/*.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            "fs",
            "path",
            "crypto",
            "http",
            "https",
            "net",
            "tls",
            "child_process",
            "os",
            "stream",
            "zlib",
            "@prisma/client",
            "@credify/server",
          ],
          patterns: [
            {
              group: ["node:*", "@credify/server/*"],
              message:
                "Temporal workflow determinism violation: workflows must not import Node built-ins, Prisma, or @credify/server.",
            },
          ],
        },
      ],
    },
  },
  {
    // React Hooks discipline (excluding Playwright test/e2e fixtures)
    files: ["apps/frontend/src/**/*.{ts,tsx}", "libraries/react-shared/src/**/*.{ts,tsx}"],
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
    },
  },
  {
    // Frontend & Shared UI Isolation + Zero Third-Party UI Widget Kits (ADR-006, CONSTITUTION.md Law #10)
    files: ["apps/frontend/**/*.{ts,tsx}", "libraries/react-shared/**/*.{ts,tsx}"],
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
              ],
              message:
                "Frontend isolation violation: client UI packages must not import backend/server/orchestrator modules.",
            },
            {
              group: [
                "@mui/*",
                "@mantine/*",
                "@chakra-ui/*",
                "@radix-ui/*",
                "@headlessui/*",
                "antd",
                "antd/*",
                "primereact",
                "primereact/*",
              ],
              message:
                "Owned UI policy violation (ADR-006): use owned native primitives in @credify/react-shared instead of third-party UI kits.",
            },
          ],
        },
      ],
    },
  },
  {
    // Zero-Chromium Runtime Guardrail (CONSTITUTION.md Law #6)
    files: ["apps/*/src/**/*.{ts,tsx}", "libraries/*/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@playwright/*", "playwright", "playwright-core", "puppeteer", "puppeteer-core"],
              message:
                "Zero-Chromium runtime policy violation (CONSTITUTION.md Law #6): browser automation libraries cannot be imported in runtime src/** code.",
            },
          ],
        },
      ],
    },
  },
  {
    // Runtime VariableContext Enforcement — libraries/react-shared must never read process.env
    files: ["libraries/react-shared/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "MemberExpression[object.name='process'][property.name='env']",
          message:
            "Runtime config policy violation (ADR-006): read runtime configuration via useVariables()/loadVars(), never process.env inside @credify/react-shared.",
        },
      ],
    },
  },
  {
    // Runtime VariableContext Enforcement — apps/frontend client/components must never read process.env.NEXT_PUBLIC_*
    files: ["apps/frontend/src/**/*.{ts,tsx}"],
    ignores: ["apps/frontend/src/app/layout.tsx"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector:
            "MemberExpression[object.object.name='process'][object.property.name='env'][property.name=/^NEXT_PUBLIC_/]",
          message:
            "Runtime config policy violation (ADR-006): read runtime configuration via useVariables(), never process.env.NEXT_PUBLIC_*.",
        },
        {
          selector:
            "MemberExpression[object.object.name='process'][object.property.name='env'][property.value=/^NEXT_PUBLIC_/]",
          message:
            "Runtime config policy violation (ADR-006): read runtime configuration via useVariables(), never process.env['NEXT_PUBLIC_*'].",
        },
      ],
    },
  },
);
