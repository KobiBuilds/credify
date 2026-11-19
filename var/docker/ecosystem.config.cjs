module.exports = {
  apps: [
    {
      name: "credify-backend",
      cwd: "/app/apps/backend",
      script: "dist/main.js",
      instances: 1,
      exec_mode: "fork",
      env: { NODE_ENV: "production", PORT: "4000" },
    },
    {
      name: "credify-orchestrator",
      cwd: "/app/apps/orchestrator",
      script: "dist/main.js",
      instances: 1,
      exec_mode: "fork",
      env: { NODE_ENV: "production", PORT: "4100" },
    },
    {
      name: "credify-frontend",
      cwd: "/app/apps/frontend",
      script: "node_modules/next/dist/bin/next",
      args: "start -p 3000",
      instances: 1,
      exec_mode: "fork",
      env: { NODE_ENV: "production", PORT: "3000" },
    },
  ],
};
