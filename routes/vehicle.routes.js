const express = require("express");
const router = express.Router();
const vehicleController = require("../controllers/vehicle.controller");
const { verifyAdmin } = require("../middleware/auth");

//
// 🌐 RUTAS PÚBLICAS
//
router.get("/public-vehicles", vehicleController.getPublicVehicles);


//
// 🔐 RUTAS ADMIN (PROTEGIDAS)
//
router.get("/", verifyAdmin, vehicleController.getAllVehicles);
router.get("/:id", verifyAdmin, vehicleController.getVehicleById);
router.post("/", verifyAdmin, vehicleController.createVehicle);
router.put("/:id", verifyAdmin, vehicleController.updateVehicle);
router.delete("/:id", verifyAdmin, vehicleController.deleteVehicle);

module.exports = router;
