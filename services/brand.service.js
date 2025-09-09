const fs = require('fs');
const path = require('path');
const { titleCase } = require('../utils/string.js');

const DATA_DIR = process.env.BRANDS_DATA_DIR
  ? path.resolve(process.env.BRANDS_DATA_DIR)
  : path.join(__dirname, '..', 'data');

const BRANDS_FILE = path.join(DATA_DIR, 'brands.json');

function ensureStore() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(BRANDS_FILE)) {
    fs.writeFileSync(BRANDS_FILE, JSON.stringify({ brands: [] }, null, 2), 'utf-8');
  }
}

function readStore() {
  ensureStore();
  const raw = fs.readFileSync(BRANDS_FILE, 'utf-8');
  const data = JSON.parse(raw);
  const brands = Array.isArray(data.brands) ? data.brands : [];
  // normaliza/sin duplicados
  const unique = Array.from(
    new Set(
      brands
        .map((b) => titleCase(String(b || '').trim()))
        .filter(Boolean)
    )
  );
  unique.sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }));
  return unique;
}

function writeStore(brands) {
  ensureStore();
  const payload = {
    brands: Array.from(
      new Set(
        (brands || []).map((b) => titleCase(String(b || '').trim())).filter(Boolean)
      )
    ).sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' })),
  };
  fs.writeFileSync(BRANDS_FILE, JSON.stringify(payload, null, 2), 'utf-8');
}

/** GET: lista ordenada */
function getBrands() {
  return readStore();
}

/** POST: agrega si no existe (case-insensitive) y devuelve lista */
function addBrand(name) {
  const clean = titleCase(String(name || '').trim());
  if (!clean) throw new Error('Nombre de marca requerido');

  const brands = readStore();
  const exists = brands.some((b) => b.toLowerCase() === clean.toLowerCase());
  if (!exists) {
    brands.push(clean);
    brands.sort((a, b) => a.localeCompare(b, 'es', { sensitivity: 'base' }));
    writeStore(brands);
  }
  return brands;
}

/** (Opcional) DELETE por nombre */
function removeBrand(name) {
  const clean = titleCase(String(name || '').trim());
  const brands = readStore().filter((b) => b.toLowerCase() !== clean.toLowerCase());
  writeStore(brands);
  return brands;
}

module.exports = {
  getBrands,
  addBrand,
  removeBrand, // opcional
};
