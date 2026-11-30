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
      cwd: "/app/apps/frontend/.next/standalone/apps/frontend",
      script: "server.js",
      instances: 1,
      exec_mode: "fork",
      env: {
        NODE_ENV: "production",
        HOSTNAME: "0.0.0.0",
        PORT: "3000",
        INTERNAL_API_URL: process.env.INTERNAL_API_URL || "http://127.0.0.1:4000",
      },
    },
  ],
};
