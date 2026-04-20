const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';

const TIME_LIMITS = {
    minMinutes: 1,
    maxMinutes: 180,
    defaultMinutes: 10,
    minIncrement: 0,
    maxIncrement: 60,
    defaultIncrement: 0
};

const ENGINE_LIMITS = {
    minElo: 600,
    maxElo: 2800,
    defaultElo: 1200,
    minDepth: 4,
    maxDepth: 18,
    minThinkingTime: 20,
    maxThinkingTime: 100
};

function clamp(value, min, max) {
    return Math.min(Math.max(value, min), max);
}

function normalizeTimeControls(time, inc) {
    const parsedMinutes = Number.parseInt(time, 10);
    const parsedIncrement = Number.parseInt(inc, 10);

    const minutes = Number.isFinite(parsedMinutes)
        ? clamp(parsedMinutes, TIME_LIMITS.minMinutes, TIME_LIMITS.maxMinutes)
        : TIME_LIMITS.defaultMinutes;

    const increment = Number.isFinite(parsedIncrement)
        ? clamp(parsedIncrement, TIME_LIMITS.minIncrement, TIME_LIMITS.maxIncrement)
        : TIME_LIMITS.defaultIncrement;

    return { minutes, increment };
}

function chooseHostColor(preference) {
    if (preference === 'white') return 'w';
    if (preference === 'black') return 'b';
    return Math.random() < 0.5 ? 'w' : 'b';
}

function normalizeEngineElo(elo) {
    const parsedElo = Number.parseInt(elo, 10);
    if (!Number.isFinite(parsedElo)) {
        return ENGINE_LIMITS.defaultElo;
    }

    return clamp(parsedElo, ENGINE_LIMITS.minElo, ENGINE_LIMITS.maxElo);
}

function eloToEngineOptions(elo) {
    const normalizedElo = normalizeEngineElo(elo);
    const ratio = (normalizedElo - ENGINE_LIMITS.minElo) / (ENGINE_LIMITS.maxElo - ENGINE_LIMITS.minElo);

    const depth = Math.round(
        ENGINE_LIMITS.minDepth + ratio * (ENGINE_LIMITS.maxDepth - ENGINE_LIMITS.minDepth)
    );

    const maxThinkingTime = Math.round(
        ENGINE_LIMITS.minThinkingTime + ratio * (ENGINE_LIMITS.maxThinkingTime - ENGINE_LIMITS.minThinkingTime)
    );

    return {
        elo: normalizedElo,
        depth: clamp(depth, ENGINE_LIMITS.minDepth, ENGINE_LIMITS.maxDepth),
        maxThinkingTime: clamp(
            maxThinkingTime,
            ENGINE_LIMITS.minThinkingTime,
            ENGINE_LIMITS.maxThinkingTime
        ),
        variants: 1
    };
}

module.exports = {
    START_FEN,
    TIME_LIMITS,
    ENGINE_LIMITS,
    normalizeTimeControls,
    chooseHostColor,
    normalizeEngineElo,
    eloToEngineOptions
};
