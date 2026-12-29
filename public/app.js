(() => {
  const PLAYER_ID_KEY = 'c4_player_id';
  const ROOM_CODE_KEY = 'c4_room_code';
  const NAME_KEY = 'c4_player_name';

  let playerId = sessionStorage.getItem(PLAYER_ID_KEY) || '';
  let selectedColor = 'red';
  let roomState = null;
  let lastDropKey = '';
  let hoverCol = -1;
  let soundEnabled = localStorage.getItem('c4_sound') !== 'off';
  let toastTimer = null;
  let audioCtx = null;

  const socket = io({ transports: ['websocket', 'polling'] });
  const $ = (id) => document.getElementById(id);

  const screens = {
    home: $('screen-home'),
    lobby: $('screen-lobby'),
    game: $('screen-game'),
  };

  // DOM refs
  const roomPill = $('room-pill');
  const headerRoomCode = $('header-room-code');
  const btnSound = $('btn-sound');
  const soundIcon = $('sound-icon');
  const btnLeave = $('btn-leave');
  const toastEl = $('toast');

  const inputName = $('player-name');
  const inputJoinCode = $('join-code');
  const homeError = $('home-error');

  const lobbyRoomCode = $('lobby-room-code');
  const lobbyPlayers = $('lobby-players');
  const lobbyStatusMsg = $('lobby-status-msg');
  const btnSwapColors = $('btn-swap-colors');
  const btnAddBot = $('btn-add-bot');
  const btnStartGame = $('btn-start-game');

  const cardRed = $('card-red');
  const cardYellow = $('card-yellow');
  const nameRed = $('name-red');
  const nameYellow = $('name-yellow');
  const tagRed = $('tag-red');
  const tagYellow = $('tag-yellow');
  const winsRed = $('wins-red');
  const winsYellow = $('wins-yellow');
  const winsDraws = $('wins-draws');
  const statusBanner = $('status-banner');
  const statusText = $('status-text');
  const statusSub = $('status-sub');
  const previewRow = $('preview-row');
  const boardGrid = $('board-grid');
  const colNumbers = $('col-numbers');
  const finishedBar = $('finished-bar');
  const rulesModal = $('rules-modal');
  const confettiCanvas = $('confetti-canvas');

  // --- Sound Effects ---
  function getAudioCtx() {
    if (!soundEnabled) return null;
    if (!audioCtx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      audioCtx = new AC();
    }
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  }

  function playTone(freq, duration = 0.08, type = 'sine', volume = 0.11, delay = 0) {
    const ctx = getAudioCtx();
    if (!ctx) return;
    const now = ctx.currentTime + delay;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(volume, now + 0.01);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  const sfx = {
    tap: () => playTone(520, 0.05, 'triangle', 0.08),
    drop: () => {
      playTone(300, 0.07, 'triangle', 0.11, 0);
      playTone(170, 0.09, 'sine', 0.1, 0.06);
    },
    win: () => {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => playTone(f, 0.24, 'triangle', 0.14, i * 0.09));
    },
    draw: () => {
      playTone(330, 0.16, 'triangle', 0.1, 0);
      playTone(293.66, 0.2, 'triangle', 0.1, 0.12);
    },
    error: () => playTone(185, 0.12, 'sawtooth', 0.07),
  };

  function updateSoundIcon() {
    soundIcon.textContent = soundEnabled ? '🔊' : '🔇';
  }
  updateSoundIcon();

  btnSound.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    localStorage.setItem('c4_sound', soundEnabled ? 'on' : 'off');
    updateSoundIcon();
    if (soundEnabled) sfx.tap();
  });

  // --- Helpers ---
  function showToast(msg, duration = 2400) {
    toastEl.textContent = msg;
    toastEl.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.add('hidden'), duration);
  }

  function showHomeError(msg) {
    homeError.textContent = msg || '';
    homeError.classList.toggle('hidden', !msg);
    if (msg) sfx.error();
  }

  function showScreen(name) {
    Object.entries(screens).forEach(([k, el]) => el.classList.toggle('active', k === name));
    const inRoom = name !== 'home';
    roomPill.classList.toggle('hidden', !inRoom);
    btnLeave.classList.toggle('hidden', !inRoom);
  }

  function getMe() {
    if (!roomState) return null;
    return roomState.players.find((p) => p.id === playerId) || null;
  }

  function saveIdentity(newPlayerId, code, name) {
    if (newPlayerId) {
      playerId = newPlayerId;
      sessionStorage.setItem(PLAYER_ID_KEY, newPlayerId);
    }
    if (code) {
      sessionStorage.setItem(ROOM_CODE_KEY, code);
      const url = new URL(window.location.href);
      url.searchParams.set('room', code);
      window.history.replaceState({}, '', url.toString());
    }
    if (name) localStorage.setItem(NAME_KEY, name);
  }

  function clearRoomIdentity() {
    sessionStorage.removeItem(ROOM_CODE_KEY);
    const url = new URL(window.location.href);
    url.searchParams.delete('room');
    window.history.replaceState({}, '', url.toString());
  }

  // --- Confetti ---
  let confettiAnim = null;
  function launchConfetti() {
    const ctx = confettiCanvas.getContext('2d');
    confettiCanvas.width = window.innerWidth;
    confettiCanvas.height = window.innerHeight;
    const colors = ['#EE4343', '#FACC15', '#0095FF', '#22C55E', '#A855F7'];
    const particles = Array.from({ length: 110 }, () => ({
      x: Math.random() * confettiCanvas.width,
      y: -20 - Math.random() * confettiCanvas.height * 0.35,
      w: 7 + Math.random() * 6,
      h: 5 + Math.random() * 5,
      vx: (Math.random() - 0.5) * 4.5,
      vy: 2.8 + Math.random() * 4.0,
      rot: Math.random() * Math.PI * 2,
      vrot: (Math.random() - 0.5) * 0.2,
      color: colors[Math.floor(Math.random() * colors.length)],
    }));

    let frame = 0;
    cancelAnimationFrame(confettiAnim);
    function tick() {
      ctx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
      frame++;
      particles.forEach((p) => {
        p.x += p.vx;
        p.y += p.vy;
        p.rot += p.vrot;
        p.vy += 0.04;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rot);
        ctx.fillStyle = p.color;
        ctx.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
        ctx.restore();
      });
      if (frame < 190) confettiAnim = requestAnimationFrame(tick);
      else ctx.clearRect(0, 0, confettiCanvas.width, confettiCanvas.height);
    }
    tick();
  }

  // --- Drop Action ---
  function handleDropColumn(col) {
    if (!roomState || roomState.phase !== 'playing') return;
    const me = getMe();
    if (!me || me.color !== roomState.turnColor) {
      showToast("Wait for your turn!");
      sfx.error();
      return;
    }
    if (roomState.board[0][col] !== null) {
      showToast(`Column ${col + 1} is full!`);
      sfx.error();
      return;
    }
    socket.emit('drop_disc', { col }, (res) => {
      if (res && !res.ok) {
        showToast(res.error);
        sfx.error();
      }
    });
  }

  function updatePreviewRow() {
    if (!roomState) return;
    const me = getMe();
    const isMyTurn = roomState.phase === 'playing' && me && me.color === roomState.turnColor;
    const cells = previewRow.querySelectorAll('.preview-disc');
    cells.forEach((disc, col) => {
      const colFull = roomState.board[0][col] !== null;
      disc.className = `preview-disc ${me ? me.color : 'red'}${isMyTurn && !colFull && hoverCol === col ? ' show' : ''}`;
    });
  }

  // --- Renderers ---
  function renderLobby() {
    if (!roomState) return;
    const me = getMe();
    const isHost = Boolean(me && me.isHost);
    const full = roomState.players.length >= 2;

    lobbyRoomCode.textContent = roomState.code;
    headerRoomCode.textContent = roomState.code;

    btnSwapColors.classList.toggle('hidden', !isHost);
    btnAddBot.classList.toggle('hidden', !isHost || full);
    btnStartGame.classList.toggle('hidden', !isHost);
    btnStartGame.disabled = !full;

    if (!full) {
      lobbyStatusMsg.textContent = 'Waiting for Player 2 to join (or tap Play vs Bot).';
    } else if (isHost) {
      lobbyStatusMsg.textContent = 'Both players ready! Tap Start Game.';
    } else {
      lobbyStatusMsg.textContent = 'Joined! Waiting for host to start…';
    }

    lobbyPlayers.innerHTML = '';
    ['red', 'yellow'].forEach((color) => {
      const p = roomState.players.find((pl) => pl.color === color);
      const slot = document.createElement('div');
      if (p) {
        slot.className = 'player-slot';
        slot.innerHTML = `
          <span class="disc-swatch ${color}"></span>
          <div class="player-slot-name">${p.id === playerId ? `${p.name} (You)` : p.name}</div>
          <div class="player-slot-tag">${color.toUpperCase()} · ${p.isHost ? 'Host' : p.isBot ? 'Bot' : 'Ready'}</div>
        `;
      } else {
        slot.className = 'player-slot empty';
        slot.innerHTML = `
          <span class="disc-swatch ${color}"></span>
          <div class="player-slot-name">Open Slot</div>
          <div class="player-slot-tag">${color.toUpperCase()}</div>
        `;
      }
      lobbyPlayers.appendChild(slot);
    });
  }

  function renderGame() {
    if (!roomState) return;
    const me = getMe();
    const redP = roomState.players.find((p) => p.color === 'red');
    const yelP = roomState.players.find((p) => p.color === 'yellow');
    const isPlaying = roomState.phase === 'playing';
    const isMyTurn = Boolean(isPlaying && me && me.color === roomState.turnColor);

    headerRoomCode.textContent = roomState.code;

    // Scoreboard
    nameRed.textContent = redP ? (redP.id === playerId ? 'You' : redP.name) : 'Red';
    nameYellow.textContent = yelP ? (yelP.id === playerId ? 'You' : yelP.name) : 'Yellow';
    tagRed.textContent = !redP?.connected && !redP?.isBot ? 'Offline' : isPlaying && roomState.turnColor === 'red' ? 'Turn ●' : 'Red';
    tagYellow.textContent = !yelP?.connected && !yelP?.isBot ? 'Offline' : isPlaying && roomState.turnColor === 'yellow' ? 'Turn ●' : 'Yellow';
    winsRed.textContent = String(roomState.scores.red);
    winsYellow.textContent = String(roomState.scores.yellow);
    winsDraws.textContent = String(roomState.scores.draws);

    cardRed.classList.toggle('active-turn', isPlaying && roomState.turnColor === 'red');
    cardYellow.classList.toggle('active-turn', isPlaying && roomState.turnColor === 'yellow');

    // Status banner
    statusBanner.classList.remove('my-turn', 'win');
    if (roomState.phase === 'playing') {
      if (isMyTurn) {
        statusBanner.classList.add('my-turn');
        statusText.textContent = 'YOUR TURN!';
        statusSub.textContent = `Drop a ${me.color} disc in column 1–7`;
      } else {
        const opp = roomState.players.find((p) => p.color === roomState.turnColor);
        statusText.textContent = opp ? `${opp.name}'s turn` : 'Waiting…';
        statusSub.textContent = `Playing ${roomState.turnColor} disc`;
      }
      finishedBar.classList.add('hidden');
    } else {
      statusBanner.classList.add('win');
      if (roomState.winnerColor === 'draw') {
        statusText.textContent = "It's a Draw!";
        statusSub.textContent = 'All 42 slots filled with no four in a row.';
      } else {
        const winner = roomState.players.find((p) => p.color === roomState.winnerColor);
        const iWon = Boolean(me && me.color === roomState.winnerColor);
        statusText.textContent = iWon ? 'You Won! 🎉' : `${winner ? winner.name : roomState.winnerColor} Wins!`;
        statusSub.textContent = `Connected 4 ${roomState.winnerColor} discs in a row!`;
      }
      finishedBar.classList.remove('hidden');
    }

    // Preview row
    if (previewRow.children.length !== roomState.cols) {
      previewRow.innerHTML = '';
      for (let c = 0; c < roomState.cols; c++) {
        const wrap = document.createElement('div');
        wrap.className = 'preview-cell';
        const d = document.createElement('span');
        d.className = 'preview-disc';
        wrap.appendChild(d);
        previewRow.appendChild(wrap);
      }
    }

    // Track winning cells
    const winSet = new Set((roomState.winningCells || []).map(([r, c]) => `${r},${c}`));
    const lm = roomState.lastMove;
    const dropKey = lm ? `${roomState.roundNumber}-${roomState.moveCount}-${lm.row}-${lm.col}` : '';
    const shouldAnimateLast = Boolean(dropKey && dropKey !== lastDropKey);
    if (shouldAnimateLast) lastDropKey = dropKey;

    // Board Grid (6 rows × 7 cols)
    boardGrid.innerHTML = '';
    for (let r = 0; r < roomState.rows; r++) {
      for (let c = 0; c < roomState.cols; c++) {
        const cellVal = roomState.board[r][c];
        const colFull = roomState.board[0][c] !== null;

        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `slot${isMyTurn && !colFull ? ' clickable' : ''}`;
        btn.disabled = !isMyTurn || colFull;
        btn.setAttribute('aria-label', `Column ${c + 1}, Row ${r + 1}`);

        btn.addEventListener('mouseenter', () => {
          hoverCol = c;
          updatePreviewRow();
        });
        btn.addEventListener('mouseleave', () => {
          if (hoverCol === c) {
            hoverCol = -1;
            updatePreviewRow();
          }
        });
        btn.addEventListener('click', () => handleDropColumn(c));

        if (cellVal) {
          const disc = document.createElement('span');
          disc.className = `disc ${cellVal}`;
          if (shouldAnimateLast && lm && lm.row === r && lm.col === c) {
            disc.classList.add('drop-anim');
            disc.style.setProperty('--drop-start', `${-(r + 1) * 56}px`);
            disc.style.setProperty('--drop-dur', `${Math.max(0.18, 0.14 + r * 0.05)}s`);
          }
          if (winSet.has(`${r},${c}`)) {
            disc.classList.add('win-cell');
          }
          btn.appendChild(disc);
        }

        boardGrid.appendChild(btn);
      }
    }

    // Column Numbers 1–7 right underneath
    colNumbers.innerHTML = '';
    for (let c = 0; c < roomState.cols; c++) {
      const colFull = roomState.board[0][c] !== null;
      const numBtn = document.createElement('button');
      numBtn.type = 'button';
      numBtn.className = 'col-num-btn';
      numBtn.textContent = String(c + 1);
      numBtn.disabled = !isMyTurn || colFull;
      numBtn.addEventListener('mouseenter', () => {
        hoverCol = c;
        updatePreviewRow();
      });
      numBtn.addEventListener('click', () => handleDropColumn(c));
      colNumbers.appendChild(numBtn);
    }

    updatePreviewRow();
  }

  function render() {
    if (!roomState) {
      showScreen('home');
      return;
    }
    if (roomState.phase === 'lobby') {
      showScreen('lobby');
      renderLobby();
    } else {
      showScreen('game');
      renderGame();
    }
  }

  // --- Socket Events ---
  socket.on('room_state', (state) => {
    roomState = state;
    render();
  });

  socket.on('disc_dropped', (payload) => {
    if (payload.winner === 'draw') {
      sfx.draw();
    } else if (payload.winner) {
      sfx.win();
      launchConfetti();
    } else {
      sfx.drop();
    }
  });

  socket.on('connect', () => {
    const savedRoom = sessionStorage.getItem(ROOM_CODE_KEY);
    const savedName = localStorage.getItem(NAME_KEY) || '';
    if (savedRoom && playerId) {
      socket.emit('join_room', { code: savedRoom, name: savedName, playerId }, (res) => {
        if (res && res.ok) {
          roomState = res.room;
          render();
        } else {
          clearRoomIdentity();
        }
      });
    }
  });

  // --- UI Events ---
  const savedName = localStorage.getItem(NAME_KEY);
  if (savedName) inputName.value = savedName;

  const params = new URLSearchParams(window.location.search);
  const urlRoom = params.get('room');
  if (urlRoom) inputJoinCode.value = urlRoom.toUpperCase().slice(0, 5);

  document.querySelectorAll('.color-option').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.color-option').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      selectedColor = btn.dataset.color;
      sfx.tap();
    });
  });

  $('btn-create-room').addEventListener('click', () => {
    const name = inputName.value.trim() || 'Player';
    showHomeError('');
    sfx.tap();
    socket.emit('create_room', { name, playerId, color: selectedColor }, (res) => {
      if (!res || !res.ok) return showHomeError(res?.error || 'Could not create room.');
      saveIdentity(res.playerId, res.room.code, name);
      roomState = res.room;
      render();
    });
  });

  $('btn-join-room').addEventListener('click', () => {
    const name = inputName.value.trim() || 'Player';
    const code = inputJoinCode.value.trim().toUpperCase();
    if (code.length < 4) return showHomeError('Enter a valid room code.');
    showHomeError('');
    sfx.tap();
    socket.emit('join_room', { code, name, playerId }, (res) => {
      if (!res || !res.ok) return showHomeError(res?.error || 'Could not join room.');
      saveIdentity(res.playerId, res.room.code, name);
      roomState = res.room;
      render();
    });
  });

  inputJoinCode.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') $('btn-join-room').click();
  });

  // Keyboard shortcuts 1–7 on laptops
  window.addEventListener('keydown', (e) => {
    if (!roomState || roomState.phase !== 'playing') return;
    if (e.target.tagName === 'INPUT') return;
    const num = Number(e.key);
    if (num >= 1 && num <= 7) handleDropColumn(num - 1);
  });

  // Rules modal
  const openRules = () => {
    sfx.tap();
    rulesModal.classList.remove('hidden');
  };
  const closeRules = () => {
    sfx.tap();
    rulesModal.classList.add('hidden');
  };
  $('btn-open-rules').addEventListener('click', openRules);
  $('btn-close-rules').addEventListener('click', closeRules);
  $('btn-rules-got-it').addEventListener('click', closeRules);
  rulesModal.addEventListener('click', (e) => {
    if (e.target === rulesModal) closeRules();
  });

  $('btn-copy-code').addEventListener('click', async () => {
    if (!roomState) return;
    try {
      await navigator.clipboard.writeText(roomState.code);
      showToast(`Copied room code: ${roomState.code}`);
      sfx.tap();
    } catch {
      showToast(`Room code: ${roomState.code}`);
    }
  });

  $('btn-share-link').addEventListener('click', async () => {
    if (!roomState) return;
    const shareUrl = `${window.location.origin}/?room=${roomState.code}`;
    if (navigator.share) {
      try {
        await navigator.share({
          title: 'Join my Connect 4 game!',
          text: `Let's play Connect 4! Room code: ${roomState.code}`,
          url: shareUrl,
        });
        return;
      } catch {
        // Fallback
      }
    }
    try {
      await navigator.clipboard.writeText(shareUrl);
      showToast('Invite link copied!');
      sfx.tap();
    } catch {
      showToast(shareUrl);
    }
  });

  btnSwapColors.addEventListener('click', () => {
    sfx.tap();
    socket.emit('swap_colors');
  });

  btnAddBot.addEventListener('click', () => {
    sfx.tap();
    socket.emit('add_bot', {}, (res) => {
      if (res && !res.ok) showToast(res.error);
    });
  });

  btnStartGame.addEventListener('click', () => {
    sfx.tap();
    socket.emit('start_game', {}, (res) => {
      if (res && !res.ok) showToast(res.error);
    });
  });

  $('btn-play-again').addEventListener('click', () => {
    sfx.tap();
    socket.emit('play_again');
  });

  function exitToHome() {
    socket.emit('leave_room');
    roomState = null;
    lastDropKey = '';
    clearRoomIdentity();
    showScreen('home');
  }

  $('btn-finish-home').addEventListener('click', exitToHome);
  btnLeave.addEventListener('click', () => {
    if (roomState && roomState.phase === 'playing') {
      if (!confirm('Leave the current Connect 4 game?')) return;
    }
    exitToHome();
  });
})();
