const User = require('../models/User');

const OPERATIONAL_ROLES = ['dev', 'qa', 'scrum_master', 'po', 'support'];
const ALL_SQUAD_ROLES = [...OPERATIONAL_ROLES, 'admin'];

exports.getUsers = async (req, res) => {
  try {
    let filter = {};
    if (!req.isGlobalAdmin) {
      const managedSquadIds = Array.from(req.manageableSquadRoles.keys());
      filter = {
        $or: [
          { status: 'pending' },
          { status: 'approved', 'squads.squad': { $in: managedSquadIds } }
        ]
      };
    }
    const users = await User.find(filter).populate('squads.squad', 'name');
    res.json(users);
  } catch (error) {
    res.status(500).json({ message: 'Erro ao buscar usuários', error });
  }
};

exports.approveUser = async (req, res) => {
  try {
    const { id } = req.params;
    const { globalRole, squads } = req.body;

    // squads deve ser um array de { squad: ObjectId, role: string }
    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ message: 'Usuário não encontrado' });
    }

    if (!req.isGlobalAdmin) {
      if (user.status === 'rejected') {
        return res.status(403).json({ message: 'Apenas administradores globais podem reativar usuários rejeitados' });
      }

      if (!Array.isArray(squads) || squads.length === 0) {
        return res.status(400).json({ message: 'Selecione ao menos uma squad válida' });
      }

      for (const newSq of squads) {
        if (!newSq?.squad || !newSq?.role) {
          return res.status(400).json({ message: 'Dados de squad e role inválidos' });
        }

        const squadIdStr = String(newSq.squad);
        const actorRole = req.manageableSquadRoles.get(squadIdStr);
        if (!actorRole) {
          return res.status(403).json({ message: 'Você não tem permissão para vincular usuários a esta squad' });
        }

        const allowedRoles = actorRole === 'po' ? OPERATIONAL_ROLES : ALL_SQUAD_ROLES;
        if (!allowedRoles.includes(newSq.role)) {
          return res.status(403).json({
            message: actorRole === 'po'
              ? 'PO só pode atribuir roles operacionais (dev, qa, scrum_master, po, support)'
              : 'Role inválida'
          });
        }

        const existingEntry = user.squads.find(s => s.squad && s.squad.toString() === squadIdStr);
        if (actorRole === 'po' && existingEntry?.role === 'admin') {
          return res.status(403).json({ message: 'PO não pode alterar a permissão de um Admin da squad' });
        }
      }
    } else {
      if (globalRole) user.globalRole = globalRole;
      if (squads && Array.isArray(squads)) {
        for (const newSq of squads) {
          if (!newSq?.squad || !ALL_SQUAD_ROLES.includes(newSq?.role)) {
            return res.status(400).json({ message: 'Dados de squad e role inválidos' });
          }
        }
      }
    }

    user.status = 'approved';
    if (squads && Array.isArray(squads)) {
      squads.forEach(newSq => {
        const squadIdStr = String(newSq.squad);
        const existingIdx = user.squads.findIndex(s => s.squad && s.squad.toString() === squadIdStr);
        if (existingIdx !== -1) {
          user.squads[existingIdx].role = newSq.role;
        } else {
          user.squads.push({ squad: newSq.squad, role: newSq.role });
        }
      });
    }

    await user.save();

    const updatedUser = await User.findById(id).populate('squads.squad', 'name');
    res.json(updatedUser);
  } catch (error) {
    res.status(500).json({ message: 'Erro ao aprovar usuário', error });
  }
};

exports.rejectUser = async (req, res) => {
  try {
    const { id } = req.params;
    const user = await User.findById(id);
    if (!user) {
      return res.status(404).json({ message: 'Usuário não encontrado' });
    }
    
    user.status = 'rejected';
    await user.save();
    
    res.json(user);
  } catch (error) {
    res.status(500).json({ message: 'Erro ao rejeitar usuário', error });
  }
};
exports.removeSquadFromUser = async (req, res) => {
  try {
    const { id, squadId } = req.params;
    const user = await User.findById(id);
    if (!user) return res.status(404).json({ message: 'Usuário não encontrado' });

    const squadIdStr = String(squadId);

    if (!req.isGlobalAdmin) {
      const actorRole = req.manageableSquadRoles.get(squadIdStr);
      if (!actorRole) {
        return res.status(403).json({ message: 'Você não tem permissão para remover usuários desta squad' });
      }

      const existing = user.squads.find(sq => sq.squad && sq.squad.toString() === squadIdStr);
      if (actorRole === 'po' && existing?.role === 'admin') {
        return res.status(403).json({ message: 'PO não pode remover um Admin da squad' });
      }
    }

    user.squads = user.squads.filter(sq => sq.squad && sq.squad.toString() !== squadIdStr);
    await user.save();

    const updatedUser = await User.findById(id).populate('squads.squad', 'name');
    res.json(updatedUser);
  } catch (error) {
    res.status(500).json({ message: 'Erro ao remover squad do usuário', error });
  }
};

exports.deleteUser = async (req, res) => {
  try {
    const { id } = req.params;
    await User.findByIdAndDelete(id);
    res.json({ message: 'Usuário deletado com sucesso' });
  } catch (error) {
    res.status(500).json({ message: 'Erro ao deletar usuário', error });
  }
};
