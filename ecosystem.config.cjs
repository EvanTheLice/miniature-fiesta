module.exports = {
  apps: [
    {
      name: "essentialws",
      script: "bun",
      args: "run src/index.ts",
      interpreter: "none",
      env: {
        NODE_ENV: "production",
      },
    },
  ],
};
