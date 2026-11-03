const express = require("express");
const router = express.Router();
const productController = require("../controllers/product.controller");
const { verifyAdmin } = require("../middleware/auth");

//
// 🌐 RUTAS PÚBLICAS
//
router.get("/public-products", productController.getPublicProducts);
router.get("/public-products-jlo", productController.getPublicProductsJLO);


//
// 🔐 RUTAS ADMIN (PROTEGIDAS)
//
router.get("/", verifyAdmin, productController.getAllProducts);
router.get("/:id", verifyAdmin, productController.getProductById);
router.post("/", verifyAdmin, productController.createProduct);
router.put("/:id", verifyAdmin, productController.updateProduct);
router.delete("/:id", verifyAdmin, productController.deleteProduct);

module.exports = router;
