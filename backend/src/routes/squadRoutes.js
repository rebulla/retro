const express = require('express');
const router = express.Router();
const squadController = require('../controllers/squadController');
const { requireAuth, requireGlobalAdmin, requireAdminOrSquadManager } = require('../middlewares/authMiddleware');

router.use(requireAuth);

router.get('/', requireAdminOrSquadManager, squadController.getSquads);
router.post('/', requireGlobalAdmin, squadController.createSquad);
router.put('/:id', requireGlobalAdmin, squadController.updateSquad);
router.delete('/:id', requireGlobalAdmin, squadController.deleteSquad);

module.exports = router;
