import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

const ZERO_CHROMIUM_IMPORT_PATTERNS = [
  {
    group: ["@playwright/*", "playwright", "playwright-core", "puppeteer", "puppeteer-core"],
    message:
      "Zero-Chromium runtime policy violation (CONSTITUTION.md Law #6): browser automation libraries cannot be imported in runtime src/** code.",
  },
];

const FRONTEND_ISOLATION_IMPORT_PATTERNS = [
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
];

const MIT_BOUNDARY_IMPORT_PATTERNS = [
  {
    group: [
      "@credify/*",
      "@credify/*/*",
      "!@credify/sdk",
      "!@credify/cli",
      "!@credify/react-verify",
      "!@credify/react-certificate",
      "**/libraries/**",
      "**/apps/**",
    ],
    message:
      "MIT license boundary violation (CONSTITUTION.md Law #2): packages under sdks/* cannot import AGPL-3.0 modules from apps/* or libraries/*.",
  },
];

const RAW_SQL_SYNTAX_RULES = [
  {
    selector: "MemberExpression[property.name=/^\\$(?:query|execute)Raw(?:Unsafe)?$/]",
    message:
      "Raw SQL policy violation (CONSTITUTION.md Law #4): never execute $queryRaw/$executeRaw in runtime domain code; use typed Prisma 7 queries.",
  },
];

const DOMAIN_PROVIDER_ENV_SYNTAX_RULES = [
  {
    selector:
      "MemberExpression[object.object.name='process'][object.property.name='env'][property.name=/_PROVIDER$/]",
    message:
      "Interface-first provider violation (CONSTITUTION.md Law #9): domain services must not read process.env.*_PROVIDER directly; delegate to the provider manager.",
  },
  {
    selector:
      "MemberExpression[object.object.name='process'][object.property.name='env'][property.value=/_PROVIDER$/]",
    message:
      "Interface-first provider violation (CONSTITUTION.md Law #9): domain services must not read process.env['*_PROVIDER'] directly; delegate to the provider manager.",
  },
];

const TEMPORAL_SANDBOX_SYNTAX_RULES = [
  {
    selector: "MemberExpression[object.name='process'][property.name='env']",
    message:
      "Temporal workflow determinism violation (CONSTITUTION.md Law #7): workflows must not read process.env directly.",
  },
  {
    selector: "CallExpression[callee.object.name='Math'][callee.property.name='random']",
    message:
      "Temporal workflow determinism violation (CONSTITUTION.md Law #7): use @temporalio/workflow utilities instead of Math.random().",
  },
  {
    selector: "CallExpression[callee.name='fetch']",
    message:
      "Temporal workflow determinism violation (CONSTITUTION.md Law #7): perform network I/O inside DI activities, never inside workflow files.",
  },
];

const NO_PROCESS_ENV_SYNTAX_RULES = [
  {
    selector: "MemberExpression[object.name='process'][property.name='env']",
    message:
      "Runtime config policy violation (ADR-006): read runtime configuration via useVariables()/loadVars(), never process.env inside @credify/react-shared.",
  },
];

const NO_NEXT_PUBLIC_SYNTAX_RULES = [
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
];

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
        fetch: "readonly",
        AbortSignal: "readonly",
      },
    },
  },
  {
    files: ["tests/load/**/*.k6.js"],
    languageOptions: {
      globals: {
        __ENV: "readonly",
        __VU: "readonly",
        __ITER: "readonly",
        console: "readonly",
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
    // Global runtime src/** guardrails (Laws #4, #6 & strict typing)
    files: [
      "apps/*/src/**/*.{ts,tsx}",
      "libraries/*/src/**/*.{ts,tsx}",
      "sdks/*/src/**/*.{ts,tsx}",
    ],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "no-restricted-imports": [
        "error",
        {
          patterns: ZERO_CHROMIUM_IMPORT_PATTERNS,
        },
      ],
      "no-restricted-syntax": ["error", ...RAW_SQL_SYNTAX_RULES],
    },
  },
  {
    // Strict MIT License Boundary: sdks/* (MIT) must NEVER import AGPL-3.0 code from apps/* or libraries/*
    files: ["sdks/**/*.{ts,tsx,js,mjs,cjs}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [...MIT_BOUNDARY_IMPORT_PATTERNS, ...ZERO_CHROMIUM_IMPORT_PATTERNS],
        },
      ],
    },
  },
  {
    // Thin HTTP Controller Layering (CONSTITUTION.md Law #4 & apps/backend/AGENTS.md Rule #1)
    files: ["apps/backend/src/**/*.controller.ts"],
    rules: {
      "no-restricted-imports": "off",
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          patterns: [
            ...ZERO_CHROMIUM_IMPORT_PATTERNS,
            {
              group: ["@credify/server", "@credify/server/*"],
              importNamePattern: "^(PrismaService|.*Repository)$",
              message:
                "Three-layer backend violation (CONSTITUTION.md Law #4): controllers must delegate to domain services, never inject PrismaService or repositories directly.",
            },
            {
              group: ["**/repositories/**", "**/prisma.service*"],
              message:
                "Three-layer backend violation (CONSTITUTION.md Law #4): controllers must not import PrismaService or repositories directly.",
            },
          ],
        },
      ],
    },
  },
  {
    // Interface-First Domain Services (CONSTITUTION.md Law #9)
    files: ["libraries/server/src/domains/**/*.ts"],
    ignores: ["**/*.spec.ts", "**/*.test.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...RAW_SQL_SYNTAX_RULES,
        ...DOMAIN_PROVIDER_ENV_SYNTAX_RULES,
      ],
    },
  },
  {
    // Temporal Workflow Sandbox Determinism (CONSTITUTION.md Law #7)
    files: ["apps/orchestrator/src/workflows/**/*.ts"],
    rules: {
      "no-restricted-imports": "off",
      "@typescript-eslint/no-restricted-imports": [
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
            {
              name: "@credify/helpers",
              allowTypeImports: true,
              message:
                "Temporal workflow determinism violation: only `import type` is allowed from @credify/helpers inside workflows.",
            },
          ],
          patterns: [
            ...ZERO_CHROMIUM_IMPORT_PATTERNS,
            {
              group: ["node:*", "@credify/server/*"],
              message:
                "Temporal workflow determinism violation: workflows must not import Node built-ins, Prisma, or @credify/server.",
            },
            {
              group: ["@credify/helpers/*"],
              allowTypeImports: true,
              message:
                "Temporal workflow determinism violation: only `import type` is allowed from @credify/helpers/* inside workflows.",
            },
            {
              group: ["**/activities", "**/activities/**"],
              allowTypeImports: true,
              message:
                "Temporal workflow determinism violation: use `import type` for activity interfaces inside workflows.",
            },
          ],
        },
      ],
      "no-restricted-syntax": ["error", ...RAW_SQL_SYNTAX_RULES, ...TEMPORAL_SANDBOX_SYNTAX_RULES],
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
          patterns: FRONTEND_ISOLATION_IMPORT_PATTERNS,
        },
      ],
    },
  },
  {
    // Frontend & Shared UI Runtime src/** also enforces Zero-Chromium (CONSTITUTION.md Law #6)
    files: ["apps/frontend/src/**/*.{ts,tsx}", "libraries/react-shared/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [...FRONTEND_ISOLATION_IMPORT_PATTERNS, ...ZERO_CHROMIUM_IMPORT_PATTERNS],
        },
      ],
    },
  },
  {
    // Runtime VariableContext Enforcement — libraries/react-shared must never read process.env
    files: ["libraries/react-shared/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-syntax": ["error", ...RAW_SQL_SYNTAX_RULES, ...NO_PROCESS_ENV_SYNTAX_RULES],
    },
  },
  {
    // Runtime VariableContext Enforcement — apps/frontend client/components must never read process.env.NEXT_PUBLIC_*
    files: ["apps/frontend/src/**/*.{ts,tsx}"],
    ignores: ["apps/frontend/src/app/layout.tsx"],
    rules: {
      "no-restricted-syntax": ["error", ...RAW_SQL_SYNTAX_RULES, ...NO_NEXT_PUBLIC_SYNTAX_RULES],
    },
  },
);
