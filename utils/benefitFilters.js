// Validación de parámetros de la administración de beneficios.
class BenefitAdminError extends Error {
  constructor(status, code, message, extra = {}) {
    super(message);
    Object.assign(this, { status, code, extra });
  }
}

const invalid = (field, expected) =>
  new BenefitAdminError(400, "INVALID_PARAMETER", `${field}: ${expected}`, {
    field,
  });

const MAX_ID = 2147483647; // INTEGER de PostgreSQL
const MAX_LIMIT = 100;
const MAX_OFFSET = 1000000;

const given = (value) => value !== undefined && value !== null && value !== "";

function toInteger(value, field, { min = 1, max = MAX_ID } = {}) {
  // Rechaza 1e3, 0x10, arreglos y objetos
  const number = /^\d{1,10}$/.test(String(value)) && !Array.isArray(value)
    ? Number(value)
    : NaN;
  if (!(number >= min && number <= max)) {
    throw invalid(field, `entero entre ${min} y ${max}`);
  }
  return number;
}

const parsers = {
  id: toInteger,

  dni(value, field) {
    const dni = typeof value === "string" ? value.trim() : "";
    if (!/^[A-Za-z0-9-]{4,20}$/.test(dni)) throw invalid(field, "no válido");
    return dni;
  },

  boolean(value, field) {
    if (value === "true" || value === true) return true;
    if (value === "false" || value === false) return false;
    throw invalid(field, "true o false");
  },

  // Motivos y acciones: códigos en mayúsculas
  code(value, field) {
    if (typeof value !== "string" || !/^[A-Z0-9_]{2,60}$/.test(value)) {
      throw invalid(field, "código no válido");
    }
    return value;
  },

  // Días completos en America/Lima (UTC-5, sin horario de verano)
  dayStart: (value, field) => toDay(value, field),
  dayEnd: (value, field) =>
    new Date(toDay(value, field).getTime() + 24 * 60 * 60 * 1000),
};

function toDay(value, field) {
  const valid = typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);
  const utc = valid ? new Date(`${value}T00:00:00Z`) : null;

  // 2026-02-31 se convertiría en marzo sin avisar
  if (
    !utc ||
    Number.isNaN(utc.getTime()) ||
    utc.toISOString().slice(0, 10) !== value
  ) {
    throw invalid(field, "fecha AAAA-MM-DD");
  }
  return new Date(`${value}T00:00:00-05:00`);
}

/** Lee solo los filtros declarados. Un arreglo declara valores permitidos. */
function parseFilters(source, schema) {
  const filters = {};

  for (const [field, type] of Object.entries(schema)) {
    const value = source[field];
    if (!given(value)) continue;

    if (Array.isArray(type)) {
      if (!type.includes(value)) throw invalid(field, type.join(", "));
      filters[field] = value;
    } else {
      filters[field] = parsers[type](value, field);
    }
  }
  return filters;
}

function parsePage(query) {
  return {
    limit: given(query.limit)
      ? toInteger(query.limit, "limit", { max: MAX_LIMIT })
      : 25,
    offset: given(query.offset)
      ? toInteger(query.offset, "offset", { min: 0, max: MAX_OFFSET })
      : 0,
  };
}

/** Texto obligatorio que justifica una decisión administrativa. */
function parseReason(value, field = "reason") {
  const text = typeof value === "string" ? value.trim() : "";
  if (text.length < 5 || text.length > 500) {
    throw invalid(field, "texto de 5 a 500 caracteres");
  }
  return text;
}

/** Rechaza campos desconocidos: un `force` no puede pasar inadvertido. */
function parseBody(body, allowed) {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw invalid("body", "objeto JSON");
  }
  for (const field of Object.keys(body)) {
    if (!allowed.includes(field)) throw invalid(field, "campo no admitido");
  }
  return body;
}

module.exports = {
  BenefitAdminError,
  toInteger,
  parseFilters,
  parsePage,
  parseReason,
  parseBody,
};
