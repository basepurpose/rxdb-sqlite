/** @type {import('eslint').Linter.Config} */
module.exports = {
  root: true,
  parser: "@typescript-eslint/parser",
  parserOptions: {
    ecmaVersion: 2022,
    sourceType: "module",
  },
  plugins: ["@typescript-eslint"],
  extends: [
    "eslint:recommended",
    "plugin:@typescript-eslint/recommended",
    "prettier",
  ],
  env: {
    node: true,
    browser: true,
    es2022: true,
  },
  rules: {
    // Leading underscore marks an intentionally unused binding (interface-mandated params).
    "@typescript-eslint/no-unused-vars": [
      "error",
      {
        argsIgnorePattern: "^_",
        varsIgnorePattern: "^_",
        destructuredArrayIgnorePattern: "^_",
      },
    ],
    // `while (true)` with an explicit break is how the checkpoint-pagination loops are written.
    "no-constant-condition": ["error", { checkLoops: false }],
    // src uses `any` at RxDB/driver interop boundaries; tracked as a warning until those are typed.
    "@typescript-eslint/no-explicit-any": "warn",
  },
  overrides: [
    {
      // Tests reach into storage internals and build malformed inputs on purpose.
      files: ["tests/**/*.ts"],
      rules: { "@typescript-eslint/no-explicit-any": "off" },
    },
  ],
  ignorePatterns: ["dist/", "node_modules/", "coverage/"],
};
