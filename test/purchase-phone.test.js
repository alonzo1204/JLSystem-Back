const { test } = require("node:test");
const assert = require("node:assert/strict");
const { validatePurchase } = require("../validators/identity.validator");

const purchase = (phone) => validatePurchase({ eventId: 1, dni: "12345678", phone });

test("el teléfono con prefijo y espacios cabe en la columna", () => {
  assert.equal(purchase("+51 999 999 999").value.phone, "+51999999999");
  assert.equal(purchase(" 999-999-999 ").value.phone, "999999999");
});

test("un teléfono demasiado largo se rechaza con un mensaje claro", () => {
  assert.equal(purchase("+51 999 999 999 999").error, "Teléfono inválido.");
});
