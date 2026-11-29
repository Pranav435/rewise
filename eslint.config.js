import js from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import jsxA11y from "eslint-plugin-jsx-a11y";

export default tseslint.config(
  { ignores: ["dist/**", ".wrangler/**", "node_modules/**", "coverage/**", "playwright-report/**", "test-results/**", "worker-configuration.d.ts", ".lighthouse/**", ".claude/**", "src/client/audio/piper/vendor/**"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["src/client/**/*.{ts,tsx}"],
    languageOptions: { globals: globals.browser },
    plugins: { "react-hooks": reactHooks },
    extends: [jsxA11y.flatConfigs.recommended],
    rules: { ...reactHooks.configs.recommended.rules },
  },
  {
    files: ["scripts/**", "evals/**", "e2e/**", "*.config.{ts,js}", "vitest.setup.ts"],
    languageOptions: { globals: globals.node },
  },
);
