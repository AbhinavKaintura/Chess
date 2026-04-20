const { START_FEN, chooseHostColor } = require('./config');

class RoomStore {
    constructor() {
        this.rooms = Object.create(null);
    }

    generateRoomId() {
        let roomId = '';
        do {
            roomId = Math.random().toString(36).slice(2, 8).toUpperCase();
        } while (this.rooms[roomId]);
        return roomId;
    }

    createRoom({ socketId, minutes, increment, hostColorPreference }) {
        const hostColor = chooseHostColor(hostColorPreference);
        const players = hostColor === 'w'
            ? { w: socketId, b: null }
            : { w: null, b: socketId };

        const roomId = this.generateRoomId();

        this.rooms[roomId] = {
            hostId: socketId,
            players,
            spectators: [],
            fen: START_FEN,
            pgn: '',
            whiteTime: minutes * 60,
            blackTime: minutes * 60,
            increment,
            lastMoveTime: null
        };

        return { roomId, room: this.rooms[roomId], hostColor };
    }

    getRoom(roomId) {
        return this.rooms[roomId] || null;
    }

    joinRoom({ socketId, roomId }) {
        const room = this.getRoom(roomId);
        if (!room) {
            return { status: 'missing' };
        }

        if (!room.players.w || !room.players.b) {
            const assignedColor = !room.players.w ? 'w' : 'b';
            room.players[assignedColor] = socketId;
            return { status: 'player', room, color: assignedColor };
        }

        room.spectators.push(socketId);
        return { status: 'spectator', room, color: 's' };
    }

    updateRoomPosition(roomId, { fen, whiteTime, blackTime }) {
        const room = this.getRoom(roomId);
        if (!room) return null;

        room.fen = fen;
        room.whiteTime = whiteTime;
        room.blackTime = blackTime;
        room.lastMoveTime = Date.now();

        return room;
    }

    restartRoom(roomId, { minutes, increment }) {
        const room = this.getRoom(roomId);
        if (!room) return null;

        room.fen = START_FEN;
        room.pgn = '';
        room.whiteTime = minutes * 60;
        room.blackTime = minutes * 60;
        room.increment = increment;
        room.lastMoveTime = null;

        // Swap colors each new game to keep multiplayer fair across rounds.
        const previousWhite = room.players.w;
        const previousBlack = room.players.b;
        room.players.w = previousBlack;
        room.players.b = previousWhite;

        return room;
    }

    handleDisconnect(socketId) {
        const closedRooms = [];

        Object.keys(this.rooms).forEach((roomId) => {
            const room = this.rooms[roomId];
            if (!room) return;

            if (room.hostId === socketId) {
                closedRooms.push(roomId);
                delete this.rooms[roomId];
                return;
            }

            if (room.players.w === socketId) room.players.w = null;
            if (room.players.b === socketId) room.players.b = null;

            room.spectators = room.spectators.filter((id) => id !== socketId);

            const isEmpty = !room.players.w && !room.players.b && room.spectators.length === 0;
            if (isEmpty) {
                delete this.rooms[roomId];
            }
        });

        return { closedRooms };
    }
}

module.exports = {
    RoomStore
};
