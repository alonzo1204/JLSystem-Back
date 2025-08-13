const express = require("express");
const router = express.Router();
const planCtrl = require("../controllers/plan.controller");
const { verifyAdmin } = require("../middleware/auth");

router.post("/", verifyAdmin, planCtrl.create);
router.get("/", verifyAdmin, planCtrl.list);
router.put("/:id", verifyAdmin, planCtrl.update);
router.patch("/:id/toggle", verifyAdmin, planCtrl.toggle);
router.delete("/:id", verifyAdmin, planCtrl.delete);

module.exports = router;
