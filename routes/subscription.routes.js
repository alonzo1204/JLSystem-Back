const express = require("express");
const router = express.Router();
const subCtrl = require("../controllers/subscription.controller");
const { verifyAdmin, verifyClientOrAdmin } = require("../middleware/auth");

// Crear suscripción
router.post("/", verifyAdmin, subCtrl.create);

// Ver activa e historial por cliente
router.get("/client/:id/active", verifyClientOrAdmin, subCtrl.getActiveByClient);
router.get("/client/:id",        verifyClientOrAdmin, subCtrl.listByClient);

// Acciones admin
router.post("/:id/cancel", verifyAdmin, subCtrl.cancel);
router.post("/:id/renew",  verifyAdmin, subCtrl.renew);

module.exports = router;
