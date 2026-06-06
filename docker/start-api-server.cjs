const { createApiApp } = require("../build/api.cjs");

const PORT = Number(process.env["PORT"] ?? 3001);

createApiApp().listen(PORT, () => {
  console.log(`[api-server] listening on ${PORT}`);
});
