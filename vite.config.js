export default {
  root: "client",
  build: { outDir: "../dist", emptyOutDir: true },
  server: {
    fs: {
      deny: [
        ".env",
        ".env.*",
        "*.{crt,pem}",
        "**/.git/**",
        "**/private/**",
        "**/.venv/**",
      ],
    },
  },
};
