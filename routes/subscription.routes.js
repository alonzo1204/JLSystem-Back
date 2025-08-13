const express = require("express");
const router = express.Router();
const subCtrl = require("../controllers/subscription.controller");
const { verifyAdmin, verifyClientOrAdmin } = require("../middleware/auth");

// Crear suscripción (cliente o admin)
router.post("/", verifyClientOrAdmin, subCtrl.create);

// Ver activa e historial por cliente (cliente dueño o admin)
router.get("/client/:id/active", verifyClientOrAdmin, subCtrl.getActiveByClient);
router.get("/client/:id",        verifyClientOrAdmin, subCtrl.listByClient);

// --------- NUEVOS (ADMIN) ---------
router.get("/",           verifyAdmin, subCtrl.listAll);                    // ?status=active|canceled|expired&q=texto&limit=50&offset=0
router.get("/clients",    verifyAdmin, subCtrl.listClientsWithSubscriptions); // ?status=...
router.get("/canceled",   verifyAdmin, subCtrl.listCanceled);

router.put("/:id",        verifyAdmin, subCtrl.update); // editar
router.delete("/:id",     verifyAdmin, subCtrl.destroy); // eliminar

// Acciones admin ya existentes
router.post("/:id/cancel", verifyAdmin, subCtrl.cancel);
router.post("/:id/renew",  verifyAdmin, subCtrl.renew);

module.exports = router;
