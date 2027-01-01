const { titleCase } = require("../utils/string");

const MAX_IMAGES = 4;
const MAX_PRICE = 1_000_000;
const PAYMENT_METHODS = ["Efectivo", "Transferencia", "Financiamiento"];

const text = (value) =>
  typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
const isBlank = (value) => value === undefined || value === null || value === "";
const isIntBetween = (value, min, max) =>
  Number.isInteger(value) && value >= min && value <= max;

// Solo fotos subidas a la carpeta de motos de nuestro Firebase: una dirección
// ajena podría cambiar de contenido después de aprobada
function isOwnPhoto(value) {
  const bucket = `${process.env.FIREBASE_PROJECT_ID || "jlvozpasala2025"}.firebasestorage.app`;
  const prefix = `https://firebasestorage.googleapis.com/v0/b/${bucket}/o/public%2Fused-vehicles%2F`;
  return (
    typeof value === "string" &&
    value.length <= 1024 &&
    value.startsWith(prefix) &&
    /^[\w.-]+\?alt=media(&token=[\w-]+)?$/.test(value.slice(prefix.length))
  );
}

function isPastDate(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return (
    !Number.isNaN(date.getTime()) &&
    date.toISOString().slice(0, 10) === value &&
    date.getUTCFullYear() >= 1950 &&
    date.getTime() <= Date.now()
  );
}

/** Devuelve { value } solo con los campos que el cliente puede enviar, o { error }. */
function validateSubmission(body, knownBrands = []) {
  const data = body || {};
  const fail = (error) => ({ error });

  const name = text(data.name);
  const phone = String(data.phone ?? "").replace(/[\s-]/g, "").replace(/^\+?51(?=9\d{8}$)/, "");
  const brand = text(data.brand);
  const model = text(data.model);
  const district = text(data.district);
  const description = typeof data.description === "string" ? data.description.trim() : "";

  if (name.length < 2 || name.length > 120) return fail("Ingresa el nombre del propietario.");
  if (!/^9\d{8}$/.test(phone)) return fail("Ingresa un celular de 9 dígitos que empiece en 9.");
  if (!brand || brand.length > 60) return fail("Elige la marca de la moto.");
  if (!model || model.length > 80) return fail("Ingresa el modelo de la moto.");
  if (!isIntBetween(data.year, 1950, new Date().getFullYear() + 1)) return fail("El año no es válido.");
  if (!isIntBetween(data.mileage, 0, 2_000_000)) return fail("El kilometraje no es válido.");
  if (typeof data.price !== "number" || !(data.price >= 1 && data.price <= MAX_PRICE)) {
    return fail("El precio no es válido.");
  }
  if (!district || district.length > 160) return fail("Elige dónde está la moto.");
  if (!isBlank(data.ownerCount) && !isIntBetween(data.ownerCount, 1, 50)) {
    return fail("El número de propietarios no es válido.");
  }
  if (!isBlank(data.paymentMethod) && !PAYMENT_METHODS.includes(data.paymentMethod)) {
    return fail("El método de pago no es válido.");
  }
  if (!isBlank(data.lastMaintenance) && !isPastDate(data.lastMaintenance)) {
    return fail("La fecha del último mantenimiento no es válida.");
  }
  if (description.length > 2000) return fail("La descripción admite hasta 2000 caracteres.");

  const imgUrls = data.imgUrls;
  if (!Array.isArray(imgUrls) || !imgUrls.length) return fail("Sube al menos una foto de la moto.");
  if (imgUrls.length > MAX_IMAGES) return fail(`Puedes subir hasta ${MAX_IMAGES} fotos.`);
  if (!imgUrls.every(isOwnPhoto) || new Set(imgUrls).size !== imgUrls.length) {
    return fail("Alguna foto no es válida. Vuelve a subirla.");
  }

  return {
    value: {
      name,
      phone,
      // La web filtra por marca: «YAMAHA» y «Yamaha» deben ser la misma
      brand:
        knownBrands.find((known) => known.toLowerCase() === brand.toLowerCase()) ||
        titleCase(brand),
      model,
      year: data.year,
      mileage: data.mileage,
      price: Math.round(data.price * 100) / 100,
      ownerCount: isBlank(data.ownerCount) ? null : data.ownerCount,
      district,
      paymentMethod: data.paymentMethod || null,
      lastMaintenance: data.lastMaintenance || null,
      soat: data.soat === true,
      technicalInspection: data.technicalInspection === true,
      description: description || null,
      imgUrls,
    },
  };
}

module.exports = { validateSubmission };
