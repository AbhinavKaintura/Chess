const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const { normalizeEngineElo } = require('./config');

const UCI_INIT_TIMEOUT_MS = 8000;
const UCI_READY_TIMEOUT_MS = 8000;
const UCI_ANALYZE_TIMEOUT_MS = 15000;

const DEFAULT_STOCKFISH_CANDIDATES = [
    process.env.STOCKFISH_PATH,
    'C:/Users/AbhinavKaintura/Downloads/stockfish-windows-x86-64-avx2/stockfish/stockfish-windows-x86-64-avx2.exe',
    'C:/Users/AbhinavKaintura/Downloads/stockfish-windows-x86-64-avx2/stockfish/stockfish-windows-x86-64-avx2',
    path.join(__dirname, '..', 'stockfish', 'stockfish-windows-x86-64-avx2.exe'),
    path.join(__dirname, '..', 'stockfish', 'stockfish.exe')
].filter(Boolean);

function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}

function parseLanMove(lan) {
    if (typeof lan !== 'string' || lan.length < 4) {
        return { from: null, to: null, promotion: null };
    }

    return {
        from: lan.slice(0, 2),
        to: lan.slice(2, 4),
        promotion: lan.length > 4 ? lan.slice(4, 5).toLowerCase() : null
    };
}

function parseTurnFromFen(fen) {
    const parts = String(fen || '').trim().split(/\s+/);
    if (parts.length < 2) return 'w';
    return parts[1] === 'b' ? 'b' : 'w';
}

function parseInfoLine(line) {
    if (typeof line !== 'string' || !line.startsWith('info ')) return null;

    const depthMatch = line.match(/\bdepth\s+(\d+)/);
    const cpMatch = line.match(/\bscore\s+cp\s+(-?\d+)/);
    const mateMatch = line.match(/\bscore\s+mate\s+(-?\d+)/);
    const pvMatch = line.match(/\bpv\s+([a-h][1-8][a-h][1-8][qrbn]?)/i);

    return {
        depth: depthMatch ? Number.parseInt(depthMatch[1], 10) : null,
        cp: cpMatch ? Number.parseInt(cpMatch[1], 10) : null,
        mate: mateMatch ? Number.parseInt(mateMatch[1], 10) : null,
        pvMove: pvMatch ? pvMatch[1].toLowerCase() : null
    };
}

function parseBestMoveLine(line) {
    const match = String(line || '').match(/^bestmove\s+(\S+)/i);
    if (!match) return null;

    const bestMove = String(match[1] || '').toLowerCase();
    if (!bestMove || bestMove === '(none)') {
        return null;
    }

    return bestMove;
}

function toEvalFromWhitePerspective({ cp, mate, fen }) {
    const turn = parseTurnFromFen(fen);
    const perspective = turn === 'b' ? -1 : 1;

    const evalPawns = Number.isFinite(cp)
        ? Math.round(((cp * perspective) / 100) * 100) / 100
        : null;

    const mateIn = Number.isFinite(mate)
        ? mate * perspective
        : null;

    return {
        evalPawns,
        mate: mateIn
    };
}

function resolveStockfishPath() {
    for (const candidate of DEFAULT_STOCKFISH_CANDIDATES) {
        if (!candidate) continue;

        const normalized = path.normalize(candidate);
        if (fs.existsSync(normalized)) {
            return normalized;
        }
    }

    return null;
}

class StockfishSession {
    constructor(binaryPath) {
        this.binaryPath = binaryPath;
        this.proc = null;
        this.stdoutBuffer = '';
        this.subscribers = new Set();
        this.waiters = new Set();
        this.closed = false;
    }

    async start() {
        this.proc = spawn(this.binaryPath, [], {
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true
        });

        this.proc.stdout.setEncoding('utf8');
        this.proc.stderr.setEncoding('utf8');

        this.proc.stdout.on('data', (chunk) => this.handleStdoutChunk(chunk));
        this.proc.stderr.on('data', () => {
            // Keep stderr attached to avoid backpressure; not needed for normal flow.
        });

        this.proc.on('exit', () => {
            this.closed = true;
            this.rejectAllWaiters(new Error('Local Stockfish process exited unexpectedly.'));
        });

        this.proc.on('error', (error) => {
            this.closed = true;
            this.rejectAllWaiters(error);
        });

        this.send('uci');
        await this.waitForLine((line) => line === 'uciok', UCI_INIT_TIMEOUT_MS, 'Stockfish uciok timeout.');
        await this.ensureReady();
    }

    async close() {
        if (!this.proc || this.closed) return;

        try {
            this.send('quit');
        } catch (error) {
            // Ignore shutdown write failures.
        }

        this.closed = true;
    }

    send(command) {
        if (!this.proc || this.closed || !this.proc.stdin.writable) {
            throw new Error('Local Stockfish process is not writable.');
        }

        this.proc.stdin.write(`${command}\n`);
    }

    async ensureReady() {
        this.send('isready');
        await this.waitForLine((line) => line === 'readyok', UCI_READY_TIMEOUT_MS, 'Stockfish readyok timeout.');
    }

    subscribe(callback) {
        this.subscribers.add(callback);
        return () => {
            this.subscribers.delete(callback);
        };
    }

    async waitForLine(predicate, timeoutMs, timeoutMessage) {
        return new Promise((resolve, reject) => {
            if (this.closed) {
                reject(new Error('Local Stockfish process is closed.'));
                return;
            }

            const waiter = {
                predicate,
                resolve,
                reject,
                timer: setTimeout(() => {
                    this.waiters.delete(waiter);
                    reject(new Error(timeoutMessage));
                }, timeoutMs)
            };

            this.waiters.add(waiter);
        });
    }

    rejectAllWaiters(error) {
        for (const waiter of this.waiters) {
            clearTimeout(waiter.timer);
            waiter.reject(error);
        }
        this.waiters.clear();
    }

    dispatchLine(line) {
        for (const waiter of [...this.waiters]) {
            try {
                if (waiter.predicate(line)) {
                    clearTimeout(waiter.timer);
                    this.waiters.delete(waiter);
                    waiter.resolve(line);
                }
            } catch (error) {
                clearTimeout(waiter.timer);
                this.waiters.delete(waiter);
                waiter.reject(error);
            }
        }

        for (const callback of this.subscribers) {
            callback(line);
        }
    }

    handleStdoutChunk(chunk) {
        this.stdoutBuffer += String(chunk || '');

        const lines = this.stdoutBuffer.split(/\r?\n/);
        this.stdoutBuffer = lines.pop() || '';

        lines.forEach((line) => {
            const trimmed = line.trim();
            if (!trimmed) return;
            this.dispatchLine(trimmed);
        });
    }

    async setStrength(elo) {
        const normalizedElo = normalizeEngineElo(elo);

        this.send('setoption name Threads value 1');
        this.send('setoption name Hash value 16');
        this.send('setoption name MultiPV value 1');
        this.send('setoption name UCI_LimitStrength value true');
        this.send(`setoption name UCI_Elo value ${normalizedElo}`);

        await this.ensureReady();
        return normalizedElo;
    }

    async analyzeFen(fen, options = {}) {
        const depth = clamp(Number.parseInt(options.depth, 10) || 10, 2, 22);
        const apiThinkingTime = clamp(Number.parseInt(options.maxThinkingTime, 10) || 100, 20, 2000);

        // API timing defaults are tiny for network calls; local engine needs a slightly larger window.
        const moveTimeMs = clamp(apiThinkingTime * 8, 80, 3000);
        const timeoutMs = moveTimeMs + UCI_ANALYZE_TIMEOUT_MS;

        await this.ensureReady();

        return new Promise((resolve, reject) => {
            let latestDepth = null;
            let latestCp = null;
            let latestMate = null;
            let latestPvMove = null;
            let finished = false;

            const finish = (error, result) => {
                if (finished) return;
                finished = true;
                clearTimeout(timeoutHandle);
                unsubscribe();
                if (error) {
                    reject(error);
                    return;
                }
                resolve(result);
            };

            const unsubscribe = this.subscribe((line) => {
                if (line.startsWith('info ')) {
                    const info = parseInfoLine(line);
                    if (!info) return;

                    if (Number.isFinite(info.depth)) latestDepth = info.depth;
                    if (Number.isFinite(info.cp)) {
                        latestCp = info.cp;
                        latestMate = null;
                    }
                    if (Number.isFinite(info.mate)) {
                        latestMate = info.mate;
                        latestCp = null;
                    }
                    if (info.pvMove) latestPvMove = info.pvMove;
                    return;
                }

                if (!line.startsWith('bestmove ')) return;

                const bestMoveLan = parseBestMoveLine(line) || latestPvMove;
                const move = parseLanMove(bestMoveLan || '');
                const score = toEvalFromWhitePerspective({
                    cp: latestCp,
                    mate: latestMate,
                    fen
                });

                finish(null, {
                    from: move.from,
                    to: move.to,
                    promotion: move.promotion,
                    lan: bestMoveLan || '',
                    san: null,
                    eval: score.evalPawns,
                    depth: Number.isFinite(latestDepth) ? latestDepth : depth,
                    winChance: null,
                    mate: Number.isFinite(score.mate) ? score.mate : null,
                    text: `Local Stockfish (${path.basename(this.binaryPath)})`
                });
            });

            const timeoutHandle = setTimeout(() => {
                try {
                    this.send('stop');
                } catch (error) {
                    // Ignore stop write failures when process already closed.
                }

                finish(new Error('Local Stockfish analysis timed out.'));
            }, timeoutMs);

            try {
                this.send('position fen ' + String(fen || '').trim());
                this.send(`go depth ${depth} movetime ${moveTimeMs}`);
            } catch (error) {
                finish(error);
            }
        });
    }
}

async function withSession(elo, fn) {
    const binaryPath = resolveStockfishPath();
    if (!binaryPath) {
        throw new Error('Local Stockfish executable not found. Set STOCKFISH_PATH to the engine binary path.');
    }

    const session = new StockfishSession(binaryPath);
    await session.start();

    try {
        const normalizedElo = await session.setStrength(elo);
        const result = await fn(session, normalizedElo, binaryPath);
        await session.close();
        return result;
    } catch (error) {
        await session.close();
        throw error;
    }
}

async function analyzeFenWithLocalStockfish({ fen, elo, depth, maxThinkingTime }) {
    return withSession(elo, async (session, normalizedElo, binaryPath) => {
        const analysis = await session.analyzeFen(fen, {
            depth,
            maxThinkingTime
        });

        return {
            analysis,
            engine: {
                elo: normalizedElo,
                binaryPath,
                source: 'local-stockfish'
            }
        };
    });
}

async function analyzeFensWithLocalStockfish({ fens, elo, depth, maxThinkingTime }) {
    const list = Array.isArray(fens) ? fens : [];

    return withSession(elo, async (session, normalizedElo, binaryPath) => {
        const results = [];

        for (let index = 0; index < list.length; index += 1) {
            const fen = list[index];

            try {
                const analysis = await session.analyzeFen(fen, {
                    depth,
                    maxThinkingTime
                });

                results.push({
                    index,
                    fen,
                    analysis
                });
            } catch (error) {
                results.push({
                    index,
                    fen,
                    error: error instanceof Error ? error.message : 'Local Stockfish failed for this position.'
                });
            }
        }

        return {
            results,
            engine: {
                elo: normalizedElo,
                binaryPath,
                source: 'local-stockfish'
            }
        };
    });
}

module.exports = {
    analyzeFenWithLocalStockfish,
    analyzeFensWithLocalStockfish,
    resolveStockfishPath
};