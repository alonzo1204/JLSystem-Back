const router = require('express').Router();
const ctrl = require('../controllers/event.controller');
const { verifyAdmin } = require('../middleware/auth');

// Ruta pública (clientes pueden ver un evento específico)
router.get('/public-events', ctrl.findPublicList);

// Rutas protegidas para admin
router.get('/:id', verifyAdmin, ctrl.findOne);
router.post('/', verifyAdmin, ctrl.create);
router.get('/', verifyAdmin, ctrl.findAll);
router.put('/:id', verifyAdmin, ctrl.update);
router.delete('/:id', verifyAdmin, ctrl.remove);

module.exports = router;