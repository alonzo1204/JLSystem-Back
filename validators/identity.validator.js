const { isImageUrl } = require("./homeContent.validator");

const isDocument = (value) =>
  typeof value === "string" && /^[A-Za-z0-9-]{6,15}$/.test(value);

const isEmail = (value) =>
  typeof value === "string" &&
  value.length <= 254 &&
  /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(value);

// Fecha real en formato AAAA-MM-DD
const isDate = (value) => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
};

const text = (value) => (typeof value === "string" ? value.trim() : "");

/**
 * Datos que el comprador puede enviar al registrar una compra. Todo lo demás
 * (validación, OCR, QR, bonus) lo decide el backend.
 * Devuelve { value } o { error }.
 */
function validatePurchase(body) {
  const eventId = Number(body?.eventId);
  const dni = String(body?.dni ?? "").trim();
  const email = text(body?.email);
  const paymentImage = text(body?.paymentImage);
  // "+51 999 999 999" se guarda sin separadores: la columna admite 13 caracteres
  const phone = String(body?.phone ?? "").replace(/[\s().-]/g, "");

  if (!Number.isInteger(eventId) || eventId <= 0) {
    return { error: "Evento inválido." };
  }
  if (!/^[A-Za-z0-9-]{4,20}$/.test(dni)) {
    return { error: "Documento inválido." };
  }
  if (email && !isEmail(email)) {
    return { error: "Correo inválido." };
  }
  if (phone.length > 13) {
    return { error: "Teléfono inválido." };
  }
  if (paymentImage && !isImageUrl(paymentImage)) {
    return { error: "El comprobante no es una imagen válida." };
  }

  return {
    value: {
      eventId,
      dni,
      email: email || null,
      firstName: text(body.firstName),
      lastName: text(body.lastName),
      phone,
      location: text(body.location),
      paymentImage: paymentImage || null,
    },
  };
}

/* Comprobantes de suscripción: solo enlaces https */
const RECEIPT_FIELDS = ["receiptImageUrl", "paymentImageUrl", "imgUrl"];
const validateReceipt = (req, res, next) => {
  const invalid = RECEIPT_FIELDS.some(
    (field) => req.body?.[field] && !isImageUrl(req.body[field])
  );
  if (invalid) return res.status(400).json({ message: "Comprobante inválido" });
  return next();
};

module.exports = { isDate, isDocument, isEmail, validatePurchase, validateReceipt };
