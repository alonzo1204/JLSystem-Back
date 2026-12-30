// A quién se le pueden enviar números de sorteo.
//
// La ruta de compra es pública: cualquiera puede registrar una compra con el
// DNI de otra persona y su propio correo. Por eso:
//   - el correo verificado del titular recibe todos los números de su DNI;
//   - el correo escrito en una compra recibe solo los números de esa compra,
//     nunca los bonus ni los de otras.
//
// La única evidencia de verificación es Client.isVerified: lo activa el enlace
// enviado al correo o un administrador, y ninguna ruta cambia el correo.
const Client = require("../models/client");

function normalizeEmail(email) {
  return String(email ?? "").trim().toLowerCase() || null;
}

const sameDni = (a, b) => String(a ?? "").trim() === String(b ?? "").trim();

/** Correo verificado del titular del DNI, o null. */
function verifiedEmailOf(client, dni) {
  return client?.isVerified === true && sameDni(client.dni, dni)
    ? normalizeEmail(client.email)
    : null;
}

async function findVerifiedEmail(dni) {
  const client = await Client.findOne({
    where: { dni: String(dni ?? "").trim() },
    attributes: ["dni", "email", "isVerified"],
  });
  return verifiedEmailOf(client, dni);
}

/**
 * Reparte los números de un DNI: un envío por dirección.
 *
 * @param rows [{ number, email, isBonus }] con el correo de cada compra
 * @returns {{ deliveries: [{ email, tickets }], withheld: string[] }}
 * withheld: números que ninguna dirección autorizada puede recibir
 */
function planDeliveries(rows, verifiedEmail) {
  const byEmail = new Map();
  const withheld = [];

  if (verifiedEmail) {
    byEmail.set(verifiedEmail, rows.map((row) => row.number));
  }

  for (const row of rows) {
    const email = normalizeEmail(row.email);
    if (email && email === verifiedEmail) continue;

    if (row.isBonus || !email) {
      if (!verifiedEmail) withheld.push(row.number);
      continue;
    }
    if (!byEmail.has(email)) byEmail.set(email, []);
    byEmail.get(email).push(row.number);
  }

  return {
    deliveries: [...byEmail].map(([email, tickets]) => ({ email, tickets })),
    withheld,
  };
}

module.exports = {
  normalizeEmail,
  verifiedEmailOf,
  findVerifiedEmail,
  planDeliveries,
};
