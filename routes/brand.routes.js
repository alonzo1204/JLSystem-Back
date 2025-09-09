const express = require("express");
const router = express.Router();
const BrandCtrl = require("../controllers/brand.controller");
const {
  verifyAdmin,
  verifyToken,
  verifyClient,
  verifyClientOrAdmin,
} = require("../middleware/auth");

// GET /api/brands
router.get("/", verifyAdmin, BrandCtrl.listBrands);

// POST /api/brands  { name: string }
router.post("/", verifyAdmin, BrandCtrl.createBrand);

// (Opcional) DELETE /api/brands/:name
router.delete("/:name", verifyAdmin, BrandCtrl.deleteBrand);

module.exports = router;
