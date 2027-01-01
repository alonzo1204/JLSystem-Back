// Motos que los clientes piden publicar (PostgreSQL real)
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
// Aprobar puede agregar una marca: nunca sobre data/brands.json
process.env.BRANDS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "jl-brands-"));
fs.writeFileSync(
  path.join(process.env.BRANDS_DATA_DIR, "brands.json"),
  JSON.stringify({ brands: ["Yamaha", "Honda"] })
);
process.env.FIREBASE_PROJECT_ID = "jl-test";

const h = require("./helpers/pg");
const { test, describe, before, after, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

const { Client, Vehicle, VehicleSubmission, VehicleSellerDeclaration } = h.models;
const { SELLER_DECLARATION } = h.load("utils/sellerDeclaration");
const migration = h.load("migrations/20261231030000-create-vehicle-submissions.js");
const declarationMigration = h.load("migrations/20261231040000-create-vehicle-seller-declarations.js");
const URL = "/api/vehicle-submissions";
const photo = (n) =>
  `https://firebasestorage.googleapis.com/v0/b/jl-test.firebasestorage.app/o/public%2Fused-vehicles%2Fm${n}.webp?alt=media&token=ab-${n}`;
const valid = {
  declarationVersion: SELLER_DECLARATION.version,
  name: "Ana Prueba Soto", phone: "987 654 321", brand: "YAMAHA", model: "MT-07", year: 2021,
  mileage: 12000, price: 28500.5, ownerCount: 1, district: "Lima - Lima - Comas",
  paymentMethod: "Transferencia", lastMaintenance: "2026-01-10", soat: true,
  technicalInspection: true, description: "Única dueña", imgUrls: [photo(1), photo(2)],
};

describe("motos de clientes", { skip: !h.enabled && "requiere TEST_PG_PORT" }, () => {
  let ana, luis, asAna, asLuis;
  before(() => h.start());
  after(() => h.stop());
  beforeEach(async () => {
    await h.reset();
    [ana, luis] = [await h.createClient(), await h.createClient()];
    const as = (client) => {
      const token = jwt.sign({ id: client.id, role: "client" }, process.env.JWT_SECRET);
      return (method, url = "", body) => h.call(method, URL + url, body, token);
    };
    [asAna, asLuis] = [as(ana), as(luis)];
  });

  const admin = (method, url, body) => h.call(method, URL + url, body);
  const publicList = async () =>
    (await h.call("GET", "/api/vehicles/used-public-vehicles", null, "")).body;
  const send = async (client = asAna, changes = {}) => {
    const res = await client("POST", "", { ...valid, ...changes });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.body;
  };

  test("no se publica hasta que el administrador la aprueba", async () => {
    const sent = await send(asAna, { status: "APPROVED", vehicleId: 9, clientId: luis.id, revision: 50 });
    assert.equal(sent.status, "PENDING");
    assert.equal(sent.revision, 1);
    assert.equal(sent.brand, "Yamaha");
    assert.equal(sent.phone, "987654321");
    assert.equal((await VehicleSubmission.findByPk(sent.id)).clientId, ana.id);
    assert.deepEqual(await publicList(), []);

    const queue = (await admin("GET", "?status=PENDING")).body;
    assert.equal(queue[0].client.email, ana.email);
    assert.equal(queue[0].client.password, undefined);

    const approved = await admin("POST", `/${sent.id}/approve`, { revision: 1 });
    assert.equal(approved.status, 200, JSON.stringify(approved.body));

    const [vehicle] = await publicList();
    assert.equal(vehicle.type, "used");
    assert.equal(vehicle.model, "MT-07");
    assert.equal(vehicle.price, "28500.50");
    assert.deepEqual(vehicle.imgUrls, valid.imgUrls);
    // El público no recibe el celular ni el nombre completo
    assert.equal(vehicle.name, "Ana");
    assert.ok(!JSON.stringify(vehicle).includes("987654321"));

    assert.deepEqual(h.vehicleEmails, [["APPROVED", {
      email: ana.email, firstName: "Ana", vehicle: "Yamaha MT-07 2021", reason: null,
    }]]);
    const [mine] = (await asAna("GET", "/mine")).body;
    assert.equal(mine.isPublished, true);
    assert.equal(mine.reviewedByAdminId, undefined);
  });

  test("sin el compromiso vigente no se recibe el anuncio", async () => {
    for (const declarationVersion of [undefined, null, true, "", "2020.01.01"]) {
      const res = await asAna("POST", "", { ...valid, declarationVersion });
      assert.equal(res.status, 400);
      assert.match(res.body.message, /compromiso/);
    }
    assert.equal(await VehicleSubmission.count(), 0);
    assert.equal(await VehicleSellerDeclaration.count(), 0);

    const { id } = await send();
    assert.equal((await asAna("PUT", `/${id}`, { ...valid, declarationVersion: undefined })).status, 400);
  });

  test("guarda como prueba cada compromiso y lo que se declaró", async () => {
    const { id } = await send();
    await asAna("PUT", `/${id}`, { ...valid, price: 20000 });
    const proofs = await VehicleSellerDeclaration.findAll({ order: [["revision", "ASC"]] });
    assert.deepEqual(proofs.map((p) => [p.revision, p.listing.price]), [[1, 28500.5], [2, 20000]]);
    assert.equal(proofs[0].clientDocument, ana.dni);
    assert.equal(proofs[0].listing.phone, "987654321");
    assert.ok(proofs[0].ip);
    for (const point of SELLER_DECLARATION.points) assert.ok(proofs[0].text.includes(point));

    const [row] = (await admin("GET", "?status=PENDING")).body;
    assert.equal(row.declaration.revision, 2);
    const [mine] = (await asAna("GET", "/mine")).body;
    assert.equal(mine.declaration, undefined);

    // La prueba sobrevive a la cuenta
    await Client.destroy({ where: { id: ana.id } });
    assert.equal(await VehicleSubmission.count(), 0);
    assert.equal(await VehicleSellerDeclaration.count(), 2);
  });

  test("dos aprobaciones a la vez publican una sola moto", async () => {
    const { id } = await send();
    const results = await Promise.all(
      [1, 2, 3].map(() => admin("POST", `/${id}/approve`, { revision: 1 }))
    );
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409]);
    assert.equal(await Vehicle.count(), 1);
    assert.equal(h.vehicleEmails.length, 1);
    assert.equal((await admin("POST", `/${id}/reject`, { revision: 1, reason: "Fotos borrosas" })).status, 409);
  });

  test("rechazar exige motivo, avisa y permite corregir y reenviar", async () => {
    const { id } = await send();
    for (const reason of [undefined, "", "  no ", "x".repeat(501), 5]) {
      assert.equal((await admin("POST", `/${id}/reject`, { revision: 1, reason })).status, 400);
    }
    assert.equal((await admin("POST", `/${id}/reject`, { revision: 1, reason: " Fotos borrosas " })).status, 200);
    assert.equal(h.vehicleEmails[0][0], "REJECTED");
    assert.equal(h.vehicleEmails[0][1].reason, "Fotos borrosas");
    assert.equal(await Vehicle.count(), 0);

    let [mine] = (await asAna("GET", "/mine")).body;
    assert.equal(mine.rejectionReason, "Fotos borrosas");
    assert.equal(mine.clientSeenAt, null);
    await asAna("POST", "/mine/seen");
    [mine] = (await asAna("GET", "/mine")).body;
    assert.ok(mine.clientSeenAt);

    const fixed = await asAna("PUT", `/${id}`, { ...valid, imgUrls: [photo(3)] });
    assert.equal(fixed.status, 200);
    assert.equal(fixed.body.status, "PENDING");
    assert.equal(fixed.body.rejectionReason, null);
    assert.deepEqual((await admin("GET", "/counts")).body, { pending: 1, approved: 0, rejected: 0 });
  });

  test("no se aprueba una versión que el administrador no vio", async () => {
    const { id } = await send();
    await asAna("PUT", `/${id}`, { ...valid, price: 1 });
    const stale = await admin("POST", `/${id}/approve`, { revision: 1 });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "STALE_REVISION");
    assert.equal(await Vehicle.count(), 0);
    assert.equal((await admin("POST", `/${id}/approve`, { revision: 2 })).status, 200);
    // Ya publicada, el vendedor no la cambia sin revisión
    assert.equal((await asAna("PUT", `/${id}`, valid)).status, 409);
  });

  test("cada cliente solo toca lo suyo y no entra al panel", async () => {
    const { id } = await send();
    assert.deepEqual((await asLuis("GET", "/mine")).body, []);
    assert.equal((await asLuis("PUT", `/${id}`, valid)).status, 404);
    assert.equal((await asLuis("POST", `/${id}/withdraw`)).status, 404);
    for (const [method, url] of [["GET", "?status=PENDING"], ["GET", "/counts"], ["POST", `/${id}/approve`], ["POST", `/${id}/reject`]]) {
      assert.equal((await asAna(method, url, method === "POST" ? { revision: 1, reason: "motivo" } : null)).status, 403);
      assert.equal((await h.call(method, URL + url, method === "POST" ? {} : null, "")).status, 401);
    }
    assert.equal((await h.call("POST", URL, valid, "")).status, 401);
    assert.equal((await h.call("POST", URL, valid)).status, 403);
    assert.equal((await asAna("PUT", "/abc", valid)).status, 400);
    assert.equal((await admin("GET", "?status=OTRO")).status, 400);
  });

  test("retirar la moto la quita de la web; borrarla en el panel también", async () => {
    const { id } = await send();
    await admin("POST", `/${id}/approve`, { revision: 1 });
    assert.equal((await asAna("POST", `/${id}/withdraw`)).body.status, "WITHDRAWN");
    assert.deepEqual(await publicList(), []);
    assert.equal((await asAna("POST", `/${id}/withdraw`)).status, 200);

    const other = await send();
    const { body } = await admin("POST", `/${other.id}/approve`, { revision: 1 });
    assert.equal((await h.call("DELETE", `/api/vehicles/${body.vehicleId}`)).status, 200);
    const mine = (await asAna("GET", "/mine")).body.find((s) => s.id === other.id);
    assert.equal(mine.isPublished, false);
    assert.equal(mine.vehicleId, null);
  });

  test("hasta tres en revisión, también con envíos simultáneos", async () => {
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => asAna("POST", "", valid)));
    assert.deepEqual(results.map((r) => r.status).sort(), [201, 201, 201, 409, 409]);
    await send(asLuis);
  });

  test("valida los datos y no acepta fotos ajenas", async () => {
    const bad = {
      name: " ", phone: "12345", brand: "", model: "", year: 1900, mileage: -1, price: 0,
      ownerCount: 0, district: "", paymentMethod: "Trueque", lastMaintenance: "2026-02-31",
      description: "x".repeat(2001),
    };
    for (const [field, value] of Object.entries(bad)) {
      const res = await asAna("POST", "", { ...valid, [field]: value });
      assert.equal(res.status, 400, field);
      assert.ok(res.body.message);
    }
    const foreign = [
      [], null, [1], [photo(1), photo(1)], [1, 2, 3, 4, 5].map(photo), ["javascript:alert(1)"],
      ["https://evil.test/a.webp"], [photo(1).replace("jl-test", "otro")],
      [photo(1).replace("used-vehicles", "users")], [`${photo(1)}"><script>`],
    ];
    for (const imgUrls of foreign) {
      assert.equal((await asAna("POST", "", { ...valid, imgUrls })).status, 400, JSON.stringify(imgUrls));
    }
    for (const price of ["5", NaN, 1e9]) {
      assert.equal((await asAna("POST", "", { ...valid, price })).status, 400);
    }
    assert.equal(await VehicleSubmission.count(), 0);
  });

  test("lo opcional puede faltar y una marca nueva queda disponible al aprobar", async () => {
    const { id } = await send(asAna, {
      brand: "royal enfield", ownerCount: null, paymentMethod: "", lastMaintenance: "", description: "",
    });
    await admin("POST", `/${id}/approve`, { revision: 1 });
    assert.equal((await publicList())[0].brand, "Royal Enfield");
    assert.deepEqual((await asAna("GET", "/brands")).body.brands, ["Honda", "Royal Enfield", "Yamaha"]);
  });

  test("la tabla de compromisos también coincide con su migración", async () => {
    const qi = h.sequelize.getQueryInterface();
    const synced = await qi.describeTable("VehicleSellerDeclarations");
    await qi.dropTable("VehicleSellerDeclarations");
    await declarationMigration.up(qi);
    await declarationMigration.up(qi);
    assert.deepEqual(await qi.describeTable("VehicleSellerDeclarations"), synced);
    await send();
  });

  test("la migración crea la misma tabla que el modelo y se puede repetir", async () => {
    const describeTable = () => h.sequelize.getQueryInterface().describeTable("VehicleSubmissions");
    const synced = await describeTable();
    await h.sequelize.getQueryInterface().dropTable("VehicleSubmissions");
    await migration.up(h.sequelize.getQueryInterface());
    await migration.up(h.sequelize.getQueryInterface());
    assert.deepEqual(await describeTable(), synced);
    await send();
    await Client.destroy({ where: { id: ana.id } });
    assert.equal(await VehicleSubmission.count(), 0);
  });
});
