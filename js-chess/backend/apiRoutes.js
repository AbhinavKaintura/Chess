const express = require('express');
const { normalizeEngineElo } = require('./config');
const { analyzeGame, analyzePosition, getEngineMove, safeErrorMessage } = require('./engineService');

function isValidFen(fen) {
    return typeof fen === 'string' && fen.trim().split(' ').length >= 4;
}

function createApiRouter() {
    const router = express.Router();

    router.get('/health', (req, res) => {
        res.json({ ok: true });
    });

    router.post('/engine/move', async (req, res) => {
        const fen = req.body?.fen;
        const elo = normalizeEngineElo(req.body?.elo);

        if (!isValidFen(fen)) {
            res.status(400).json({ ok: false, error: 'Valid FEN is required.' });
            return;
        }

        try {
            const result = await getEngineMove({ fen, elo });
            res.json({ ok: true, move: result.move, engineSettings: result.engineSettings });
        } catch (error) {
            res.status(502).json({ ok: false, error: safeErrorMessage(error) });
        }
    });

    router.post('/engine/analyze-position', async (req, res) => {
        const fen = req.body?.fen;
        const elo = normalizeEngineElo(req.body?.elo);

        if (!isValidFen(fen)) {
            res.status(400).json({ ok: false, error: 'Valid FEN is required.' });
            return;
        }

        try {
            const result = await analyzePosition({ fen, elo });
            res.json({ ok: true, analysis: result.analysis, engineSettings: result.engineSettings });
        } catch (error) {
            res.status(502).json({ ok: false, error: safeErrorMessage(error) });
        }
    });

    router.post('/engine/analyze-game', async (req, res) => {
        const fens = req.body?.fens;
        const playedMoves = req.body?.playedMoves;
        const playedSans = req.body?.playedSans;
        const elo = normalizeEngineElo(req.body?.elo);
        const whiteElo = req.body?.whiteElo;
        const blackElo = req.body?.blackElo;
        const whiteLabel = req.body?.whiteLabel;
        const blackLabel = req.body?.blackLabel;

        if (!Array.isArray(fens) || fens.length === 0) {
            res.status(400).json({ ok: false, error: 'A non-empty FEN list is required.' });
            return;
        }

        const hasInvalidFen = fens.some((fen) => !isValidFen(fen));
        if (hasInvalidFen) {
            res.status(400).json({ ok: false, error: 'One or more FEN positions are invalid.' });
            return;
        }

        try {
            const result = await analyzeGame({
                fens,
                elo,
                playedMoves: Array.isArray(playedMoves) ? playedMoves : [],
                playedSans: Array.isArray(playedSans) ? playedSans : [],
                whiteElo,
                blackElo,
                whiteLabel,
                blackLabel
            });

            res.json({ ok: true, ...result });
        } catch (error) {
            res.status(502).json({ ok: false, error: safeErrorMessage(error) });
        }
    });

    return router;
}

module.exports = {
    createApiRouter
};
