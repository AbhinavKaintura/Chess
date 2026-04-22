const axios = require('axios');
const { eloToEngineOptions } = require('./config');
const { analyzeFenWithLocalStockfish, analyzeFensWithLocalStockfish } = require('./localStockfishService');

const CHESS_API_URL = 'https://chess-api.com/v1';
const CHESS_API_TIMEOUT_MS = 20_000;
const MAX_ANALYSIS_PLY = 120;
const MAX_DEPTH = 18;
const MAX_THINKING_TIME_MS = 60000;
const MATE_CP_BASE = 100000;
const API_DAILY_LIMIT_PATTERN = /(HIGH_USAGE|too high daily usage|daily usage)/i;

let forcedLocalEngineDateKey = null;

const QUALITY_SCORE_MAP = Object.freeze({
    brilliant: 100,
    best: 96,
    good: 84,
    inaccuracy: 64,
    mistake: 42,
    blunder: 15,
    unknown: 58
});

const QUALITY_KEYS = Object.freeze([
    'brilliant',
    'best',
    'good',
    'inaccuracy',
    'mistake',
    'blunder',
    'unknown'
]);

function createQualitySummary() {
    return QUALITY_KEYS.reduce((acc, key) => {
        acc[key] = 0;
        return acc;
    }, {});
}

function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}

function roundToOneDecimal(value) {
    if (!Number.isFinite(value)) return null;
    return Math.round(value * 10) / 10;
}

function parseOptionalElo(value) {
    const parsed = Number.parseInt(value, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) return null;
    return parsed;
}

function sanitizePlayerLabel(value, fallback) {
    const text = String(value || '').trim();
    if (!text) return fallback;
    return text.slice(0, 42);
}

function getColorKeyFromTurn(turn) {
    if (turn === 'w') return 'white';
    if (turn === 'b') return 'black';
    return null;
}

function calculateGameRating(summary, moveCount, averageCpl) {
    if (!Number.isFinite(moveCount) || moveCount <= 0) return null;

    let weightedScore = 0;
    for (const key of QUALITY_KEYS) {
        const count = Number(summary?.[key]) || 0;
        weightedScore += count * (QUALITY_SCORE_MAP[key] ?? QUALITY_SCORE_MAP.unknown);
    }

    const baseScore = weightedScore / moveCount;
    const cplPenalty = Number.isFinite(averageCpl)
        ? Math.min(30, averageCpl * 0.06)
        : 0;

    return roundToOneDecimal(clamp(baseScore - cplPenalty, 0, 100));
}

function getTurnFromFen(fen) {
    if (typeof fen !== 'string') return null;
    const parts = fen.trim().split(/\s+/);
    if (parts.length < 2) return null;
    return parts[1] === 'w' || parts[1] === 'b' ? parts[1] : null;
}

function evalToCentipawns(evalPawns, mate) {
    if (typeof mate === 'number' && Number.isFinite(mate)) {
        const distancePenalty = Math.min(Math.abs(mate), 99) * 100;
        const magnitude = MATE_CP_BASE - distancePenalty;
        return mate > 0 ? magnitude : -magnitude;
    }

    if (typeof evalPawns === 'number' && Number.isFinite(evalPawns)) {
        return Math.round(evalPawns * 100);
    }

    return null;
}

function calculateCentipawnLoss({ turn, bestEvalCp, playedEvalCp, isBestMove }) {
    if (isBestMove === true) return 0;
    if (!Number.isFinite(bestEvalCp) || !Number.isFinite(playedEvalCp)) return null;

    let rawLoss;
    if (turn === 'w') {
        rawLoss = bestEvalCp - playedEvalCp;
    } else if (turn === 'b') {
        rawLoss = playedEvalCp - bestEvalCp;
    } else {
        return null;
    }

    return Math.max(0, Math.round(rawLoss));
}

function classifyMoveQuality({ isBestMove, centipawnLoss, mate }) {
    if (isBestMove === true) {
        if (typeof mate === 'number' && Number.isFinite(mate) && Math.abs(mate) <= 3) {
            return 'brilliant';
        }

        return 'best';
    }

    if (!Number.isFinite(centipawnLoss)) return 'unknown';
    if (centipawnLoss <= 20) return 'good';
    if (centipawnLoss <= 60) return 'inaccuracy';
    if (centipawnLoss <= 120) return 'mistake';
    return 'blunder';
}

function parseSquare(square) {
    if (typeof square !== 'string' || !/^[a-h][1-8]$/.test(square)) return null;

    return {
        fileIndex: square.charCodeAt(0) - 97,
        rank: Number.parseInt(square.slice(1), 10)
    };
}

function getPieceAt(boardPlacement, fileIndex, rank) {
    if (!Number.isInteger(fileIndex) || !Number.isInteger(rank)) return null;
    if (fileIndex < 0 || fileIndex > 7 || rank < 1 || rank > 8) return null;

    const rows = String(boardPlacement || '').split('/');
    if (rows.length !== 8) return null;

    const row = rows[8 - rank];
    let currentFile = 0;

    for (const symbol of row) {
        const emptySquares = Number.parseInt(symbol, 10);
        if (Number.isInteger(emptySquares) && emptySquares > 0) {
            currentFile += emptySquares;
            continue;
        }

        if (currentFile === fileIndex) {
            return symbol;
        }

        currentFile += 1;
    }

    return null;
}

function normalizeFenForEngine(fen) {
    if (typeof fen !== 'string') return fen;

    const parts = fen.trim().split(/\s+/);
    if (parts.length < 6) return fen;

    const [boardPlacement, turn, castling, enPassant, halfmove, fullmove] = parts;
    if ((turn !== 'w' && turn !== 'b') || enPassant === '-') {
        return [boardPlacement, turn, castling, enPassant, halfmove, fullmove].join(' ');
    }

    const target = parseSquare(enPassant);
    if (!target) {
        return [boardPlacement, turn, castling, '-', halfmove, fullmove].join(' ');
    }

    const capturingRank = turn === 'w' ? target.rank - 1 : target.rank + 1;
    const pawnCode = turn === 'w' ? 'P' : 'p';

    const leftPawn = getPieceAt(boardPlacement, target.fileIndex - 1, capturingRank);
    const rightPawn = getPieceAt(boardPlacement, target.fileIndex + 1, capturingRank);

    // chess-api rejects pseudo-invalid EP squares where no pawn can actually capture.
    const normalizedEnPassant = leftPawn === pawnCode || rightPawn === pawnCode
        ? enPassant
        : '-';

    return [boardPlacement, turn, castling, normalizedEnPassant, halfmove, fullmove].join(' ');
}

function safeErrorMessage(error) {
    if (axios.isAxiosError(error)) {
        if (error.response?.data?.error) return String(error.response.data.error);
        if (error.response?.statusText) return `${error.response.status} ${error.response.statusText}`;
        if (error.message) return error.message;
    }

    if (error instanceof Error) return error.message;
    return 'Unknown engine error.';
}

function getDateKeyUtc() {
    return new Date().toISOString().slice(0, 10);
}

function shouldForceLocalEngineToday() {
    if (String(process.env.FORCE_LOCAL_STOCKFISH || '').trim() === '1') {
        return true;
    }

    return forcedLocalEngineDateKey === getDateKeyUtc();
}

function markLocalEngineForToday() {
    forcedLocalEngineDateKey = getDateKeyUtc();
}

function isApiDailyLimitError(errorOrMessage) {
    const message = typeof errorOrMessage === 'string'
        ? errorOrMessage
        : safeErrorMessage(errorOrMessage);

    return API_DAILY_LIMIT_PATTERN.test(String(message || ''));
}

function withEngineSource(engineSettings, source, fallbackActivated = false, engineBinary = null) {
    return {
        ...engineSettings,
        source,
        fallbackActivated,
        engineBinary
    };
}

function mapLocalAnalysisToPosition(localResult, fallbackFen) {
    const analysis = localResult?.analysis || {};

    return {
        index: localResult?.index,
        fen: fallbackFen,
        bestMoveLan: analysis.lan || null,
        bestMoveSan: analysis.san,
        eval: analysis.eval,
        depth: analysis.depth,
        winChance: analysis.winChance,
        mate: analysis.mate,
        text: analysis.text,
        error: localResult?.error || null
    };
}

async function analyzePositionsWithLocalEngine({ fens, engineSettings }) {
    const normalizedFens = (Array.isArray(fens) ? fens : []).map((fen) => normalizeFenForEngine(fen));
    const localResult = await analyzeFensWithLocalStockfish({
        fens: normalizedFens,
        elo: engineSettings.elo,
        depth: engineSettings.depth,
        maxThinkingTime: engineSettings.maxThinkingTime
    });

    const positions = (localResult.results || []).map((entry, index) => {
        const fallbackFen = fens[index] || entry.fen;
        return mapLocalAnalysisToPosition(entry, fallbackFen);
    });

    return {
        positions,
        localEngineMeta: localResult.engine
    };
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

function normalizeApiMove(apiResponse) {
    const continuationLan = Array.isArray(apiResponse?.continuationArr)
        ? apiResponse.continuationArr.find((item) => typeof item === 'string' && item.length >= 4)
        : '';
    const lan = apiResponse?.lan || apiResponse?.move || continuationLan || '';
    const lanMove = parseLanMove(lan);

    const from = apiResponse?.from || lanMove.from;
    const to = apiResponse?.to || lanMove.to;
    const promotion = apiResponse?.promotion || lanMove.promotion || null;

    return {
        from,
        to,
        promotion,
        lan: lan || `${from || ''}${to || ''}${promotion || ''}`,
        san: apiResponse?.san || null,
        eval: typeof apiResponse?.eval === 'number' ? apiResponse.eval : null,
        depth: typeof apiResponse?.depth === 'number' ? apiResponse.depth : null,
        winChance: typeof apiResponse?.winChance === 'number' ? apiResponse.winChance : null,
        mate: typeof apiResponse?.mate === 'number' ? apiResponse.mate : null,
        text: apiResponse?.text || null,
        type: apiResponse?.type || null
    };
}

function buildChessApiPayload({ fen, engineSettings, overrides = {} }) {
    const safeEngineSettings = engineSettings || {};

    return {
        fen,
        // Keep a direct Elo hint for chess-api while retaining depth/time mapping.
        elo: safeEngineSettings.elo,
        depth: safeEngineSettings.depth,
        maxThinkingTime: safeEngineSettings.maxThinkingTime,
        variants: safeEngineSettings.variants || 1,
        ...overrides
    };
}

async function callChessApi(payload) {
    const response = await axios.post(CHESS_API_URL, payload, {
        timeout: CHESS_API_TIMEOUT_MS,
        headers: {
            'Content-Type': 'application/json'
        }
    });

    const data = response.data;
    if (data && typeof data === 'object') {
        const apiError = typeof data.error === 'string' ? data.error.trim() : '';
        const responseType = typeof data.type === 'string' ? data.type.trim().toLowerCase() : '';

        if (responseType === 'error' || apiError) {
            throw new Error(apiError || 'Chess API returned an error response.');
        }
    }

    return data;
}

async function getEngineMove({ fen, elo }) {
    const engineSettings = eloToEngineOptions(elo);
    const normalizedFen = normalizeFenForEngine(fen);

    if (shouldForceLocalEngineToday()) {
        const localResult = await analyzeFenWithLocalStockfish({
            fen: normalizedFen,
            elo: engineSettings.elo,
            depth: engineSettings.depth,
            maxThinkingTime: engineSettings.maxThinkingTime
        });

        const move = localResult.analysis;
        if (!move?.from || !move?.to) {
            throw new Error('Local Stockfish did not return a valid move.');
        }

        return {
            move,
            engineSettings: withEngineSource(
                engineSettings,
                'local-stockfish',
                true,
                localResult.engine?.binaryPath || null
            ),
            raw: localResult
        };
    }

    try {
        const response = await callChessApi(
            buildChessApiPayload({
                fen: normalizedFen,
                engineSettings
            })
        );

        let move = normalizeApiMove(response);
        if (!move.from || !move.to) {
            const retryResponse = await callChessApi(
                buildChessApiPayload({
                    fen: normalizedFen,
                    engineSettings,
                    overrides: {
                        depth: Math.min(engineSettings.depth + 2, MAX_DEPTH),
                        maxThinkingTime: Math.min(engineSettings.maxThinkingTime + 20, MAX_THINKING_TIME_MS)
                    }
                })
            );

            move = normalizeApiMove(retryResponse);
            if (!move.from || !move.to) {
                throw new Error('Engine did not return a valid move.');
            }

            return {
                move,
                engineSettings: withEngineSource(engineSettings, 'chess-api'),
                raw: retryResponse
            };
        }

        return {
            move,
            engineSettings: withEngineSource(engineSettings, 'chess-api'),
            raw: response
        };
    } catch (error) {
        if (!isApiDailyLimitError(error)) {
            throw error;
        }

        markLocalEngineForToday();

        const localResult = await analyzeFenWithLocalStockfish({
            fen: normalizedFen,
            elo: engineSettings.elo,
            depth: engineSettings.depth,
            maxThinkingTime: engineSettings.maxThinkingTime
        });

        const move = localResult.analysis;
        if (!move?.from || !move?.to) {
            throw new Error('Local Stockfish did not return a valid move after API limit fallback.');
        }

        return {
            move,
            engineSettings: withEngineSource(
                engineSettings,
                'local-stockfish',
                true,
                localResult.engine?.binaryPath || null
            ),
            raw: localResult
        };
    }
}

async function analyzePosition({ fen, elo }) {
    const engineSettings = eloToEngineOptions(elo);
    const normalizedFen = normalizeFenForEngine(fen);

    if (shouldForceLocalEngineToday()) {
        const localResult = await analyzeFenWithLocalStockfish({
            fen: normalizedFen,
            elo: engineSettings.elo,
            depth: engineSettings.depth,
            maxThinkingTime: engineSettings.maxThinkingTime
        });

        return {
            analysis: localResult.analysis,
            engineSettings: withEngineSource(
                engineSettings,
                'local-stockfish',
                true,
                localResult.engine?.binaryPath || null
            ),
            raw: localResult
        };
    }

    try {
        const response = await callChessApi(
            buildChessApiPayload({
                fen: normalizedFen,
                engineSettings
            })
        );

        return {
            analysis: normalizeApiMove(response),
            engineSettings: withEngineSource(engineSettings, 'chess-api'),
            raw: response
        };
    } catch (error) {
        if (!isApiDailyLimitError(error)) {
            throw error;
        }

        markLocalEngineForToday();
        const localResult = await analyzeFenWithLocalStockfish({
            fen: normalizedFen,
            elo: engineSettings.elo,
            depth: engineSettings.depth,
            maxThinkingTime: engineSettings.maxThinkingTime
        });

        return {
            analysis: localResult.analysis,
            engineSettings: withEngineSource(
                engineSettings,
                'local-stockfish',
                true,
                localResult.engine?.binaryPath || null
            ),
            raw: localResult
        };
    }
}

async function analyzeGame({
    fens,
    elo,
    playedMoves = [],
    playedSans = [],
    whiteElo = null,
    blackElo = null,
    whiteLabel = 'White',
    blackLabel = 'Black'
}) {
    const engineSettings = eloToEngineOptions(elo);
    let resolvedEngineSettings = withEngineSource(engineSettings, 'chess-api');

    const incomingFens = Array.isArray(fens) ? fens : [];
    const safeFenList = incomingFens.slice(0, MAX_ANALYSIS_PLY + 1);
    const moveCount = Math.min(
        MAX_ANALYSIS_PLY,
        Math.max(
            Array.isArray(playedMoves) ? playedMoves.length : 0,
            Array.isArray(playedSans) ? playedSans.length : 0,
            Math.max(safeFenList.length - 1, 0)
        )
    );

    const analyzedPositions = [];

    if (shouldForceLocalEngineToday()) {
        const localBatch = await analyzePositionsWithLocalEngine({
            fens: safeFenList,
            engineSettings
        });

        analyzedPositions.push(...localBatch.positions);
        resolvedEngineSettings = withEngineSource(
            engineSettings,
            'local-stockfish',
            true,
            localBatch.localEngineMeta?.binaryPath || null
        );
    } else {
        for (let index = 0; index < safeFenList.length; index += 1) {
            const fen = safeFenList[index];
            const normalizedFen = normalizeFenForEngine(fen);

            try {
                const response = await callChessApi(
                    buildChessApiPayload({
                        fen: normalizedFen,
                        engineSettings
                    })
                );

                const analysis = normalizeApiMove(response);
                const bestMoveLan = analysis.lan || null;

                analyzedPositions.push({
                    index,
                    fen,
                    bestMoveLan,
                    bestMoveSan: analysis.san,
                    eval: analysis.eval,
                    depth: analysis.depth,
                    winChance: analysis.winChance,
                    mate: analysis.mate,
                    text: analysis.text
                });
            } catch (error) {
                const message = safeErrorMessage(error);
                if (isApiDailyLimitError(message)) {
                    markLocalEngineForToday();

                    const localBatch = await analyzePositionsWithLocalEngine({
                        fens: safeFenList,
                        engineSettings
                    });

                    analyzedPositions.length = 0;
                    analyzedPositions.push(...localBatch.positions);
                    resolvedEngineSettings = withEngineSource(
                        engineSettings,
                        'local-stockfish',
                        true,
                        localBatch.localEngineMeta?.binaryPath || null
                    );
                    break;
                }

                analyzedPositions.push({
                    index,
                    fen,
                    error: message
                });
            }
        }
    }

    const results = [];
    const summary = createQualitySummary();
    const summaryByColor = {
        white: createQualitySummary(),
        black: createQualitySummary()
    };

    const moveCountsByColor = { white: 0, black: 0 };
    const cplTotalsByColor = { white: 0, black: 0 };
    const cplSamplesByColor = { white: 0, black: 0 };

    for (let index = 0; index < moveCount; index += 1) {
        const position = analyzedPositions[index] || {};
        const nextPosition = analyzedPositions[index + 1] || null;
        const fen = safeFenList[index] || position.fen || null;
        const turn = getTurnFromFen(fen);
        const playedMoveLan = playedMoves[index] || null;
        const playedMoveSan = playedSans[index] || null;
        const bestMoveLan = position.bestMoveLan || null;
        const bestMoveSan = position.bestMoveSan || null;

        const baseEvalCp = evalToCentipawns(position.eval, position.mate);
        const playedEvalCp = nextPosition
            ? evalToCentipawns(nextPosition.eval, nextPosition.mate)
            : null;

        const isBestMove = playedMoveLan && bestMoveLan
            ? playedMoveLan === bestMoveLan
            : null;

        const centipawnLoss = calculateCentipawnLoss({
            turn,
            bestEvalCp: baseEvalCp,
            playedEvalCp,
            isBestMove
        });

        const classification = classifyMoveQuality({
            isBestMove,
            centipawnLoss,
            mate: position.mate
        });

        if (summary[classification] === undefined) {
            summary.unknown += 1;
        } else {
            summary[classification] += 1;
        }

        const colorKey = getColorKeyFromTurn(turn);
        if (colorKey) {
            if (summaryByColor[colorKey][classification] === undefined) {
                summaryByColor[colorKey].unknown += 1;
            } else {
                summaryByColor[colorKey][classification] += 1;
            }

            moveCountsByColor[colorKey] += 1;
            if (Number.isFinite(centipawnLoss)) {
                cplTotalsByColor[colorKey] += centipawnLoss;
                cplSamplesByColor[colorKey] += 1;
            }
        }

        results.push({
            ply: index + 1,
            fen,
            turn,
            bestMoveLan,
            bestMoveSan,
            playedMoveLan,
            playedMoveSan,
            isBestMove,
            eval: position.eval ?? null,
            evalCp: baseEvalCp,
            playedEvalCp,
            depth: position.depth ?? null,
            winChance: position.winChance ?? null,
            mate: position.mate ?? null,
            text: position.text ?? null,
            centipawnLoss,
            classification,
            error: position.error || null
        });
    }

    const whiteAverageCpl = cplSamplesByColor.white > 0
        ? roundToOneDecimal(cplTotalsByColor.white / cplSamplesByColor.white)
        : null;
    const blackAverageCpl = cplSamplesByColor.black > 0
        ? roundToOneDecimal(cplTotalsByColor.black / cplSamplesByColor.black)
        : null;

    const normalizedWhiteElo = parseOptionalElo(whiteElo);
    const normalizedBlackElo = parseOptionalElo(blackElo);

    const players = {
        white: {
            color: 'w',
            label: sanitizePlayerLabel(whiteLabel, 'White'),
            elo: normalizedWhiteElo ?? resolvedEngineSettings.elo,
            moveCount: moveCountsByColor.white,
            averageCpl: whiteAverageCpl,
            gameRating: calculateGameRating(
                summaryByColor.white,
                moveCountsByColor.white,
                whiteAverageCpl
            ),
            summary: summaryByColor.white
        },
        black: {
            color: 'b',
            label: sanitizePlayerLabel(blackLabel, 'Black'),
            elo: normalizedBlackElo ?? resolvedEngineSettings.elo,
            moveCount: moveCountsByColor.black,
            averageCpl: blackAverageCpl,
            gameRating: calculateGameRating(
                summaryByColor.black,
                moveCountsByColor.black,
                blackAverageCpl
            ),
            summary: summaryByColor.black
        }
    };

    return {
        total: moveCount,
        truncated: incomingFens.length > safeFenList.length,
        results,
        summary,
        summaryByColor,
        players,
        engineSettings: resolvedEngineSettings
    };
}

module.exports = {
    getEngineMove,
    analyzePosition,
    analyzeGame,
    safeErrorMessage
};
