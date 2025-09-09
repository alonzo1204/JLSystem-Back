// Normaliza en Title Case respetando acentos
function titleCase(s = '') {
  return s
    .toLowerCase()
    .replace(/\b([a-záéíóúñü])([a-záéíóúñü]*)/g, (_, a, b) => a.toUpperCase() + b);
}

module.exports = { titleCase };
