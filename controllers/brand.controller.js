const BrandService = require('../services/brand.service');

async function listBrands(req, res) {
  try {
    const brands = BrandService.getBrands();
    res.json({ brands });
  } catch (e) {
    console.error('listBrands error:', e);
    res.status(500).json({ error: 'No se pudieron leer las marcas' });
  }
}

async function createBrand(req, res) {
  try {
    const { name } = req.body || {};
    if (!name || !String(name).trim()) {
      return res.status(400).json({ error: 'Nombre de marca requerido' });
    }
    const brands = BrandService.addBrand(name);
    res.status(201).json({ brands });
  } catch (e) {
    console.error('createBrand error:', e);
    res.status(500).json({ error: 'No se pudo guardar la marca' });
  }
}

// (Opcional) eliminar por nombre
async function deleteBrand(req, res) {
  try {
    const { name } = req.params || {};
    if (!name) return res.status(400).json({ error: 'Nombre requerido' });
    const brands = BrandService.removeBrand(name);
    res.json({ brands });
  } catch (e) {
    console.error('deleteBrand error:', e);
    res.status(500).json({ error: 'No se pudo eliminar la marca' });
  }
}

module.exports = {
  listBrands,
  createBrand,
  deleteBrand,
};
