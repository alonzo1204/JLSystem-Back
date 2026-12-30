const h = require("./helpers/app");
const { test, before, after, beforeEach, afterEach, mock } = require("node:test");
const assert = require("node:assert/strict");

const { Event, HomeContent } = h.models;
const URL = "/api/home-content";
const valid = {
  bannerDesktopUrl: "https://firebasestorage.googleapis.com/a.png",
  bannerMobileUrl: "assets/img-webp/b.png",
  galleryImages: ["assets/img-webp/1.webp"],
  eventIds: [45, 46],
};

let api;
let saved;

before(async () => {
  api = await h.start();
});
after(() => api.close());

beforeEach(() => {
  saved = null;
  mock.method(HomeContent, "findByPk", async () => saved);
  mock.method(HomeContent, "upsert", async (values) => {
    saved = values;
  });
  mock.method(Event, "count", async () => 2);
});
afterEach(() => mock.restoreAll());

test("sin configurar, la ruta pública devuelve null", async () => {
  const res = await api.call("GET", URL);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { content: null });
});

test("el administrador guarda y el público lo lee sin datos internos", async () => {
  assert.equal((await api.call("PUT", URL, "admin", valid)).status, 200);
  assert.equal(saved.id, 1);
  assert.equal(saved.updatedByAdminId, 1);
  assert.deepEqual((await api.call("GET", URL)).body, { content: valid });
});

test("solo el administrador puede guardar", async () => {
  assert.equal((await api.call("PUT", URL, null, valid)).status, 401);
  assert.equal((await api.call("PUT", URL, "owner", valid)).status, 403);
  assert.equal(saved, null);
});

test("rechaza contenido no válido", async () => {
  const cases = [
    { bannerDesktopUrl: "" },
    { bannerMobileUrl: "javascript:alert(1)" },
    { bannerMobileUrl: "http://example.com/a.png" },
    { galleryImages: "x" },
    { galleryImages: ["assets/../x"] },
    { galleryImages: Array(21).fill("assets/a.png") },
    { eventIds: [1, 1] },
    { eventIds: ["45"] },
  ];
  for (const change of cases) {
    const res = await api.call("PUT", URL, "admin", { ...valid, ...change });
    assert.equal(res.status, 400, JSON.stringify(change));
  }
  assert.equal(saved, null);
});

test("rechaza eventos inexistentes", async () => {
  mock.method(Event, "count", async () => 1);
  assert.equal((await api.call("PUT", URL, "admin", valid)).status, 400);
  assert.equal(saved, null);
});

test("cambiar el flyer solo toca la imagen y exige administrador", async () => {
  const calls = [];
  mock.method(Event, "update", async (values, options) => {
    calls.push([values, options.where]);
    return [options.where.id === 45 ? 1 : 0];
  });
  const imageUrl = "https://firebasestorage.googleapis.com/f.png";
  const patch = (id, who, body) =>
    api.call("PATCH", `/api/events/${id}/image`, who, body);

  assert.equal((await patch(45, null, { imageUrl })).status, 401);
  assert.equal((await patch(45, "owner", { imageUrl })).status, 403);
  assert.equal((await patch(45, "admin", { imageUrl: "x" })).status, 400);
  assert.equal(
    (await patch(45, "admin", { imageUrl: imageUrl + "a".repeat(255) })).status,
    400
  );
  assert.equal(calls.length, 0);

  assert.equal((await patch(45, "admin", { imageUrl, price: 0 })).status, 200);
  assert.deepEqual(calls, [[{ imageUrl }, { id: 45 }]]);
  assert.equal((await patch(99, "admin", { imageUrl })).status, 404);
});
