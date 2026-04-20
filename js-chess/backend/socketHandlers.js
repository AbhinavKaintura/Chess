const { normalizeTimeControls } = require('./config');

function buildRoomConfig(room) {
    return {
        whiteTime: room.whiteTime,
        blackTime: room.blackTime,
        increment: room.increment
    };
}

function registerSocketHandlers(io, roomStore) {
    io.on('connection', (socket) => {
        console.log('User connected:', socket.id);

        socket.on('create_game', (data = {}) => {
            const { minutes, increment } = normalizeTimeControls(data.time, data.inc);
            const { roomId, room, hostColor } = roomStore.createRoom({
                socketId: socket.id,
                minutes,
                increment,
                hostColorPreference: data.hostColor
            });

            socket.join(roomId);
            socket.emit('game_created', {
                roomId,
                color: hostColor,
                roomConfig: buildRoomConfig(room)
            });

            console.log(`Room ${roomId} created by ${socket.id}`);
        });

        socket.on('join_game', (roomIdRaw) => {
            const roomId = String(roomIdRaw || '').trim().toUpperCase();
            if (!roomId) {
                socket.emit('action_denied', 'Room ID is required.');
                return;
            }

            const joinResult = roomStore.joinRoom({ socketId: socket.id, roomId });
            if (joinResult.status === 'missing') {
                socket.emit('action_denied', 'Room not found.');
                return;
            }

            const room = joinResult.room;
            socket.join(roomId);
            socket.emit('game_joined', {
                roomId,
                color: joinResult.color,
                fen: room.fen,
                roomConfig: buildRoomConfig(room)
            });

            if (joinResult.status === 'player') {
                io.to(roomId).emit('player_connected', { color: joinResult.color });
                io.to(roomId).emit('game_start', { fen: room.fen });
                console.log(`User ${socket.id} joined ${roomId} as ${joinResult.color}`);
            } else {
                console.log(`User ${socket.id} joined ${roomId} as spectator`);
            }
        });

        socket.on('make_move', (data = {}) => {
            const roomId = String(data.roomId || '').trim().toUpperCase();
            const room = roomStore.getRoom(roomId);
            if (!room) return;

            roomStore.updateRoomPosition(roomId, {
                fen: data.fen,
                whiteTime: data.whiteTime,
                blackTime: data.blackTime
            });

            socket.to(roomId).emit('opponent_move', {
                move: data.move,
                fen: data.fen,
                whiteTime: data.whiteTime,
                blackTime: data.blackTime
            });
        });

        socket.on('new_game_requested', (data = {}) => {
            const roomId = String(data.roomId || '').trim().toUpperCase();
            const room = roomStore.getRoom(roomId);
            if (!room) return;

            if (room.hostId !== socket.id) {
                socket.emit('action_denied', 'Only the host can start a new game.');
                return;
            }

            const { minutes, increment } = normalizeTimeControls(data.time, data.inc);
            const restartedRoom = roomStore.restartRoom(roomId, { minutes, increment });
            if (!restartedRoom) return;

            io.to(roomId).emit('game_restarted', {
                fen: restartedRoom.fen,
                whiteTime: restartedRoom.whiteTime,
                blackTime: restartedRoom.blackTime,
                increment: restartedRoom.increment,
                players: restartedRoom.players
            });
        });

        socket.on('disconnect', () => {
            console.log('User disconnected:', socket.id);
            const { closedRooms } = roomStore.handleDisconnect(socket.id);
            closedRooms.forEach((roomId) => {
                io.to(roomId).emit('action_denied', 'Host disconnected. Room closed.');
            });
        });
    });
}

module.exports = {
    registerSocketHandlers
};
