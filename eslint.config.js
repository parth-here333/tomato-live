export default [
  { ignores: ["frontend/**"] },
  {
    files: ["**/*.js"],
    languageOptions: {
      globals: { console: "readonly", process: "readonly" },
    },
    rules: {
      "no-undef": "error",
      "no-unused-vars": "error",
      "no-unreachable": "error",
      "no-const-assign": "error",
      eqeqeq: "error",
    },
  },
];
