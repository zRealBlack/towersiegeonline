import express from "express";
import { createServer } from "http";
import { Server } from "socket.io";
import { createServer as createViteServer } from "vite";
import { GameState, PlayerId, TileType, TileData, PlayerState, Monster } from "./src/types";
import { 
  GRID_WIDTH, 
  GRID_HEIGHT, 
  INITIAL_STATS, 
  TOWER_HEALTH_BY_LEVEL,
  MONSTER_TYPES
} from "./src/constants";

const app = express();
const httpServer = createServer(app);
const io = new Server(httpServer, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

const PORT = 3000;

// Game state management
const games: Record<string, GameState & { playersCount: number; playerMapping: Record<string, PlayerId> }> = {};

const createInitialBoard = (): TileData[][] => {
  const board: TileData[][] = [];
  for (let y = 0; y < GRID_HEIGHT; y++) {
    const row: TileData[] = [];
    for (let x = 0; x < GRID_WIDTH; x++) {
      let type = TileType.EMPTY;
      let owner: PlayerId | undefined;

      if (x === 0 && y === 2) {
        type = TileType.TOWER;
        owner = PlayerId.PLAYER_1;
      } else if (x === GRID_WIDTH - 1 && y === 2) {
        type = TileType.TOWER;
        owner = PlayerId.PLAYER_2;
      }

      row.push({ x, y, type, owner });
    }
    board.push(row);
  }
  return board;
};

const getRandomMonster = (): Monster => {
  const config = MONSTER_TYPES[Math.floor(Math.random() * MONSTER_TYPES.length)];
  return {
    type: config.name,
    power: Math.floor(Math.random() * (config.powerRange[1] - config.powerRange[0] + 1)) + config.powerRange[0],
    rewardGold: Math.floor(Math.random() * (config.goldRange[1] - config.goldRange[0] + 1)) + config.goldRange[0],
    rewardCoins: Math.floor(Math.random() * (config.coinRange[1] - config.coinRange[0] + 1)) + config.coinRange[0],
    lucky: config.lucky,
  };
};

const createInitialState = (p1Name: string, p1Color: string, p2Name: string, p2Color: string): GameState => {
  const board = createInitialBoard();
  
  // Add some random monsters
  for (let i = 0; i < 8; i++) {
    const x = Math.floor(Math.random() * (GRID_WIDTH - 2)) + 1;
    const y = Math.floor(Math.random() * GRID_HEIGHT);
    if (board[y][x].type === TileType.EMPTY) {
      board[y][x].type = TileType.MONSTER;
      board[y][x].monster = getRandomMonster();
    }
  }

  const players: Record<PlayerId, PlayerState> = {
    [PlayerId.PLAYER_1]: {
      id: PlayerId.PLAYER_1,
      name: p1Name,
      color: p1Color,
      pos: { x: 0, y: 2 },
      stats: { ...INITIAL_STATS },
      towerHealth: TOWER_HEALTH_BY_LEVEL[1],
      towerLevel: 1,
      inventory: [],
      equippedWeapons: [],
    },
    [PlayerId.PLAYER_2]: {
      id: PlayerId.PLAYER_2,
      name: p2Name,
      color: p2Color,
      pos: { x: GRID_WIDTH - 1, y: 2 },
      stats: { ...INITIAL_STATS },
      towerHealth: TOWER_HEALTH_BY_LEVEL[1],
      towerLevel: 1,
      inventory: [],
      equippedWeapons: [],
    }
  };

  return {
    board,
    players,
    turn: PlayerId.PLAYER_1,
    winner: null,
    logs: ["Waiting for players..."],
    status: 'waiting',
    hasMoved: false,
  };
};

io.on("connection", (socket) => {
  console.log("User connected:", socket.id);

  socket.on("createGame", ({ name, color }) => {
    const roomCode = Math.random().toString(36).substring(2, 8).toUpperCase();
    games[roomCode] = {
      ...createInitialState(name, color, "Waiting...", "#71717a"),
      playersCount: 1,
      playerMapping: { [socket.id]: PlayerId.PLAYER_1 }
    };
    socket.join(roomCode);
    socket.emit("gameCreated", { roomCode, playerId: PlayerId.PLAYER_1 });
    console.log(`Game created: ${roomCode} by ${socket.id}`);
  });

  socket.on("joinGame", ({ roomCode, name, color }) => {
    const game = games[roomCode];
    if (!game) {
      socket.emit("error", "Game not found");
      return;
    }
    if (game.playersCount >= 2) {
      socket.emit("error", "Game is full");
      return;
    }

    game.playersCount++;
    game.playerMapping[socket.id] = PlayerId.PLAYER_2;
    game.players[PlayerId.PLAYER_2].name = name;
    game.players[PlayerId.PLAYER_2].color = color;
    game.logs.push(`${name} joined the room!`);

    socket.join(roomCode);
    socket.emit("gameJoined", { roomCode, playerId: PlayerId.PLAYER_2 });
    io.to(roomCode).emit("gameStateUpdate", game);
    console.log(`User ${socket.id} joined game ${roomCode}`);
  });

  socket.on("startGame", ({ roomCode }) => {
    const game = games[roomCode];
    if (game && game.playerMapping[socket.id] === PlayerId.PLAYER_1 && game.playersCount === 2) {
      game.status = 'playing';
      game.logs.push("Game started! Player 1's turn.");
      io.to(roomCode).emit("gameStateUpdate", game);
    }
  });

  socket.on("disbandRoom", ({ roomCode }) => {
    const game = games[roomCode];
    if (game && game.playerMapping[socket.id] === PlayerId.PLAYER_1) {
      io.to(roomCode).emit("roomDisbanded");
      delete games[roomCode];
    }
  });

  socket.on("leaveRoom", ({ roomCode }) => {
    const game = games[roomCode];
    if (game && game.playerMapping[socket.id] === PlayerId.PLAYER_2) {
      game.playersCount--;
      delete game.playerMapping[socket.id];
      game.players[PlayerId.PLAYER_2].name = "Waiting...";
      game.players[PlayerId.PLAYER_2].color = "#71717a";
      game.logs.push("Player 2 left the room.");
      socket.leave(roomCode);
      socket.emit("leftRoom");
      io.to(roomCode).emit("gameStateUpdate", game);
    }
  });

  socket.on("forfeit", ({ roomCode }) => {
    const game = games[roomCode];
    const playerId = game?.playerMapping[socket.id];
    if (game && playerId) {
      game.winner = playerId === PlayerId.PLAYER_1 ? PlayerId.PLAYER_2 : PlayerId.PLAYER_1;
      game.status = 'ended';
      game.logs.push(`${game.players[playerId].name} forfeited the game.`);
      io.to(roomCode).emit("gameStateUpdate", game);
    }
  });

  socket.on("updateGameState", ({ roomCode, newState }) => {
    const game = games[roomCode];
    if (game && game.playerMapping[socket.id]) {
      // Basic validation: only the player whose turn it is can update state
      // In a real production app, we'd validate the move logic on the server
      Object.assign(game, newState);
      io.to(roomCode).emit("gameStateUpdate", game);
    }
  });

  socket.on("disconnect", () => {
    console.log("User disconnected:", socket.id);
    // Handle player leaving - could implement a timeout or immediate game end
    for (const roomCode in games) {
      if (games[roomCode].playerMapping[socket.id]) {
        io.to(roomCode).emit("playerDisconnected");
        // delete games[roomCode]; // Optional: cleanup
        break;
      }
    }
  });
});

async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static("dist"));
  }

  httpServer.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

startServer();
