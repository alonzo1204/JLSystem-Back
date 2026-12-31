// A quién se le pueden enviar números de sorteo.
//
// La ruta de compra es pública: cualquiera puede registrar una compra con el
// DNI de otra persona y su propio correo. Por eso:
//   - el correo verificado del titular recibe todos los números de su DNI, si
//     el DNI está aprobado; si no, solo sus compras y sus bonus;
//   - el correo escrito en una compra recibe solo los números de esa compra,
//     nunca los bonus ni los de otras.
//
// La única evidencia de verificación es Client.isVerified: lo activa el enlace
// enviado al correo o un administrador, y ninguna ruta cambia el correo.
const Client = require("../models/client");
const ClientDniVerification = require("../models/clientDniVerification");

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

/** Titular del DNI para planDeliveries: { email, ownsDni }. */
async function findTicketOwner(dni) {
  const client = await Client.findOne({
    where: { dni: String(dni ?? "").trim() },
    attributes: ["id", "dni", "email", "isVerified"],
  });
  const email = verifiedEmailOf(client, dni);
  const ownsDni =
    email !== null &&
    (await ClientDniVerification.count({
      where: { clientId: client.id, dni: client.dni },
    })) > 0;
  return { email, ownsDni };
}

/**
 * Reparte los números de un DNI: un envío por dirección.
 *
 * @param rows [{ number, email, isBonus }] con el correo de cada compra
 * @param owner { email, ownsDni } titular: correo verificado y DNI aprobado
 * @returns {{ deliveries: [{ email, tickets }], withheld: string[] }}
 * withheld: números que ninguna dirección autorizada puede recibir
 */
function planDeliveries(rows, { email: verifiedEmail, ownsDni }) {
  const byEmail = new Map();
  const withheld = [];

  // Los bonus son de la suscripción del titular
  const isOwn = (row) =>
    Boolean(verifiedEmail) &&
    (ownsDni || row.isBonus || normalizeEmail(row.email) === verifiedEmail);

  const own = rows.filter(isOwn);
  if (own.length) byEmail.set(verifiedEmail, own.map((row) => row.number));

  for (const row of rows) {
    const email = normalizeEmail(row.email);
    if (email && email === verifiedEmail) continue;

    if (row.isBonus || !email) {
      if (!isOwn(row)) withheld.push(row.number);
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
  findTicketOwner,
  planDeliveries,
};
