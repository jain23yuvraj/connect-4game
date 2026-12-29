const express = require('express');
const http = require('http');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  pingInterval: 10000,
  pingTimeout: 20000,
});

const PORT = process.env.PORT || 3001;
const ROWS = 6;
const COLS = 7;

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({ ok: true, rooms: rooms.size });
});

app.get('/', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const rooms = new Map();

function getLanAddresses() {
  const nets = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) addresses.push(net.address);
    }
  }
  return addresses;
}

function createEmptyBoard() {
  return Array.from({ length: ROWS }, () => Array(COLS).fill(null));
}

function generateRoomCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let code = '';
  do {
    code = '';
    for (let i = 0; i < 5; i++) code += chars[Math.floor(Math.random() * chars.length)];
  } while (rooms.has(code));
  return code;
}

function generatePlayerId() {
  return crypto.randomBytes(8).toString('hex');
}

function sanitizeName(raw) {
  const trimmed = String(raw || '').trim().replace(/\s+/g, ' ');
  return trimmed.slice(0, 16) || 'Player';
}

function findLowestEmptyRow(board, col) {
  if (col < 0 || col >= COLS) return -1;
  for (let r = ROWS - 1; r >= 0; r--) {
    if (board[r][col] === null) return r;
  }
  return -1;
}

function checkWinner(board, color) {
  const dirs = [
    [0, 1],  // horizontal
    [1, 0],  // vertical
    [1, 1],  // diagonal down-right
    [1, -1], // diagonal down-left
  ];

  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (board[r][c] !== color) continue;
      for (const [dr, dc] of dirs) {
        const line = [[r, c]];
        for (let step = 1; step < 4; step++) {
          const nr = r + dr * step;
          const nc = c + dc * step;
          if (nr < 0 || nr >= ROWS || nc < 0 || nc >= COLS || board[nr][nc] !== color) {
            break;
          }
          line.push([nr, nc]);
        }
        if (line.length === 4) return line;
      }
    }
  }
  return null;
}

function isBoardFull(board) {
  return board[0].every((cell) => cell !== null);
}

function pickBotColumn(board, botColor) {
  const oppColor = botColor === 'red' ? 'yellow' : 'red';
  const validCols = [];
  for (let c = 0; c < COLS; c++) {
    if (findLowestEmptyRow(board, c) !== -1) validCols.push(c);
  }
  if (validCols.length === 0) return -1;

  // 1. Take immediate winning move
  for (const c of validCols) {
    const r = findLowestEmptyRow(board, c);
    board[r][c] = botColor;
    const win = checkWinner(board, botColor);
    board[r][c] = null;
    if (win) return c;
  }

  // 2. Block opponent's immediate winning move
  for (const c of validCols) {
    const r = findLowestEmptyRow(board, c);
    board[r][c] = oppColor;
    const win = checkWinner(board, oppColor);
    board[r][c] = null;
    if (win) return c;
  }

  // 3. Avoid giving opponent an immediate win right above
  const safeCols = validCols.filter((c) => {
    const r = findLowestEmptyRow(board, c);
    if (r === 0) return true;
    board[r][c] = botColor;
    board[r - 1][c] = oppColor;
    const oppWins = Boolean(checkWinner(board, oppColor));
    board[r - 1][c] = null;
    board[r][c] = null;
    return !oppWins;
  });

  const pool = safeCols.length > 0 ? safeCols : validCols;
  // Prefer center columns slightly
  const order = [3, 2, 4, 1, 5, 0, 6].filter((c) => pool.includes(c));
  const weighted = [];
  order.forEach((c, idx) => {
    const weight = Math.max(1, 5 - idx);
    for (let i = 0; i < weight; i++) weighted.push(c);
  });
  return weighted[Math.floor(Math.random() * weighted.length)];
}

function buildPublicState(room) {
  return {
    code: room.code,
    phase: room.phase, // 'lobby' | 'playing' | 'finished'
    rows: ROWS,
    cols: COLS,
    board: room.board,
    turnColor: room.turnColor,
    lastMove: room.lastMove,
    winnerColor: room.winnerColor, // 'red' | 'yellow' | 'draw' | null
    winningCells: room.winningCells,
    moveCount: room.moveCount,
    roundNumber: room.roundNumber,
    scores: room.scores,
    players: room.players.map((p) => ({
      id: p.id,
      name: p.name,
      color: p.color,
      isHost: p.isHost,
      isBot: p.isBot,
      connected: p.connected,
    })),
  };
}

function broadcastRoom(room) {
  io.to(room.code).emit('room_state', buildPublicState(room));
}

function clearBotTimer(room) {
  if (room.botTimer) {
    clearTimeout(room.botTimer);
    room.botTimer = null;
  }
}

function cleanupRoomIfEmpty(room) {
  const hasHumans = room.players.some((p) => !p.isBot && p.connected);
  if (!hasHumans) {
    clearBotTimer(room);
    if (room.deleteTimer) clearTimeout(room.deleteTimer);
    room.deleteTimer = setTimeout(() => {
      if (!room.players.some((p) => !p.isBot && p.connected)) {
        clearBotTimer(room);
        rooms.delete(room.code);
      }
    }, 10 * 60 * 1000);
  } else if (room.deleteTimer) {
    clearTimeout(room.deleteTimer);
    room.deleteTimer = null;
  }
}

function scheduleBotMove(room) {
  clearBotTimer(room);
  if (room.phase !== 'playing') return;
  const bot = room.players.find((p) => p.isBot && p.color === room.turnColor);
  if (!bot) return;

  room.botTimer = setTimeout(() => {
    if (room.phase !== 'playing' || room.turnColor !== bot.color) return;
    const col = pickBotColumn(room.board, bot.color);
    if (col !== -1) applyDrop(room, bot, col);
  }, 650);
}

function startRound(room, isRematch = false) {
  clearBotTimer(room);
  room.board = createEmptyBoard();
  room.phase = 'playing';
  room.lastMove = null;
  room.winnerColor = null;
  room.winningCells = [];
  room.moveCount = 0;

  if (isRematch) {
    room.roundNumber += 1;
    room.startingColor = room.startingColor === 'red' ? 'yellow' : 'red';
  } else {
    room.startingColor = 'red';
  }
  room.turnColor = room.startingColor;

  broadcastRoom(room);
  scheduleBotMove(room);
}

function applyDrop(room, player, col) {
  const row = findLowestEmptyRow(room.board, col);
  if (row === -1) return { error: `Column ${col + 1} is full! Pick another column.` };

  room.board[row][col] = player.color;
  room.moveCount += 1;
  room.lastMove = { row, col, color: player.color, byName: player.name };

  const winLine = checkWinner(room.board, player.color);
  if (winLine) {
    clearBotTimer(room);
    room.phase = 'finished';
    room.winnerColor = player.color;
    room.winningCells = winLine;
    room.scores[player.color] += 1;
    broadcastRoom(room);
    io.to(room.code).emit('disc_dropped', { row, col, color: player.color, winner: player.color });
  } else if (isBoardFull(room.board)) {
    clearBotTimer(room);
    room.phase = 'finished';
    room.winnerColor = 'draw';
    room.winningCells = [];
    room.scores.draws += 1;
    broadcastRoom(room);
    io.to(room.code).emit('disc_dropped', { row, col, color: player.color, winner: 'draw' });
  } else {
    room.turnColor = player.color === 'red' ? 'yellow' : 'red';
    broadcastRoom(room);
    io.to(room.code).emit('disc_dropped', { row, col, color: player.color, winner: null });
    scheduleBotMove(room);
  }

  return { ok: true };
}

io.on('connection', (socket) => {
  let boundRoomCode = null;
  let boundPlayerId = null;

  function leaveCurrentRoom(removeCompletely = false) {
    if (!boundRoomCode || !boundPlayerId) return;
    const room = rooms.get(boundRoomCode);
    socket.leave(boundRoomCode);

    if (room) {
      const idx = room.players.findIndex((p) => p.id === boundPlayerId);
      if (idx !== -1) {
        const player = room.players[idx];
        if (removeCompletely || room.phase === 'lobby') {
          room.players.splice(idx, 1);
          const nextHost = room.players.find((p) => !p.isBot && p.connected) || room.players.find((p) => !p.isBot);
          room.players.forEach((p) => { p.isHost = Boolean(nextHost && p.id === nextHost.id); });
          if (room.phase !== 'lobby' && room.players.length < 2) {
            clearBotTimer(room);
            room.phase = 'lobby';
            room.board = createEmptyBoard();
            room.lastMove = null;
            room.winnerColor = null;
            room.winningCells = [];
          }
        } else {
          player.connected = false;
          player.socketId = null;
        }
        broadcastRoom(room);
        cleanupRoomIfEmpty(room);
      }
    }

    boundRoomCode = null;
    boundPlayerId = null;
  }

  socket.on('create_room', (payload = {}, ack) => {
    const name = sanitizeName(payload.name);
    const chosenColor = payload.color === 'yellow' ? 'yellow' : 'red';
    const code = generateRoomCode();
    const playerId = payload.playerId || generatePlayerId();

    leaveCurrentRoom(true);

    const room = {
      code,
      phase: 'lobby',
      board: createEmptyBoard(),
      turnColor: 'red',
      startingColor: 'red',
      lastMove: null,
      winnerColor: null,
      winningCells: [],
      moveCount: 0,
      roundNumber: 1,
      scores: { red: 0, yellow: 0, draws: 0 },
      players: [
        {
          id: playerId,
          socketId: socket.id,
          name,
          color: chosenColor,
          isHost: true,
          isBot: false,
          connected: true,
        },
      ],
      botTimer: null,
      deleteTimer: null,
    };

    rooms.set(code, room);
    boundRoomCode = code;
    boundPlayerId = playerId;
    socket.join(code);

    if (typeof ack === 'function') ack({ ok: true, playerId, room: buildPublicState(room) });
    broadcastRoom(room);
  });

  socket.on('join_room', (payload = {}, ack) => {
    const code = String(payload.code || '').trim().toUpperCase();
    const name = sanitizeName(payload.name);
    const requestedId = payload.playerId || null;
    const room = rooms.get(code);

    if (!room) {
      return typeof ack === 'function'
        ? ack({ ok: false, error: `Room "${code}" not found.` })
        : null;
    }

    // Reconnect existing seat
    if (requestedId) {
      const existing = room.players.find((p) => p.id === requestedId && !p.isBot);
      if (existing) {
        leaveCurrentRoom(false);
        existing.socketId = socket.id;
        existing.connected = true;
        if (name && name !== 'Player') existing.name = name;
        boundRoomCode = code;
        boundPlayerId = existing.id;
        socket.join(code);
        cleanupRoomIfEmpty(room);
        if (typeof ack === 'function') ack({ ok: true, playerId: existing.id, room: buildPublicState(room) });
        broadcastRoom(room);
        return;
      }
    }

    if (room.players.length >= 2) {
      return typeof ack === 'function'
        ? ack({ ok: false, error: 'Room is full (2 players max).' })
        : null;
    }

    leaveCurrentRoom(true);

    const takenColor = room.players[0] ? room.players[0].color : 'red';
    const assignedColor = takenColor === 'red' ? 'yellow' : 'red';
    const playerId = requestedId || generatePlayerId();

    room.players.push({
      id: playerId,
      socketId: socket.id,
      name,
      color: assignedColor,
      isHost: false,
      isBot: false,
      connected: true,
    });

    boundRoomCode = code;
    boundPlayerId = playerId;
    socket.join(code);
    cleanupRoomIfEmpty(room);

    if (typeof ack === 'function') ack({ ok: true, playerId, room: buildPublicState(room) });
    broadcastRoom(room);
  });

  socket.on('swap_colors', (_payload, ack) => {
    const room = rooms.get(boundRoomCode);
    if (!room || room.phase !== 'lobby') return;
    const me = room.players.find((p) => p.id === boundPlayerId);
    if (!me || !me.isHost) return;
    room.players.forEach((p) => {
      p.color = p.color === 'red' ? 'yellow' : 'red';
    });
    broadcastRoom(room);
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('add_bot', (_payload, ack) => {
    const room = rooms.get(boundRoomCode);
    if (!room || room.phase !== 'lobby') return;
    const me = room.players.find((p) => p.id === boundPlayerId);
    if (!me || !me.isHost) return;
    if (room.players.length >= 2) {
      return typeof ack === 'function' ? ack({ ok: false, error: 'Room already has 2 players.' }) : null;
    }

    const botColor = me.color === 'red' ? 'yellow' : 'red';
    room.players.push({
      id: `bot_${generatePlayerId()}`,
      socketId: null,
      name: 'Smart Bot',
      color: botColor,
      isHost: false,
      isBot: true,
      connected: true,
    });

    broadcastRoom(room);
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('start_game', (_payload, ack) => {
    const room = rooms.get(boundRoomCode);
    if (!room) return;
    const me = room.players.find((p) => p.id === boundPlayerId);
    if (!me || !me.isHost) {
      return typeof ack === 'function' ? ack({ ok: false, error: 'Only host can start.' }) : null;
    }
    if (room.players.length < 2) {
      return typeof ack === 'function' ? ack({ ok: false, error: 'Waiting for Player 2 to join.' }) : null;
    }
    startRound(room, false);
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('drop_disc', (payload = {}, ack) => {
    const room = rooms.get(boundRoomCode);
    if (!room || room.phase !== 'playing') {
      return typeof ack === 'function' ? ack({ ok: false, error: 'Game is not active.' }) : null;
    }
    const player = room.players.find((p) => p.id === boundPlayerId);
    if (!player) return;

    if (player.color !== room.turnColor) {
      return typeof ack === 'function' ? ack({ ok: false, error: "It's your opponent's turn!" }) : null;
    }

    const col = Number(payload.col);
    if (!Number.isInteger(col) || col < 0 || col >= COLS) {
      return typeof ack === 'function' ? ack({ ok: false, error: 'Invalid column.' }) : null;
    }

    const result = applyDrop(room, player, col);
    if (result.error) {
      return typeof ack === 'function' ? ack({ ok: false, error: result.error }) : null;
    }
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('play_again', (_payload, ack) => {
    const room = rooms.get(boundRoomCode);
    if (!room || room.phase !== 'finished') return;
    if (room.players.length < 2) {
      room.phase = 'lobby';
      broadcastRoom(room);
      return;
    }
    startRound(room, true);
    if (typeof ack === 'function') ack({ ok: true });
  });

  socket.on('leave_room', () => leaveCurrentRoom(true));
  socket.on('disconnect', () => leaveCurrentRoom(false));
});

server.listen(PORT, '0.0.0.0', () => {
  const lanIps = getLanAddresses();
  console.log(`\n  Connect 4 Multiplayer server running!`);
  console.log(`  Local:   http://localhost:${PORT}`);
  for (const ip of lanIps) console.log(`  LAN:     http://${ip}:${PORT}`);
  console.log('');
});
