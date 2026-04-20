const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const MODES = Object.freeze({
    NONE: 'none',
    MULTIPLAYER: 'multiplayer',
    SINGLEPLAYER: 'singleplayer'
});

const game = new Chess();
const socket = io();

const ui = {
    board: document.getElementById('board'),
    pgn: document.getElementById('pgn'),
    status: document.getElementById('status'),
    flipBtn: document.getElementById('flipBtn'),
    newGameBtn: document.getElementById('newGameBtn'),
    exitBtn: document.getElementById('exitBtn'),
    timeInput: document.getElementById('timeInput'),
    incInput: document.getElementById('incInput'),
    setupArea: document.getElementById('setup-area'),
    gameArea: document.getElementById('game-area'),

    modeMultiBtn: document.getElementById('modeMultiBtn'),
    modeSingleBtn: document.getElementById('modeSingleBtn'),
    multiplayerPanel: document.getElementById('multiplayer-panel'),
    singlePlayerPanel: document.getElementById('single-player-panel'),

    createRoomBtn: document.getElementById('createRoomBtn'),
    joinRoomBtn: document.getElementById('joinRoomBtn'),
    roomIdInput: document.getElementById('roomIdInput'),
    roomIdDisplay: document.getElementById('room-id-display'),
    currentRoomId: document.getElementById('current-room-id'),
    copyLinkBtn: document.getElementById('copyLinkBtn'),
    hostColorSelect: document.getElementById('hostColorSelect'),

    startSingleBtn: document.getElementById('startSingleBtn'),
    singleColorSelect: document.getElementById('singleColorSelect'),
    engineEloInput: document.getElementById('engineEloInput'),

    analysisEloInput: document.getElementById('analysisEloInput'),
    analyzePositionBtn: document.getElementById('analyzePositionBtn'),
    analyzeGameBtn: document.getElementById('analyzeGameBtn'),
    analyzePgnBtn: document.getElementById('analyzePgnBtn'),
    analysisScoreSummary: document.getElementById('analysisScoreSummary'),
    analysisOutput: document.getElementById('analysisOutput'),
    analysisResultsColumn: document.getElementById('analysis-results-column'),
    analysisResultsOutput: document.getElementById('analysisResultsOutput'),
    pgnInput: document.getElementById('pgnInput'),

    timerWhite: document.getElementById('timer-w'),
    timerBlack: document.getElementById('timer-b'),
    playerTop: document.getElementById('player-top'),
    playerBottom: document.getElementById('player-bottom')
};

const pieceTheme = {
    p: 'https://upload.wikimedia.org/wikipedia/commons/c/c7/Chess_pdt45.svg',
    n: 'https://upload.wikimedia.org/wikipedia/commons/e/ef/Chess_ndt45.svg',
    b: 'https://upload.wikimedia.org/wikipedia/commons/9/98/Chess_bdt45.svg',
    r: 'https://upload.wikimedia.org/wikipedia/commons/f/ff/Chess_rdt45.svg',
    q: 'https://upload.wikimedia.org/wikipedia/commons/4/47/Chess_qdt45.svg',
    k: 'https://upload.wikimedia.org/wikipedia/commons/f/f0/Chess_kdt45.svg',
    P: 'https://upload.wikimedia.org/wikipedia/commons/4/45/Chess_plt45.svg',
    N: 'https://upload.wikimedia.org/wikipedia/commons/7/70/Chess_nlt45.svg',
    B: 'https://upload.wikimedia.org/wikipedia/commons/b/b1/Chess_blt45.svg',
    R: 'https://upload.wikimedia.org/wikipedia/commons/7/72/Chess_rlt45.svg',
    Q: 'https://upload.wikimedia.org/wikipedia/commons/1/15/Chess_qlt45.svg',
    K: 'https://upload.wikimedia.org/wikipedia/commons/4/42/Chess_klt45.svg'
};

const QUALITY_ORDER = Object.freeze([
    'brilliant',
    'best',
    'good',
    'inaccuracy',
    'mistake',
    'blunder',
    'unknown'
]);

const QUALITY_META = Object.freeze({
    brilliant: { label: 'Brilliant', className: 'quality-brilliant' },
    best: { label: 'Best', className: 'quality-best' },
    good: { label: 'Good', className: 'quality-good' },
    inaccuracy: { label: 'Inaccuracy', className: 'quality-inaccuracy' },
    mistake: { label: 'Mistake', className: 'quality-mistake' },
    blunder: { label: 'Blunder', className: 'quality-blunder' },
    unknown: { label: 'Unknown', className: 'quality-unknown' }
});

const QUALITY_SCORE_MAP = Object.freeze({
    brilliant: 100,
    best: 96,
    good: 84,
    inaccuracy: 64,
    mistake: 42,
    blunder: 15,
    unknown: 58
});

let boardOrientation = 'white';
let gameMode = MODES.NONE;
let myColor = 'w';
let engineColor = 'b';
let engineElo = 1200;
let roomId = null;
let isHost = false;
let multiplayerStarted = false;

let selectedSquare = null;
let legalMoves = [];
let dragSource = null;
let ghostElement = null;

let fenTimeline = [game.fen()];
let reviewPlyIndex = null;
let waitingForEngine = false;
let lastHighlightedAnalysisPly = null;

let timerInterval = null;
let whiteTime = 600;
let blackTime = 600;
let increment = 0;
let isTimerRunning = false;
let lastTickTime = 0;

const audioCtx = new (window.AudioContext || window.webkitAudioContext)();

function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}

function normalizeRoomId(value) {
    return String(value || '').trim().toUpperCase();
}

function parseTimeControls() {
    const minsRaw = Number.parseInt(ui.timeInput.value, 10);
    const incRaw = Number.parseInt(ui.incInput.value, 10);

    const mins = Number.isFinite(minsRaw) ? clamp(minsRaw, 1, 180) : 10;
    const inc = Number.isFinite(incRaw) ? clamp(incRaw, 0, 60) : 0;

    ui.timeInput.value = String(mins);
    ui.incInput.value = String(inc);

    return { mins, inc };
}

function parseElo(rawValue) {
    const parsed = Number.parseInt(rawValue, 10);
    return Number.isFinite(parsed) ? clamp(parsed, 600, 2800) : 1200;
}

function parseOptionalElo(rawValue) {
    const parsed = Number.parseInt(rawValue, 10);
    return Number.isFinite(parsed) ? clamp(parsed, 600, 2800) : null;
}

function parsePgnHeaderValue(rawPgn, headerName) {
    const escapedHeader = String(headerName || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!escapedHeader) return '';

    const pattern = new RegExp(`\\[\\s*${escapedHeader}\\s+"([^"]*)"\\s*\\]`, 'i');
    const match = String(rawPgn || '').match(pattern);
    return match ? String(match[1] || '').trim() : '';
}

function buildPlayerIdentityForCurrentGame(analysisElo) {
    if (gameMode === MODES.SINGLEPLAYER) {
        const fallbackEngineElo = Number.isFinite(engineElo) ? engineElo : analysisElo;
        if (myColor === 'w') {
            return {
                whiteLabel: 'You',
                blackLabel: 'Engine',
                whiteElo: analysisElo,
                blackElo: fallbackEngineElo
            };
        }

        return {
            whiteLabel: 'Engine',
            blackLabel: 'You',
            whiteElo: fallbackEngineElo,
            blackElo: analysisElo
        };
    }

    if (gameMode === MODES.MULTIPLAYER) {
        let whiteLabel = 'White';
        let blackLabel = 'Black';

        if (myColor === 'w') {
            whiteLabel = 'You';
            blackLabel = 'Opponent';
        } else if (myColor === 'b') {
            whiteLabel = 'Opponent';
            blackLabel = 'You';
        }

        return {
            whiteLabel,
            blackLabel,
            whiteElo: analysisElo,
            blackElo: analysisElo
        };
    }

    return {
        whiteLabel: 'White',
        blackLabel: 'Black',
        whiteElo: analysisElo,
        blackElo: analysisElo
    };
}

function getAnalysisElo() {
    const elo = parseElo(ui.analysisEloInput.value);
    ui.analysisEloInput.value = String(elo);
    return elo;
}

function inReviewMode() {
    return reviewPlyIndex !== null;
}

function getDisplayGame() {
    if (!inReviewMode()) return game;
    return new Chess(fenTimeline[reviewPlyIndex]);
}

function getDisplayLastMove() {
    if (inReviewMode()) {
        if (reviewPlyIndex <= 0) return null;
        return game.history({ verbose: true })[reviewPlyIndex - 1] || null;
    }

    const history = game.history({ verbose: true });
    return history.length > 0 ? history[history.length - 1] : null;
}

function syncTimelineFromGame() {
    const history = game.history({ verbose: true });
    const snapshots = [new Chess().fen()];
    const replay = new Chess();

    history.forEach((move) => {
        replay.move({ from: move.from, to: move.to, promotion: move.promotion || 'q' });
        snapshots.push(replay.fen());
    });

    fenTimeline = snapshots;
}

function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>'"]/g, (char) => {
        if (char === '&') return '&amp;';
        if (char === '<') return '&lt;';
        if (char === '>') return '&gt;';
        if (char === '"') return '&quot;';
        return '&#39;';
    });
}

function getQualityMeta(classification) {
    return QUALITY_META[classification] || QUALITY_META.unknown;
}

function createEmptySummaryCounts() {
    return QUALITY_ORDER.reduce((acc, key) => {
        acc[key] = 0;
        return acc;
    }, {});
}

function normalizeSummaryCounts(serverSummary, rows) {
    const counts = createEmptySummaryCounts();
    let hasServerSummary = false;

    if (serverSummary && typeof serverSummary === 'object') {
        QUALITY_ORDER.forEach((key) => {
            const numericValue = Number(serverSummary[key]);
            if (Number.isFinite(numericValue)) {
                counts[key] = Math.max(0, Math.round(numericValue));
                hasServerSummary = true;
            }
        });
    }

    if (hasServerSummary) return counts;

    (rows || []).forEach((row) => {
        const key = QUALITY_ORDER.includes(row.classification) ? row.classification : 'unknown';
        counts[key] += 1;
    });

    return counts;
}

function createEmptySummaryByColor() {
    return {
        white: createEmptySummaryCounts(),
        black: createEmptySummaryCounts()
    };
}

function normalizeSummaryByColor(serverSummaryByColor, rows) {
    const fallbackSummaryByColor = createEmptySummaryByColor();

    (rows || []).forEach((row) => {
        const colorKey = row.turn === 'b' ? 'black' : 'white';
        const qualityKey = QUALITY_ORDER.includes(row.classification) ? row.classification : 'unknown';
        fallbackSummaryByColor[colorKey][qualityKey] += 1;
    });

    const whiteSummary = normalizeSummaryCounts(serverSummaryByColor?.white, []);
    const blackSummary = normalizeSummaryCounts(serverSummaryByColor?.black, []);

    const whiteTotal = QUALITY_ORDER.reduce((sum, key) => sum + whiteSummary[key], 0);
    const blackTotal = QUALITY_ORDER.reduce((sum, key) => sum + blackSummary[key], 0);

    const hasServerSummary = whiteTotal > 0 || blackTotal > 0;
    if (hasServerSummary) {
        return {
            white: whiteSummary,
            black: blackSummary
        };
    }

    return fallbackSummaryByColor;
}

function roundToOneDecimal(value) {
    if (!Number.isFinite(value)) return null;
    return Math.round(value * 10) / 10;
}

function estimateGameRating(summary, moveCount, averageCpl) {
    if (!Number.isFinite(moveCount) || moveCount <= 0) return null;

    let weightedScore = 0;
    QUALITY_ORDER.forEach((key) => {
        const count = Number(summary[key]) || 0;
        weightedScore += count * (QUALITY_SCORE_MAP[key] ?? QUALITY_SCORE_MAP.unknown);
    });

    const baseScore = weightedScore / moveCount;
    const cplPenalty = Number.isFinite(averageCpl)
        ? Math.min(30, averageCpl * 0.06)
        : 0;

    return roundToOneDecimal(clamp(baseScore - cplPenalty, 0, 100));
}

function formatGameRating(value) {
    if (!Number.isFinite(value)) return '-';
    return `${Number(value).toFixed(1)}/100`;
}

function formatElo(value) {
    const numeric = Number.parseInt(value, 10);
    if (!Number.isFinite(numeric) || numeric <= 0) return '-';
    return String(numeric);
}

function normalizePlayerPanelData(playerData, fallbackData) {
    const fallbackSummary = fallbackData?.summary || createEmptySummaryCounts();
    const summarySource = playerData?.summary || fallbackSummary;
    const summary = normalizeSummaryCounts(summarySource, []);
    const moveCountFromSummary = QUALITY_ORDER.reduce((sum, key) => sum + summary[key], 0);

    const rawMoveCount = Number(playerData?.moveCount);
    const moveCount = Number.isFinite(rawMoveCount)
        ? Math.max(0, Math.round(rawMoveCount))
        : moveCountFromSummary;

    const rawAverageCpl = Number(playerData?.averageCpl);
    const fallbackAverageCpl = Number(fallbackData?.averageCpl);
    const averageCpl = Number.isFinite(rawAverageCpl)
        ? rawAverageCpl
        : (Number.isFinite(fallbackAverageCpl) ? fallbackAverageCpl : null);

    const rawGameRating = Number(playerData?.gameRating);
    const fallbackGameRating = Number(fallbackData?.gameRating);
    const estimatedGameRating = estimateGameRating(summary, moveCount, averageCpl);
    const gameRating = Number.isFinite(rawGameRating)
        ? roundToOneDecimal(rawGameRating)
        : (Number.isFinite(fallbackGameRating)
            ? roundToOneDecimal(fallbackGameRating)
            : estimatedGameRating);

    const rawElo = Number.parseInt(playerData?.elo, 10);
    const fallbackElo = Number.parseInt(fallbackData?.elo, 10);
    const elo = Number.isFinite(rawElo) && rawElo > 0
        ? rawElo
        : (Number.isFinite(fallbackElo) && fallbackElo > 0 ? fallbackElo : null);

    const label = String(playerData?.label || fallbackData?.label || fallbackData?.defaultLabel || '').trim()
        || fallbackData?.defaultLabel
        || 'Player';

    return {
        summary,
        moveCount,
        averageCpl: Number.isFinite(averageCpl) ? roundToOneDecimal(averageCpl) : null,
        gameRating,
        elo,
        label
    };
}

function setGameAnalysisLayout(enabled) {
    const active = Boolean(enabled);
    ui.gameArea.classList.toggle('with-analysis-results', active);
    if (ui.analysisResultsColumn) {
        ui.analysisResultsColumn.style.display = active ? 'block' : 'none';
    }
}

function setAnalysisResultsMessage(message, tone = 'neutral') {
    if (!ui.analysisResultsOutput) return;
    const toneClass = tone === 'error' ? 'error' : '';
    ui.analysisResultsOutput.innerHTML = `<div class="analysis-message ${toneClass}">${escapeHtml(message)}</div>`;
}

function resetAnalysisPanels() {
    if (ui.analysisScoreSummary) {
        ui.analysisScoreSummary.innerHTML = '<div class="analysis-message">No game score yet. Run game analysis to fill this section.</div>';
    }

    setAnalysisResultsMessage('Run "Analyze Played Game" to see detailed move analysis table.');
    setGameAnalysisLayout(false);
    lastHighlightedAnalysisPly = null;
}

function getDisplayedPlyForAnalysisHighlight() {
    const historyLength = game.history({ verbose: true }).length;

    if (reviewPlyIndex === null) {
        return historyLength > 0 ? historyLength : null;
    }

    if (!Number.isInteger(reviewPlyIndex) || reviewPlyIndex <= 0) {
        return null;
    }

    return reviewPlyIndex;
}

function syncActiveAnalysisMoveHighlight(shouldScroll = false) {
    const moveRows = document.querySelectorAll(
        '#analysisOutput .analysis-move-row[data-ply], #analysisResultsOutput .analysis-move-row[data-ply], #analysisResultsOutput .analysis-ply-cell[data-ply]'
    );
    const chartBars = document.querySelectorAll(
        '#analysisOutput .analysis-chart-bar[data-ply], #analysisResultsOutput .analysis-chart-bar[data-ply]'
    );

    if (moveRows.length === 0 && chartBars.length === 0) {
        lastHighlightedAnalysisPly = null;
        return;
    }

    moveRows.forEach((rowElement) => rowElement.classList.remove('active'));
    chartBars.forEach((barElement) => barElement.classList.remove('active'));

    const activePly = getDisplayedPlyForAnalysisHighlight();
    if (!Number.isInteger(activePly)) {
        lastHighlightedAnalysisPly = null;
        return;
    }

    const activeRow = document.querySelector(
        `#analysisResultsOutput .analysis-ply-cell[data-ply="${activePly}"], #analysisResultsOutput .analysis-move-row[data-ply="${activePly}"], #analysisOutput .analysis-move-row[data-ply="${activePly}"]`
    );
    const activeBar = document.querySelector(
        `#analysisResultsOutput .analysis-chart-bar[data-ply="${activePly}"], #analysisOutput .analysis-chart-bar[data-ply="${activePly}"]`
    );

    if (activeRow) {
        activeRow.classList.add('active');
        if (shouldScroll && lastHighlightedAnalysisPly !== activePly) {
            activeRow.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
    }

    if (activeBar) {
        activeBar.classList.add('active');
    }

    lastHighlightedAnalysisPly = activePly;
}

function jumpToAnalyzedPly(rawPly) {
    const ply = Number.parseInt(rawPly, 10);
    if (!Number.isFinite(ply)) return;

    const maxIndex = fenTimeline.length - 1;
    if (maxIndex < 1) return;

    reviewPlyIndex = clamp(ply, 0, maxIndex);
    selectedSquare = null;
    legalMoves = [];

    renderBoard();
    updateStatus();
    updateSidebarHighlight();
    syncActiveAnalysisMoveHighlight(true);
}

function formatTurnLabel(turn) {
    if (turn === 'w') return 'White';
    if (turn === 'b') return 'Black';
    return '-';
}

function formatEvalDisplay(evalValue, mate) {
    if (typeof mate === 'number' && Number.isFinite(mate)) {
        return `M${mate}`;
    }

    return formatEvalValue(evalValue);
}

function renderAnalysisMessage(message, tone = 'neutral') {
    const toneClass = tone === 'error' ? 'error' : '';
    ui.analysisOutput.innerHTML = `<div class="analysis-message ${toneClass}">${escapeHtml(message)}</div>`;
    lastHighlightedAnalysisPly = null;
}

function setAnalysisOutput(text) {
    renderAnalysisMessage(text);
}

function renderPositionAnalysis(data) {
    const analysis = data.analysis || {};
    const bestMoveText = analysis.san
        || analysis.lan
        || (analysis.from && analysis.to ? `${analysis.from}${analysis.to}` : '-');

    const engineSettings = data.engineSettings || {};
    const sourceLabel = engineSettings.source === 'local-stockfish'
        ? 'Local Stockfish'
        : 'Chess API';

    ui.analysisOutput.innerHTML = `
        <div class="analysis-position-card">
            <div class="analysis-position-top">
                <span class="analysis-badge quality-best">Best Move</span>
                <strong>${escapeHtml(bestMoveText)}</strong>
            </div>
            <div class="analysis-position-grid">
                <div class="analysis-stat-box">
                    <span>Eval</span>
                    <strong>${escapeHtml(formatEvalDisplay(analysis.eval, analysis.mate))}</strong>
                </div>
                <div class="analysis-stat-box">
                    <span>Depth</span>
                    <strong>${escapeHtml(analysis.depth ?? '-')}</strong>
                </div>
                <div class="analysis-stat-box">
                    <span>Win Chance</span>
                    <strong>${escapeHtml(typeof analysis.winChance === 'number' ? `${analysis.winChance.toFixed(2)}%` : '-')}</strong>
                </div>
                <div class="analysis-stat-box">
                    <span>Engine</span>
                    <strong>${escapeHtml(engineSettings.elo ? `Elo ${engineSettings.elo}` : '-')}</strong>
                </div>
            </div>
            <div class="analysis-note">
                ${escapeHtml(`Source: ${sourceLabel} | Depth ${engineSettings.depth ?? '-'} | Max thinking ${engineSettings.maxThinkingTime ?? '-'} ms`)}
            </div>
            ${analysis.text ? `<div class="analysis-note">${escapeHtml(analysis.text)}</div>` : ''}
        </div>
    `;
    lastHighlightedAnalysisPly = null;
}

function renderGameAnalysis(data) {
    const rows = Array.isArray(data.results) ? data.results : [];
    if (!rows.length) {
        renderAnalysisMessage('No move analysis data available for this game.', 'error');
        setGameAnalysisLayout(true);
        setAnalysisResultsMessage('No move analysis data available for this game.', 'error');
        return;
    }

    setGameAnalysisLayout(true);

    const engineSettings = data.engineSettings || {};
    const summary = normalizeSummaryCounts(data.summary, rows);
    const summaryByColor = normalizeSummaryByColor(data.summaryByColor, rows);

    const averageCplFallback = { white: null, black: null };
    ['white', 'black'].forEach((colorKey) => {
        const targetTurn = colorKey === 'white' ? 'w' : 'b';
        const cplValues = rows
            .filter((row) => row.turn === targetTurn && Number.isFinite(row.centipawnLoss))
            .map((row) => Number(row.centipawnLoss));

        if (cplValues.length > 0) {
            const total = cplValues.reduce((acc, value) => acc + value, 0);
            averageCplFallback[colorKey] = roundToOneDecimal(total / cplValues.length);
        }
    });

    const defaultElo = Number.parseInt(engineSettings.elo, 10);

    const players = {
        white: normalizePlayerPanelData(data.players?.white, {
            defaultLabel: 'White',
            label: 'White',
            elo: Number.isFinite(defaultElo) ? defaultElo : null,
            summary: summaryByColor.white,
            averageCpl: averageCplFallback.white
        }),
        black: normalizePlayerPanelData(data.players?.black, {
            defaultLabel: 'Black',
            label: 'Black',
            elo: Number.isFinite(defaultElo) ? defaultElo : null,
            summary: summaryByColor.black,
            averageCpl: averageCplFallback.black
        })
    };

    const analyzedCount = Number.isFinite(data.total) ? data.total : rows.length;
    const sourceLabel = engineSettings.source === 'local-stockfish'
        ? 'Local Stockfish'
        : 'Chess API';

    const renderScoreCard = (colorKey, playerData) => {
        const colorLabel = colorKey === 'white' ? 'White' : 'Black';
        const title = playerData.label.toLowerCase() === colorLabel.toLowerCase()
            ? colorLabel
            : `${colorLabel} - ${playerData.label}`;
        const criticalCount = Number(playerData.summary.mistake || 0) + Number(playerData.summary.blunder || 0);

        return `
            <div class="analysis-score-card ${colorKey}">
                <h4>${escapeHtml(title)}</h4>
                <strong>${escapeHtml(formatGameRating(playerData.gameRating))}</strong>
                <span>Avg CPL: ${escapeHtml(Number.isFinite(playerData.averageCpl) ? playerData.averageCpl : '-')} | Mistake+Blunder: ${escapeHtml(criticalCount)}</span>
                <span>Moves: ${escapeHtml(playerData.moveCount)} | Elo: ${escapeHtml(formatElo(playerData.elo))}</span>
            </div>
        `;
    };

    ui.analysisScoreSummary.innerHTML = `
        <div class="analysis-score-meta">${escapeHtml(`Analyzed ${analyzedCount} plies | ${sourceLabel} | Depth ${engineSettings.depth ?? '-'} | ${engineSettings.maxThinkingTime ?? '-'} ms`)}</div>
        <div class="analysis-score-grid">
            ${renderScoreCard('white', players.white)}
            ${renderScoreCard('black', players.black)}
        </div>
    `;

    ui.analysisOutput.innerHTML = '<div class="analysis-message">Game analysis ready. Move table is shown beside the board.</div>';

    const renderTableCell = (row) => {
        if (!row) {
            return '<div class="analysis-ply-empty"></div>';
        }

        const meta = getQualityMeta(row.classification);
        const played = row.playedMoveSan || row.playedMoveLan || '-';
        const best = row.bestMoveSan || row.bestMoveLan || '-';
        const cpl = Number.isFinite(row.centipawnLoss) ? row.centipawnLoss : '-';
        const turnClass = row.turn === 'b' ? 'analysis-turn-black' : 'analysis-turn-white';

        let rowNote = 'No direct comparison available.';
        if (row.error) {
            rowNote = `API issue: ${row.error}`;
        } else if (row.isBestMove === true) {
            rowNote = 'Matched best move.';
        } else if (row.isBestMove === false) {
            rowNote = 'Different from best move.';
        }

        return `
            <button type="button" class="analysis-ply-cell ${meta.className} ${turnClass}" data-ply="${escapeHtml(row.ply)}">
                <div class="analysis-ply-cell-top">
                    <span>#${escapeHtml(row.ply)} ${escapeHtml(formatTurnLabel(row.turn))}</span>
                    <span class="analysis-badge ${meta.className}">${escapeHtml(meta.label)}</span>
                </div>
                <div class="analysis-ply-cell-main">
                    Played <strong>${escapeHtml(played)}</strong> | Best <strong>${escapeHtml(best)}</strong>
                </div>
                <div class="analysis-ply-cell-sub">
                    CPL: ${escapeHtml(cpl)} | Eval: ${escapeHtml(formatEvalDisplay(row.eval, row.mate))}
                </div>
                <div class="analysis-ply-cell-sub">${escapeHtml(rowNote)}</div>
            </button>
        `;
    };

    const pairedMoves = new Map();
    rows.forEach((row) => {
        const moveNumber = Math.max(1, Math.ceil((Number(row.ply) || 1) / 2));
        const existing = pairedMoves.get(moveNumber) || {
            moveNumber,
            white: null,
            black: null
        };

        if (row.turn === 'b') {
            existing.black = row;
        } else {
            existing.white = row;
        }

        pairedMoves.set(moveNumber, existing);
    });

    const moveTableRowsHtml = Array.from(pairedMoves.values())
        .sort((a, b) => a.moveNumber - b.moveNumber)
        .map((entry) => {
            return `
                <tr>
                    <td class="analysis-move-number">${escapeHtml(entry.moveNumber)}</td>
                    <td>${renderTableCell(entry.white)}</td>
                    <td>${renderTableCell(entry.black)}</td>
                </tr>
            `;
        }).join('');

    const maxCpl = rows.reduce((maxValue, row) => {
        if (!Number.isFinite(row.centipawnLoss)) return maxValue;
        return Math.max(maxValue, row.centipawnLoss);
    }, 40);
    const chartScale = Math.max(80, Math.min(400, maxCpl));

    const chartBarsHtml = rows.map((row) => {
        const meta = getQualityMeta(row.classification);
        const cpl = Number.isFinite(row.centipawnLoss) ? row.centipawnLoss : 0;
        const cappedCpl = Math.min(cpl, chartScale);
        const height = Math.max(12, Math.round((cappedCpl / chartScale) * 90));
        const turnClass = row.turn === 'b' ? 'analysis-chart-bar-black' : 'analysis-chart-bar-white';
        const played = row.playedMoveSan || row.playedMoveLan || '-';
        const tooltip = `#${row.ply} ${formatTurnLabel(row.turn)} | ${played} | CPL ${Number.isFinite(row.centipawnLoss) ? row.centipawnLoss : '-'}`;

        return `
            <button
                type="button"
                class="analysis-chart-bar ${meta.className} ${turnClass}"
                data-ply="${escapeHtml(row.ply)}"
                style="height:${height}px"
                title="${escapeHtml(tooltip)}"
            ></button>
        `;
    }).join('');

    const overallText = `Overall best: ${summary.best + summary.brilliant} | Good: ${summary.good} | Mistakes/Blunders: ${summary.mistake + summary.blunder}`;

    ui.analysisResultsOutput.innerHTML = `
        <div class="analysis-game-view">
            <div class="analysis-note">${escapeHtml(overallText)}</div>
            <div class="analysis-chart-wrap">
                <div class="analysis-chart-header">
                    <span>Move Chart</span>
                    <small>Bar height shows centipawn loss (CPL). Click a bar to jump to that ply.</small>
                </div>
                <div class="analysis-move-chart">${chartBarsHtml}</div>
            </div>
            <div class="analysis-move-table-wrap">
                <table class="analysis-move-table">
                    <thead>
                        <tr>
                            <th class="analysis-move-number">#</th>
                            <th>White</th>
                            <th>Black</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${moveTableRowsHtml}
                    </tbody>
                </table>
            </div>
            ${data.truncated ? `<div class="analysis-note">${escapeHtml('Analysis truncated to first 120 plies.')}</div>` : ''}
        </div>
    `;

    ui.analysisResultsOutput.querySelectorAll('.analysis-ply-cell[data-ply], .analysis-chart-bar[data-ply]').forEach((element) => {
        element.addEventListener('click', () => {
            jumpToAnalyzedPly(element.dataset.ply);
        });
    });

    syncActiveAnalysisMoveHighlight(true);
}

async function postJson(url, payload) {
    const response = await fetch(url, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json'
        },
        body: JSON.stringify(payload)
    });

    const responseData = await response.json();
    if (!response.ok || responseData.ok === false) {
        throw new Error(responseData.error || `Request failed with ${response.status}`);
    }

    return responseData;
}

function enterGameView() {
    ui.setupArea.style.display = 'none';
    ui.gameArea.style.display = 'grid';
}

function setMode(mode) {
    const useSingle = mode === MODES.SINGLEPLAYER;

    ui.multiplayerPanel.style.display = useSingle ? 'none' : 'block';
    ui.singlePlayerPanel.style.display = useSingle ? 'block' : 'none';

    ui.modeMultiBtn.classList.toggle('active', !useSingle);
    ui.modeSingleBtn.classList.toggle('active', useSingle);

    if (gameMode === MODES.NONE) {
        ui.status.innerText = useSingle
            ? 'Configure engine strength and start your game.'
            : 'Create a room or join an existing room.';
    }
}

function updatePlayerLabels() {
    const topLabel = ui.playerTop.querySelector('.player-info span');
    const bottomLabel = ui.playerBottom.querySelector('.player-info span');

    if (gameMode === MODES.SINGLEPLAYER) {
        topLabel.innerText = myColor === 'b' ? 'You (Black)' : `Engine (${engineElo})`;
        bottomLabel.innerText = myColor === 'w' ? 'You (White)' : `Engine (${engineElo})`;
        return;
    }

    if (gameMode === MODES.MULTIPLAYER) {
        if (myColor === 'spectator') {
            topLabel.innerText = 'Black';
            bottomLabel.innerText = 'White';
            return;
        }

        topLabel.innerText = myColor === 'b' ? 'You (Black)' : 'Opponent (Black)';
        bottomLabel.innerText = myColor === 'w' ? 'You (White)' : 'Opponent (White)';
        return;
    }

    topLabel.innerText = 'Black';
    bottomLabel.innerText = 'White';
}

function resetClientStateForNewGame() {
    selectedSquare = null;
    legalMoves = [];
    reviewPlyIndex = null;
    waitingForEngine = false;
    fenTimeline = [game.fen()];
    resetAnalysisPanels();
}

function initGame(options = {}) {
    const { fromServerConfig = false, autoStartClock = false } = options;

    game.reset();
    resetClientStateForNewGame();

    if (!fromServerConfig) {
        const { mins, inc } = parseTimeControls();
        increment = inc;
        whiteTime = mins * 60;
        blackTime = mins * 60;
    }

    stopTimer();

    ui.board.style.pointerEvents = 'auto';
    renderBoard();
    updateStatus();
    updateTimersDisplay();
    updateSidebarHighlight();
    updatePlayerLabels();

    if (autoStartClock) {
        startTimer();
    }
}

function playSound(type) {
    if (audioCtx.state === 'suspended') {
        audioCtx.resume();
    }

    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);

    if (type === 'move') {
        osc.frequency.setValueAtTime(760, audioCtx.currentTime);
        gain.gain.setValueAtTime(0.08, audioCtx.currentTime);
        osc.start();
        osc.stop(audioCtx.currentTime + 0.1);
        return;
    }

    if (type === 'capture') {
        osc.frequency.setValueAtTime(1220, audioCtx.currentTime);
        gain.gain.setValueAtTime(0.1, audioCtx.currentTime);
        osc.type = 'triangle';
        osc.start();
        osc.stop(audioCtx.currentTime + 0.14);
        return;
    }

    if (type === 'end') {
        osc.frequency.setValueAtTime(380, audioCtx.currentTime);
        gain.gain.setValueAtTime(0.16, audioCtx.currentTime);
        osc.start();
        gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.8);
        osc.stop(audioCtx.currentTime + 0.8);
    }
}

function startTimer() {
    if (isTimerRunning) return;

    isTimerRunning = true;
    lastTickTime = Date.now();

    timerInterval = setInterval(() => {
        if (game.game_over()) {
            stopTimer();
            return;
        }

        const now = Date.now();
        const elapsedSeconds = (now - lastTickTime) / 1000;
        lastTickTime = now;

        if (game.turn() === 'w') {
            whiteTime -= elapsedSeconds;
            if (whiteTime <= 0) {
                whiteTime = 0;
                handleTimeout('White');
            }
        } else {
            blackTime -= elapsedSeconds;
            if (blackTime <= 0) {
                blackTime = 0;
                handleTimeout('Black');
            }
        }

        updateTimersDisplay();
    }, 100);
}

function stopTimer() {
    if (timerInterval) {
        clearInterval(timerInterval);
        timerInterval = null;
    }

    isTimerRunning = false;
}

function handleTimeout(colorName) {
    stopTimer();
    updateTimersDisplay();
    ui.status.innerText = `Game over: ${colorName} ran out of time.`;
    ui.board.style.pointerEvents = 'none';
    playSound('end');
}

function applyIncrementForTurn(turnBeforeMove) {
    if (turnBeforeMove === 'w') {
        whiteTime += increment;
    } else {
        blackTime += increment;
    }
}

function formatTimer(totalSeconds) {
    const safeSeconds = Math.max(0, Math.floor(totalSeconds));
    const minutes = Math.floor(safeSeconds / 60);
    const seconds = safeSeconds % 60;
    return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function updateTimersDisplay() {
    ui.timerWhite.innerText = formatTimer(whiteTime);
    ui.timerBlack.innerText = formatTimer(blackTime);

    ui.timerWhite.classList.toggle('low', whiteTime < 30);
    ui.timerBlack.classList.toggle('low', blackTime < 30);
}

function updateSidebarHighlight() {
    ui.playerTop.classList.toggle('active', game.turn() === 'b');
    ui.playerBottom.classList.toggle('active', game.turn() === 'w');
}

function renderBoard() {
    ui.board.innerHTML = '';

    const displayGame = getDisplayGame();
    const board = displayGame.board();
    const isFlipped = boardOrientation === 'black';
    const lastMove = getDisplayLastMove();

    for (let r = 0; r < 8; r += 1) {
        for (let c = 0; c < 8; c += 1) {
            const row = isFlipped ? 7 - r : r;
            const col = isFlipped ? 7 - c : c;

            const squareName = `${String.fromCharCode('a'.charCodeAt(0) + col)}${8 - row}`;

            const squareDiv = document.createElement('div');
            squareDiv.className = `square ${(r + c) % 2 === 0 ? 'light' : 'dark'}`;
            squareDiv.dataset.square = squareName;
            squareDiv.addEventListener('mousedown', (event) => handleSquareClick(event, squareName));

            if (selectedSquare === squareName) {
                squareDiv.classList.add('selected');
            }

            if (legalMoves.includes(squareName)) {
                squareDiv.classList.add('target');
                if (displayGame.get(squareName)) {
                    squareDiv.classList.add('has-piece');
                }
            }

            if (lastMove && (lastMove.from === squareName || lastMove.to === squareName)) {
                squareDiv.classList.add('last-move');
            }

            const piece = board[row][col];
            if (piece) {
                const pieceDiv = document.createElement('div');
                pieceDiv.className = 'piece';
                const pieceCode = piece.color === 'w' ? piece.type.toUpperCase() : piece.type;
                pieceDiv.style.backgroundImage = `url(${pieceTheme[pieceCode]})`;
                pieceDiv.draggable = false;
                squareDiv.appendChild(pieceDiv);
            }

            ui.board.appendChild(squareDiv);
        }
    }

    ui.board.classList.toggle('busy', waitingForEngine);
    updateCoordinates();
    syncActiveAnalysisMoveHighlight();
}

function canCurrentUserMove() {
    if (gameMode === MODES.MULTIPLAYER) {
        if (!multiplayerStarted) return false;
        if (myColor === 'spectator') return false;
        return game.turn() === myColor;
    }

    if (gameMode === MODES.SINGLEPLAYER) {
        if (waitingForEngine) return false;
        return game.turn() === myColor;
    }

    return false;
}

function handleSquareClick(event, square) {
    if (inReviewMode()) {
        ui.status.innerText = `Review mode: move ${reviewPlyIndex}/${fenTimeline.length - 1}. Use Right Arrow to return live.`;
        return;
    }

    if (!canCurrentUserMove()) return;
    if (game.game_over() || whiteTime <= 0 || blackTime <= 0) return;

    if (selectedSquare && legalMoves.includes(square)) {
        makeMove(selectedSquare, square);
        return;
    }

    const piece = game.get(square);
    if (piece && piece.color === game.turn()) {
        selectedSquare = square;
        legalMoves = game.moves({ square, verbose: true }).map((move) => move.to);
        renderBoard();
        initDrag(event, square);
        return;
    }

    selectedSquare = null;
    legalMoves = [];
    renderBoard();
}

function initDrag(event, square) {
    if (!canCurrentUserMove()) return;

    event.preventDefault();
    dragSource = square;

    const piece = game.get(square);
    if (!piece) return;

    ghostElement = document.createElement('div');
    ghostElement.className = 'drag-ghost';
    const pieceCode = piece.color === 'w' ? piece.type.toUpperCase() : piece.type;
    ghostElement.style.backgroundImage = `url(${pieceTheme[pieceCode]})`;
    document.body.appendChild(ghostElement);

    moveGhost(event.pageX, event.pageY);

    const sourcePiece = document.querySelector(`[data-square="${square}"] .piece`);
    if (sourcePiece) {
        sourcePiece.classList.add('dragging');
    }
}

function moveGhost(x, y) {
    if (!ghostElement) return;
    ghostElement.style.left = `${x}px`;
    ghostElement.style.top = `${y}px`;
}

function handleDragMove(event) {
    if (!ghostElement) return;
    moveGhost(event.pageX, event.pageY);
}

function handleDragEnd(event) {
    if (!ghostElement) return;

    const targetElement = document.elementFromPoint(event.clientX, event.clientY);
    const squareElement = targetElement ? targetElement.closest('.square') : null;

    if (squareElement) {
        const targetSquare = squareElement.dataset.square;
        if (targetSquare && targetSquare !== dragSource && legalMoves.includes(targetSquare)) {
            makeMove(dragSource, targetSquare);
        } else {
            renderBoard();
        }
    } else {
        renderBoard();
    }

    ghostElement.remove();
    ghostElement = null;
    dragSource = null;
}

function makeMove(from, to) {
    if (inReviewMode() || !canCurrentUserMove()) return;

    const turnBeforeMove = game.turn();
    const isCapture = game.get(to) !== null;

    try {
        const move = game.move({ from, to, promotion: 'q' });
        if (!move) return;

        reviewPlyIndex = null;
        syncTimelineFromGame();

        if (game.in_checkmate() || game.in_draw()) {
            playSound('end');
            stopTimer();
        } else if (isCapture) {
            playSound('capture');
        } else {
            playSound('move');
        }

        applyIncrementForTurn(turnBeforeMove);

        if (gameMode === MODES.MULTIPLAYER && roomId) {
            socket.emit('make_move', {
                roomId,
                move: { from, to, promotion: 'q' },
                fen: game.fen(),
                whiteTime,
                blackTime
            });
        }

        startTimer();

        selectedSquare = null;
        legalMoves = [];

        renderBoard();
        updateStatus();
        updateTimersDisplay();
        updateSidebarHighlight();

        if (gameMode === MODES.SINGLEPLAYER && !game.game_over()) {
            requestEngineMoveIfNeeded();
        }
    } catch (error) {
        console.error('Move failed:', error);
    }
}

async function requestEngineMoveIfNeeded() {
    if (gameMode !== MODES.SINGLEPLAYER) return;
    if (waitingForEngine) return;
    if (game.game_over() || whiteTime <= 0 || blackTime <= 0) return;
    if (game.turn() !== engineColor) return;

    waitingForEngine = true;
    selectedSquare = null;
    legalMoves = [];
    renderBoard();
    updateStatus();

    try {
        const response = await postJson('/api/engine/move', {
            fen: game.fen(),
            elo: engineElo
        });

        const bestMove = response.move;
        if (!bestMove || !bestMove.from || !bestMove.to) {
            throw new Error('Engine did not return a legal move.');
        }

        const turnBeforeMove = game.turn();
        const isCapture = game.get(bestMove.to) !== null;

        const appliedMove = game.move({
            from: bestMove.from,
            to: bestMove.to,
            promotion: bestMove.promotion || 'q'
        });

        if (!appliedMove) {
            throw new Error('Engine move could not be applied to the board.');
        }

        applyIncrementForTurn(turnBeforeMove);
        syncTimelineFromGame();

        if (game.in_checkmate() || game.in_draw()) {
            playSound('end');
            stopTimer();
        } else if (isCapture) {
            playSound('capture');
        } else {
            playSound('move');
        }

        startTimer();
    } catch (error) {
        console.error('Engine move error:', error);
        ui.status.innerText = `Engine move failed: ${error.message}`;
    } finally {
        waitingForEngine = false;
        renderBoard();
        updateStatus();
        updateTimersDisplay();
        updateSidebarHighlight();
    }
}

function updateStatus() {
    if (inReviewMode()) {
        ui.status.innerText = `Review mode: move ${reviewPlyIndex}/${fenTimeline.length - 1}.`;
        ui.pgn.innerText = game.pgn();
        updateCaptures();
        return;
    }

    if (game.game_over()) {
        if (game.in_checkmate()) {
            const winner = game.turn() === 'w' ? 'Black' : 'White';
            ui.status.innerText = `Checkmate. ${winner} wins.`;
        } else if (game.in_draw()) {
            ui.status.innerText = 'Game over: drawn position.';
        } else {
            ui.status.innerText = 'Game over.';
        }

        ui.pgn.innerText = game.pgn();
        updateCaptures();
        return;
    }

    const turnName = game.turn() === 'w' ? 'White' : 'Black';

    if (gameMode === MODES.MULTIPLAYER) {
        if (!multiplayerStarted) {
            ui.status.innerText = roomId
                ? `Room ${roomId}: waiting for opponent...`
                : 'Waiting for opponent...';
        } else if (myColor === 'spectator') {
            ui.status.innerText = `Spectating room ${roomId}. ${turnName} to move.`;
        } else {
            const myColorName = myColor === 'w' ? 'White' : 'Black';
            ui.status.innerText = `Room ${roomId} | You are ${myColorName}. ${turnName} to move.`;
        }
    } else if (gameMode === MODES.SINGLEPLAYER) {
        if (waitingForEngine && game.turn() === engineColor) {
            ui.status.innerText = `Engine (${engineElo} Elo) is thinking...`;
        } else {
            const myColorName = myColor === 'w' ? 'White' : 'Black';
            const checkSuffix = game.in_check() ? ` ${turnName} is in check.` : '';
            ui.status.innerText = `Single player | You: ${myColorName} | Engine: ${engineElo} Elo | ${turnName} to move.${checkSuffix}`;
        }
    } else {
        ui.status.innerText = `${turnName} to move.`;
    }

    ui.pgn.innerText = game.pgn();
    updateCaptures();
}

function handleMoveNavigationKeys(event) {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    if (ui.gameArea.style.display === 'none') return;

    const targetTag = event.target?.tagName?.toLowerCase() || '';
    if (targetTag === 'input' || targetTag === 'textarea') return;

    const maxIndex = fenTimeline.length - 1;
    if (maxIndex < 1) return;

    event.preventDefault();

    if (event.key === 'ArrowLeft') {
        if (reviewPlyIndex === null) {
            reviewPlyIndex = maxIndex - 1;
        } else {
            reviewPlyIndex = Math.max(0, reviewPlyIndex - 1);
        }
    } else if (event.key === 'ArrowRight') {
        if (reviewPlyIndex === null) return;
        reviewPlyIndex += 1;
        if (reviewPlyIndex >= maxIndex) {
            reviewPlyIndex = null;
        }
    }

    selectedSquare = null;
    legalMoves = [];

    renderBoard();
    updateStatus();
    updateSidebarHighlight();
    syncActiveAnalysisMoveHighlight(true);
}

function updateCaptures() {
    const defaults = { p: 8, n: 2, b: 2, r: 2, q: 1 };
    const onBoard = {
        w: { p: 0, n: 0, b: 0, r: 0, q: 0 },
        b: { p: 0, n: 0, b: 0, r: 0, q: 0 }
    };

    game.board().flat().forEach((piece) => {
        if (piece) {
            onBoard[piece.color][piece.type] += 1;
        }
    });

    const renderCaptured = (containerId, lostColor) => {
        const container = document.getElementById(containerId);
        if (!container) return;

        container.innerHTML = '';
        ['q', 'r', 'b', 'n', 'p'].forEach((type) => {
            const capturedCount = defaults[type] - onBoard[lostColor][type];
            for (let i = 0; i < capturedCount; i += 1) {
                const icon = document.createElement('div');
                icon.className = 'captured-icon';
                const code = lostColor === 'w' ? type.toUpperCase() : type;
                icon.style.backgroundImage = `url(${pieceTheme[code]})`;
                container.appendChild(icon);
            }
        });
    };

    renderCaptured('captured-w', 'b');
    renderCaptured('captured-b', 'w');
}

function updateCoordinates() {
    const rankContainer = document.querySelector('.rank-coords');
    const fileContainer = document.querySelector('.file-coords');
    rankContainer.innerHTML = '';
    fileContainer.innerHTML = '';

    const isFlipped = boardOrientation === 'black';

    for (let i = 0; i < 8; i += 1) {
        const rankDigit = isFlipped ? i + 1 : 8 - i;
        const rankDiv = document.createElement('div');
        rankDiv.innerText = String(rankDigit);
        rankContainer.appendChild(rankDiv);

        const fileChar = String.fromCharCode('a'.charCodeAt(0) + (isFlipped ? 7 - i : i));
        const fileDiv = document.createElement('div');
        fileDiv.innerText = fileChar;
        fileContainer.appendChild(fileDiv);
    }
}

function buildAnalysisPayloadFromHistory(verboseHistory) {
    const replay = new Chess();
    const snapshots = [replay.fen()];

    verboseHistory.forEach((move) => {
        replay.move({ from: move.from, to: move.to, promotion: move.promotion || 'q' });
        snapshots.push(replay.fen());
    });

    return {
        fens: snapshots,
        playedMoves: verboseHistory.map((move) => `${move.from}${move.to}${move.promotion || ''}`),
        playedSans: verboseHistory.map((move) => move.san || null)
    };
}

function parsePgnToPayload(rawPgn) {
    const pgnText = String(rawPgn || '').trim();
    if (!pgnText) {
        throw new Error('Please paste a PGN first.');
    }

    const pgnGame = new Chess();
    let loaded = false;

    try {
        loaded = pgnGame.load_pgn(pgnText, { sloppy: true });
    } catch (error) {
        loaded = false;
    }

    if (!loaded) {
        throw new Error('PGN could not be parsed.');
    }

    const verboseHistory = pgnGame.history({ verbose: true });
    if (verboseHistory.length === 0) {
        throw new Error('PGN has no playable moves.');
    }

    const whiteLabel = parsePgnHeaderValue(pgnText, 'White') || 'White';
    const blackLabel = parsePgnHeaderValue(pgnText, 'Black') || 'Black';
    const whiteElo = parseOptionalElo(parsePgnHeaderValue(pgnText, 'WhiteElo'));
    const blackElo = parseOptionalElo(parsePgnHeaderValue(pgnText, 'BlackElo'));

    return {
        ...buildAnalysisPayloadFromHistory(verboseHistory),
        whiteLabel,
        blackLabel,
        whiteElo,
        blackElo
    };
}

function formatEvalValue(evalValue) {
    if (typeof evalValue !== 'number') return '-';
    const sign = evalValue > 0 ? '+' : '';
    return `${sign}${evalValue.toFixed(2)}`;
}

async function analyzeCurrentPosition() {
    try {
        const elo = getAnalysisElo();
        const fen = getDisplayGame().fen();
        setAnalysisOutput('Analyzing current position...');

        const data = await postJson('/api/engine/analyze-position', { fen, elo });
        renderPositionAnalysis(data);
    } catch (error) {
        renderAnalysisMessage(`Position analysis failed: ${error.message}`, 'error');
    }
}

async function analyzePlayedGame() {
    const history = game.history({ verbose: true });
    if (history.length === 0) {
        setAnalysisOutput('Play at least one move before running game analysis.');
        return;
    }

    try {
        const elo = getAnalysisElo();
        const payload = buildAnalysisPayloadFromHistory(history);
        const playerIdentity = buildPlayerIdentityForCurrentGame(elo);

        setAnalysisOutput(`Analyzing ${payload.playedMoves.length} plies from the current game...`);
        setGameAnalysisLayout(true);
        setAnalysisResultsMessage(`Analyzing ${payload.playedMoves.length} plies...`);

        const data = await postJson('/api/engine/analyze-game', {
            ...payload,
            ...playerIdentity,
            elo
        });

        renderGameAnalysis(data);
    } catch (error) {
        renderAnalysisMessage(`Game analysis failed: ${error.message}`, 'error');
        setGameAnalysisLayout(true);
        setAnalysisResultsMessage(`Game analysis failed: ${error.message}`, 'error');
    }
}

async function analyzePgnInput() {
    try {
        const elo = getAnalysisElo();
        const payload = parsePgnToPayload(ui.pgnInput.value);

        setAnalysisOutput(`Analyzing ${payload.playedMoves.length} plies from pasted PGN...`);
        setGameAnalysisLayout(true);
        setAnalysisResultsMessage(`Analyzing ${payload.playedMoves.length} plies from PGN...`);

        const data = await postJson('/api/engine/analyze-game', {
            ...payload,
            whiteElo: payload.whiteElo ?? elo,
            blackElo: payload.blackElo ?? elo,
            whiteLabel: payload.whiteLabel || 'White',
            blackLabel: payload.blackLabel || 'Black',
            elo
        });

        renderGameAnalysis(data);
    } catch (error) {
        renderAnalysisMessage(`PGN analysis failed: ${error.message}`, 'error');
        setGameAnalysisLayout(true);
        setAnalysisResultsMessage(`PGN analysis failed: ${error.message}`, 'error');
    }
}

function startSinglePlayerGame() {
    const { mins, inc } = parseTimeControls();

    const selectedColor = ui.singleColorSelect.value;
    if (selectedColor === 'random') {
        myColor = Math.random() < 0.5 ? 'w' : 'b';
    } else {
        myColor = selectedColor === 'white' ? 'w' : 'b';
    }

    engineColor = myColor === 'w' ? 'b' : 'w';

    engineElo = parseElo(ui.engineEloInput.value);
    ui.engineEloInput.value = String(engineElo);
    ui.analysisEloInput.value = String(engineElo);

    gameMode = MODES.SINGLEPLAYER;
    roomId = null;
    isHost = true;
    multiplayerStarted = false;
    boardOrientation = myColor === 'b' ? 'black' : 'white';

    increment = inc;
    whiteTime = mins * 60;
    blackTime = mins * 60;

    enterGameView();
    ui.newGameBtn.disabled = false;

    initGame({ fromServerConfig: true, autoStartClock: true });
    requestEngineMoveIfNeeded();
}

function prepareMultiplayerRoomCreation() {
    const { mins, inc } = parseTimeControls();
    const hostColor = ui.hostColorSelect.value || 'random';

    socket.emit('create_game', {
        time: mins,
        inc,
        hostColor
    });
}

function joinMultiplayerRoom() {
    const normalizedId = normalizeRoomId(ui.roomIdInput.value);
    if (!normalizedId) return;

    roomId = normalizedId;
    socket.emit('join_game', normalizedId);
}

function copyInviteLink() {
    if (!roomId) return;

    const inviteUrl = `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(roomId)}`;

    navigator.clipboard.writeText(inviteUrl).then(() => {
        const oldText = ui.copyLinkBtn.innerText;
        ui.copyLinkBtn.innerText = 'Copied!';
        setTimeout(() => {
            ui.copyLinkBtn.innerText = oldText;
        }, 1800);
    }).catch((error) => {
        console.error('Copy failed:', error);
    });
}

function restartCurrentModeGame() {
    const { mins, inc } = parseTimeControls();

    if (gameMode === MODES.MULTIPLAYER && roomId) {
        if (!isHost) {
            ui.status.innerText = 'Only the host can start a new multiplayer game.';
            return;
        }

        socket.emit('new_game_requested', { roomId, time: mins, inc });
        return;
    }

    if (gameMode === MODES.SINGLEPLAYER) {
        engineElo = parseElo(ui.engineEloInput.value);
        ui.engineEloInput.value = String(engineElo);
        ui.analysisEloInput.value = String(engineElo);

        increment = inc;
        whiteTime = mins * 60;
        blackTime = mins * 60;

        initGame({ fromServerConfig: true, autoStartClock: true });
        requestEngineMoveIfNeeded();
    }
}

function initSocketHandlers() {
    socket.on('game_created', (data) => {
        roomId = normalizeRoomId(data.roomId);
        gameMode = MODES.MULTIPLAYER;
        myColor = data.color || 'w';
        isHost = true;
        multiplayerStarted = false;
        waitingForEngine = false;

        boardOrientation = myColor === 'b' ? 'black' : 'white';

        increment = data.roomConfig?.increment ?? increment;
        whiteTime = data.roomConfig?.whiteTime ?? whiteTime;
        blackTime = data.roomConfig?.blackTime ?? blackTime;

        ui.roomIdDisplay.style.display = 'block';
        ui.currentRoomId.innerText = roomId;

        enterGameView();
        ui.newGameBtn.disabled = false;

        initGame({ fromServerConfig: true, autoStartClock: false });
    });

    socket.on('game_joined', (data) => {
        roomId = normalizeRoomId(data.roomId);
        gameMode = MODES.MULTIPLAYER;
        myColor = data.color === 'w' || data.color === 'b' ? data.color : 'spectator';
        isHost = false;
        waitingForEngine = false;

        boardOrientation = myColor === 'b' ? 'black' : 'white';

        const roomConfig = data.roomConfig || {};
        whiteTime = roomConfig.whiteTime ?? whiteTime;
        blackTime = roomConfig.blackTime ?? blackTime;
        increment = roomConfig.increment ?? increment;

        multiplayerStarted = myColor === 'spectator' || myColor === 'w' || myColor === 'b';

        enterGameView();
        ui.newGameBtn.disabled = true;
        initGame({ fromServerConfig: true, autoStartClock: true });
    });

    socket.on('player_connected', () => {
        multiplayerStarted = true;
        if (!isTimerRunning) {
            startTimer();
        }
        updateStatus();
    });

    socket.on('game_start', () => {
        multiplayerStarted = true;
        if (!isTimerRunning) {
            startTimer();
        }
        updateStatus();
    });

    socket.on('opponent_move', (data) => {
        if (gameMode !== MODES.MULTIPLAYER) return;

        const move = game.move(data.move);
        if (!move) return;

        reviewPlyIndex = null;
        syncTimelineFromGame();

        if (move.captured) {
            playSound('capture');
        } else {
            playSound('move');
        }

        whiteTime = data.whiteTime;
        blackTime = data.blackTime;

        startTimer();

        renderBoard();
        updateStatus();
        updateTimersDisplay();
        updateSidebarHighlight();
    });

    socket.on('game_restarted', (data) => {
        whiteTime = data.whiteTime;
        blackTime = data.blackTime;
        increment = data.increment;

        ui.timeInput.value = String(Math.floor(whiteTime / 60));
        ui.incInput.value = String(increment);

        if (data.players) {
            if (data.players.w === socket.id) myColor = 'w';
            else if (data.players.b === socket.id) myColor = 'b';
            else myColor = 'spectator';
            boardOrientation = myColor === 'b' ? 'black' : 'white';
            multiplayerStarted = Boolean(data.players.w && data.players.b);
        }

        initGame({ fromServerConfig: true, autoStartClock: multiplayerStarted });
    });

    socket.on('action_denied', (message) => {
        ui.status.innerText = message || 'Action denied by server.';
    });
}

function initUiHandlers() {
    ui.modeMultiBtn.addEventListener('click', () => setMode(MODES.MULTIPLAYER));
    ui.modeSingleBtn.addEventListener('click', () => setMode(MODES.SINGLEPLAYER));

    ui.createRoomBtn.addEventListener('click', prepareMultiplayerRoomCreation);
    ui.joinRoomBtn.addEventListener('click', joinMultiplayerRoom);
    ui.copyLinkBtn.addEventListener('click', copyInviteLink);

    ui.startSingleBtn.addEventListener('click', startSinglePlayerGame);

    ui.flipBtn.addEventListener('click', () => {
        boardOrientation = boardOrientation === 'white' ? 'black' : 'white';
        renderBoard();
        updateCoordinates();
        updateSidebarHighlight();
    });

    ui.newGameBtn.addEventListener('click', restartCurrentModeGame);
    ui.exitBtn.addEventListener('click', () => {
        // Reload gives a clean state and disconnects any room sessions.
        window.location.href = window.location.pathname;
    });

    ui.analyzePositionBtn.addEventListener('click', analyzeCurrentPosition);
    ui.analyzeGameBtn.addEventListener('click', analyzePlayedGame);
    ui.analyzePgnBtn.addEventListener('click', analyzePgnInput);

    window.addEventListener('mouseup', handleDragEnd);
    window.addEventListener('mousemove', handleDragMove);
    window.addEventListener('keydown', handleMoveNavigationKeys);
}

function autoJoinFromUrlIfPresent() {
    const params = new URLSearchParams(window.location.search);
    const roomFromUrl = normalizeRoomId(params.get('room'));

    if (!roomFromUrl) {
        setMode(MODES.MULTIPLAYER);
        return;
    }

    setMode(MODES.MULTIPLAYER);
    ui.roomIdInput.value = roomFromUrl;
    roomId = roomFromUrl;
    socket.emit('join_game', roomFromUrl);
}

function init() {
    initSocketHandlers();
    initUiHandlers();
    autoJoinFromUrlIfPresent();
    resetAnalysisPanels();

    updateCoordinates();
    updateStatus();
    updateTimersDisplay();
    updateSidebarHighlight();
    updatePlayerLabels();
}

init();
