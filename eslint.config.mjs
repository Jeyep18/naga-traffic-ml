import js from "@eslint/js";
import globals from "globals";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/.cache/**",
      "**/.wrangler/**",
      "**/.venv/**",
      "data/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  {
    languageOptions: {
      ecmaVersion: 2022,
      globals: {
        ...globals.browser,
        ...globals.node,
      },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/restrict-template-expressions": [
        "error",
        { allowNumber: true, allowBoolean: true },
      ],
      "@typescript-eslint/no-confusing-void-expression": ["error", { ignoreArrowShorthand: true }],
    },
  },
  {
    files: ["packages/sim-core/src/**/*.ts"],
    ignores: ["**/*.test.ts"],
    rules: {
      "no-restricted-properties": [
        "error",
        {
          object: "Math",
          property: "random",
          message: "Use SeededRng inside sim-core for cross-browser determinism.",
        },
        {
          object: "Math",
          property: "pow",
          message: "Transcendental Math.pow differs across JS engines; use basic multiplication.",
        },
        {
          object: "Math",
          property: "sin",
          message:
            "Transcendental Math.sin is forbidden in sim-core; use precomputed unit vectors.",
        },
        {
          object: "Math",
          property: "cos",
          message:
            "Transcendental Math.cos is forbidden in sim-core; use precomputed unit vectors.",
        },
        {
          object: "Math",
          property: "tan",
          message: "Transcendental Math.tan is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "atan2",
          message: "Transcendental Math.atan2 is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "atan",
          message: "Transcendental Math.atan is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "asin",
          message: "Transcendental Math.asin is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "acos",
          message: "Transcendental Math.acos is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "exp",
          message: "Transcendental Math.exp is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "expm1",
          message: "Transcendental Math.expm1 is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "log",
          message: "Transcendental Math.log is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "log1p",
          message: "Transcendental Math.log1p is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "log2",
          message: "Transcendental Math.log2 is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "log10",
          message: "Transcendental Math.log10 is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "sinh",
          message: "Transcendental Math.sinh is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "cosh",
          message: "Transcendental Math.cosh is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "tanh",
          message: "Transcendental Math.tanh is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "asinh",
          message: "Transcendental Math.asinh is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "acosh",
          message: "Transcendental Math.acosh is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "atanh",
          message: "Transcendental Math.atanh is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "cbrt",
          message: "Transcendental Math.cbrt is forbidden in sim-core.",
        },
        {
          object: "Math",
          property: "hypot",
          message: "Use Math.sqrt(dx * dx + dy * dy) inside sim-core for strict IEEE-754 rounding.",
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "BinaryExpression[operator='**']",
          message: "Exponentiation '**' uses Math.pow semantics and is forbidden in sim-core.",
        },
        {
          selector: "AssignmentExpression[operator='**=']",
          message: "Exponentiation '**=' uses Math.pow semantics and is forbidden in sim-core.",
        },
      ],
      "no-restricted-globals": [
        "error",
        { name: "window", message: "sim-core must have no DOM globals." },
        { name: "document", message: "sim-core must have no DOM globals." },
        { name: "performance", message: "sim-core must not depend on wall-clock timers." },
      ],
    },
  },
  {
    files: ["**/*.mjs", "**/*.cjs", "**/*.js"],
    ...tseslint.configs.disableTypeChecked,
  },
);
