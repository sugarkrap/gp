import { createApiApp } from "./app.js";

const PORT = Number(process.env["PORT"] ?? 3001);

createApiApp().listen(PORT, () => {
  console.log(`[map-server] http://localhost:${PORT}`);
  console.log(`[map-server] API: /api/maps  (list · get · save)`);
  console.log(`[map-server] API: /api/objects  (list · get · save)`);
  console.log(`[map-server] API: /api/textures  (list · get · save)`);
  console.log(
    `[map-server] API: /api/tools  (generate-collision · import-model · sync-textures)`,
  );
  console.log(`[map-server] API: /api/animations  (list)`);
});
