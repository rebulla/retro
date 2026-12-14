const { Server } = require('socket.io');
const Sprint = require('../models/Sprint');
const User = require('../models/User');
const RetrospectiveBoard = require('../models/RetrospectiveBoard');
const { verifyFirebaseIdToken, buildManageableSquadRoles } = require('../middlewares/authMiddleware');

let io;

// In-memory state for rooms
// Structure:
// rooms[roomId] = {
//   status: 'voting' | 'revealed',
//   average: null | number,
//   participants: {
//     [socketId]: { id, name, avatar, vote }
//   }
// }
// rooms[roomId] = { ... }
const rooms = {};

// Roulette Room State (per squad)
const rouletteRooms = {}; // { squadId: { participants: {}, isSpinning: false } }

// Retrospective Board State (shared across sockets)
const retroRadios = {}; // { retroId: { url, isPlaying, timestamp, timeAtUpdate } }
const retroTimers = {}; // { retroId: { isRunning, duration, endTime, remaining } }

async function canManageRetroRadio(retroId, token, certsOverride = null) {
  try {
    if (!retroId || !token) return false;

    const payload = await verifyFirebaseIdToken(token, certsOverride);
    const orFilters = [{ firebaseUid: payload.sub }];
    if (payload.email) {
      orFilters.push({ email: payload.email });
    }

    const actor = await User.findOne({ $or: orFilters });
    if (!actor) return false;
    if (actor.globalRole === 'admin') return true;

    const retro = await RetrospectiveBoard.findById(retroId).populate('sprintId', 'squadId');
    const targetSquadId = retro?.squadId || retro?.sprintId?.squadId;
    if (!targetSquadId) return false;

    return buildManageableSquadRoles(actor).has(String(targetSquadId));
  } catch {
    return false;
  }
}

const initSocket = (server) => {
  const allowedOrigins = [
    'http://localhost:5173',
    'http://localhost:5174',
    process.env.FRONTEND_URL,
  ].filter(Boolean);

  io = new Server(server, {
    cors: {
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (origin.endsWith('.vercel.app') || origin.endsWith('.onrender.com')) {
          return callback(null, true);
        }
        if (allowedOrigins.includes(origin)) return callback(null, true);
        return callback(new Error(`CORS blocked: ${origin}`));
      },
      methods: ["GET", "POST"],
      credentials: true
    }
  });

  io.on('connection', (socket) => {
    console.log(`Usuário conectado (Socket ID: ${socket.id})`);

    // 1. Join Room (Poker)
    socket.on('join_room', ({ roomId, user }) => {
      socket.join(roomId);
      
      // Initialize room if it doesn't exist
      if (!rooms[roomId]) {
        rooms[roomId] = {
          id: roomId,
          squadName: user.squadName || 'Squad Desconhecida',
          status: 'voting',
          finalAgreedVote: null,
          participants: {}
        };
      }
      
      const occupiedSeats = Object.values(rooms[roomId].participants).map(p => p.seatIndex);
      const availableSeats = [];
      for(let i = 0; i < 12; i++) {
        if (!occupiedSeats.includes(i)) availableSeats.push(i);
      }
      
      const seatIndex = availableSeats.length > 0 
        ? availableSeats[Math.floor(Math.random() * availableSeats.length)]
        : Math.floor(Math.random() * 12);

      // Add user to room state
      rooms[roomId].participants[socket.id] = {
        id: user.id,
        name: user.name,
        avatar: user.avatar,
        vote: null,
        seatIndex
      };

      // Emit updated state to everyone in the room
      io.to(roomId).emit('room_state_update', getSanitizedRoomState(roomId));
    });

    socket.on('leave_room', ({ roomId }) => {
      socket.leave(roomId);
      if (rooms[roomId] && rooms[roomId].participants[socket.id]) {
        delete rooms[roomId].participants[socket.id];
        if (Object.keys(rooms[roomId].participants).length === 0) {
          delete rooms[roomId];
        } else {
          io.to(roomId).emit('room_state_update', getSanitizedRoomState(roomId));
        }
      }
    });

    // 1a. Guest Request Join
    socket.on('request_join', ({ roomId, guestName }) => {
      // Send a request to everyone in the room (specifically for hosts/admins to see)
      io.to(roomId).emit('guest_join_request', { guestId: socket.id, guestName, roomId });
    });

    // 1b. Host Approve Guest
    socket.on('approve_guest', ({ guestId, roomId }) => {
      io.to(guestId).emit('guest_approved', { roomId });
    });

    // 1c. Host Deny Guest
    socket.on('deny_guest', ({ guestId, roomId }) => {
      io.to(guestId).emit('guest_denied', { roomId });
    });

    // 1d. Get Active Rooms (for guests)
    socket.on('get_active_rooms', () => {
      const activeRooms = Object.values(rooms).map(r => ({
        id: r.id,
        squadName: r.squadName,
        participantCount: Object.keys(r.participants).length
      }));
      socket.emit('active_rooms_list', activeRooms);
    });

    // 2. Vote
    socket.on('vote', ({ roomId, voteValue }) => {
      if (rooms[roomId] && rooms[roomId].participants[socket.id]) {
        rooms[roomId].participants[socket.id].vote = voteValue;
        io.to(roomId).emit('room_state_update', getSanitizedRoomState(roomId));
      }
    });

    // 2b. Change Seat
    socket.on('change_seat', ({ roomId, seatIndex }) => {
      if (rooms[roomId] && rooms[roomId].participants[socket.id]) {
        rooms[roomId].participants[socket.id].seatIndex = seatIndex;
        io.to(roomId).emit('room_state_update', getSanitizedRoomState(roomId));
      }
    });

    // 2c. Send Reaction
    socket.on('send_reaction', ({ roomId, reaction }) => {
      if (rooms[roomId] && rooms[roomId].participants[socket.id]) {
        io.to(roomId).emit('reaction_received', { socketId: socket.id, reaction });
      }
    });

    // 3. Reveal Votes
    socket.on('reveal_votes', ({ roomId }) => {
      if (rooms[roomId]) {
        rooms[roomId].status = 'revealed';
        // Send FULL state (including votes)
        io.to(roomId).emit('room_state_update', rooms[roomId]);
      }
    });

    // 4. Set Final Agreed Vote (Facilitator)
    socket.on('set_final_vote', ({ roomId, vote }) => {
      if (rooms[roomId]) {
        rooms[roomId].finalAgreedVote = vote;
        io.to(roomId).emit('room_state_update', getSanitizedRoomState(roomId));
      }
    });

    // 5. Reset Room
    socket.on('reset_room', ({ roomId }) => {
      if (rooms[roomId]) {
        rooms[roomId].status = 'voting';
        rooms[roomId].finalAgreedVote = null;
        Object.keys(rooms[roomId].participants).forEach(socketId => {
          rooms[roomId].participants[socketId].vote = null;
        });
        io.to(roomId).emit('room_state_update', getSanitizedRoomState(roomId));
      }
    });

    // 6. Retrospective Board Events
    socket.on('join_retro', (retroId) => {
      socket.join(`retro_${retroId}`);
      if (retroRadios[retroId]) {
        socket.emit('radio_state', retroRadios[retroId]);
      }
      if (retroTimers[retroId]) {
        let state = retroTimers[retroId];
        if (state.isRunning) {
          const remaining = Math.max(0, Math.floor((state.endTime - Date.now()) / 1000));
          state = { ...state, remaining };
        }
        socket.emit('timer_state', state);
      }
    });

    socket.on('get_radio_state', (retroId) => {
      if (retroRadios[retroId]) {
        socket.emit('radio_state', retroRadios[retroId]);
      }
    });

    socket.on('radio_update', async ({ retroId, state, token } = {}) => {
      if (!retroId || !state) return;

      const allowed = await canManageRetroRadio(retroId, token);
      if (!allowed) {
        if (retroRadios[retroId]) {
          socket.emit('radio_state', retroRadios[retroId]);
        }
        return;
      }

      retroRadios[retroId] = state;
      socket.to(`retro_${retroId}`).emit('radio_state', state);
    });

    socket.on('start_timer', ({ retroId, duration }) => {
      const endTime = Date.now() + duration * 1000;
      retroTimers[retroId] = { isRunning: true, duration, endTime, remaining: duration };
      io.to(`retro_${retroId}`).emit('timer_state', retroTimers[retroId]);
    });

    socket.on('stop_timer', ({ retroId }) => {
      if (retroTimers[retroId]) {
        retroTimers[retroId] = { isRunning: false, duration: retroTimers[retroId].duration, endTime: null, remaining: retroTimers[retroId].duration };
        io.to(`retro_${retroId}`).emit('timer_state', retroTimers[retroId]);
      }
    });

    socket.on('get_timer_state', (retroId) => {
      if (retroTimers[retroId]) {
        let state = retroTimers[retroId];
        if (state.isRunning) {
          const remaining = Math.max(0, Math.floor((state.endTime - Date.now()) / 1000));
          state = { ...state, remaining };
        }
        socket.emit('timer_state', state);
      }
    });

    socket.on('leave_retro', (retroId) => {
      socket.leave(`retro_${retroId}`);
    });

    // 7. Kudos Board Events
    socket.on('join_kudos', (kudosId) => {
      socket.join(`kudos_${kudosId}`);
    });

    socket.on('leave_kudos', (kudosId) => {
      socket.leave(`kudos_${kudosId}`);
    });

    // 8. Roulette Events
    socket.on('join_roulette', ({ user, squadId }) => {
      if (!squadId) return;
      const roomName = `roulette_room_${squadId}`;
      socket.join(roomName);
      
      if (!rouletteRooms[squadId]) {
        rouletteRooms[squadId] = { participants: {}, isSpinning: false };
      }
      
      rouletteRooms[squadId].participants[socket.id] = { id: user.id, name: user.name, avatar: user.avatar };
      io.to(roomName).emit('roulette_state_update', {
        participants: Object.values(rouletteRooms[squadId].participants),
        isSpinning: rouletteRooms[squadId].isSpinning
      });
    });

    socket.on('leave_roulette', ({ squadId }) => {
      if (!squadId) return;
      const roomName = `roulette_room_${squadId}`;
      socket.leave(roomName);
      
      if (rouletteRooms[squadId] && rouletteRooms[squadId].participants[socket.id]) {
        delete rouletteRooms[squadId].participants[socket.id];
        io.to(roomName).emit('roulette_state_update', {
          participants: Object.values(rouletteRooms[squadId].participants),
          isSpinning: rouletteRooms[squadId].isSpinning
        });
      }
    });

    socket.on('spin_roulette', ({ squadId }) => {
      if (!squadId || !rouletteRooms[squadId]) return;
      if (rouletteRooms[squadId].isSpinning) return;
      
      rouletteRooms[squadId].isSpinning = true;
      const participantsList = Object.values(rouletteRooms[squadId].participants);
      if (participantsList.length === 0) {
        rouletteRooms[squadId].isSpinning = false;
        return;
      }
      
      const winnerIndex = Math.floor(Math.random() * participantsList.length);
      const winner = participantsList[winnerIndex];
      
      const roomName = `roulette_room_${squadId}`;
      io.to(roomName).emit('roulette_spin_start', { winnerIndex });
      
      // Assume animation takes 5 seconds
      setTimeout(async () => {
        if (rouletteRooms[squadId]) {
          rouletteRooms[squadId].isSpinning = false;
        }
        
        // Salva na Sprint ativa o vencedor
        try {
          const activeSprint = await Sprint.findOne({ isActive: true, squadId });
          if (activeSprint) {
            activeSprint.themeResponsible = {
              name: winner.name,
              avatar: winner.avatar
            };
            await activeSprint.save();
          }
        } catch (err) {
          console.error("Erro ao salvar responsável pela sprint após roleta:", err);
        }

        io.to(roomName).emit('roulette_spin_end', { winner });
      }, 5000);
    });

    // 9. Dashboard Ticker Events
    socket.on('send_ticker_reaction', (emoji) => {
      io.emit('ticker_reaction', emoji);
    });

    // 10. Disconnect
    socket.on('disconnect', () => {
      console.log(`Usuário desconectado (Socket ID: ${socket.id})`);
      
      // Remove from roulette
      for (const squadId in rouletteRooms) {
        if (rouletteRooms[squadId].participants[socket.id]) {
          delete rouletteRooms[squadId].participants[socket.id];
          io.to(`roulette_room_${squadId}`).emit('roulette_state_update', {
            participants: Object.values(rouletteRooms[squadId].participants),
            isSpinning: rouletteRooms[squadId].isSpinning
          });
        }
      }
      
      // Find poker room and remove user
      for (const roomId in rooms) {
        if (rooms[roomId].participants[socket.id]) {
          delete rooms[roomId].participants[socket.id];
          // If room empty, maybe clean it up, but for now just update remaining
          if (Object.keys(rooms[roomId].participants).length === 0) {
             delete rooms[roomId];
          } else {
             io.to(roomId).emit('room_state_update', getSanitizedRoomState(roomId));
          }
        }
      }
    });
  });
};

// Helper: Hides votes if status is 'voting'
function getSanitizedRoomState(roomId) {
  const room = rooms[roomId];
  if (!room) return null;

  if (room.status === 'revealed') {
    return room;
  }

  // Deep copy to avoid mutating actual state
  const sanitized = JSON.parse(JSON.stringify(room));
  Object.keys(sanitized.participants).forEach(socketId => {
    // If they voted, just send a boolean flag (true) instead of the actual value
    sanitized.participants[socketId].vote = sanitized.participants[socketId].vote ? true : null;
  });

  return sanitized;
}

// Remove the calculateAverage function entirely


const getIo = () => io;

module.exports = { initSocket, getIo, canManageRetroRadio };
