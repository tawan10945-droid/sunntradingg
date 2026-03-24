"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
require("dotenv/config");
const express_1 = __importDefault(require("express"));
const http_1 = __importDefault(require("http"));
const socket_io_1 = require("socket.io");
const ws_1 = __importDefault(require("ws"));
const cors_1 = __importDefault(require("cors"));
const yahoo_finance2_1 = __importDefault(require("yahoo-finance2"));
const axios_1 = __importDefault(require("axios"));
const client_1 = require("@prisma/client");
const prisma = new client_1.PrismaClient();
const yahooFinance = new yahoo_finance2_1.default();
const app = (0, express_1.default)();
app.use((0, cors_1.default)());
app.use(express_1.default.json());
const server = http_1.default.createServer(app);
const io = new socket_io_1.Server(server, { cors: { origin: '*' } });
// ---------------------------------------------------------------------------
// Symbol classification helpers
// ---------------------------------------------------------------------------
const CRYPTO_QUOTES = ['USDT', 'USDC', 'BTC', 'ETH', 'BNB', 'BUSD'];
function isCryptoSymbol(symbol) {
    return CRYPTO_QUOTES.some(q => symbol.toUpperCase().endsWith(q));
}
// Yahoo Finance symbol map: XAUUSD → XAUUSD=X, EURUSD → EURUSD=X
function toYahooSymbol(symbol) {
    // Gold and Silver commodities
    if (symbol === 'XAUUSD')
        return 'GC=F'; // Gold Futures (most liquid)
    if (symbol === 'XAGUSD')
        return 'SI=F'; // Silver Futures
    if (symbol === 'XPTUSD')
        return 'PL=F'; // Platinum
    // Forex pairs → append =X
    return `${symbol}=X`;
}
// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------
const latestPrices = {};
const cryptoSymbols = new Set(['BTCUSDT', 'ETHUSDT', 'SOLUSDT']);
const forexSymbols = new Set();
const forexPollers = new Map();
// ---------------------------------------------------------------------------
// Signals & Stats Logic
// ---------------------------------------------------------------------------
async function checkSignalsAgainstPrice(symbol, currentPrice) {
    try {
        const activeSignals = await prisma.activeSignal.findMany({ where: { symbol } });
        if (activeSignals.length === 0)
            return;
        for (const signal of activeSignals) {
            let hitType = null;
            let hitPrice = 0;
            if (signal.trend === 'UP') {
                if (currentPrice >= signal.tp) {
                    hitType = "TP";
                    hitPrice = currentPrice;
                }
                else if (currentPrice <= signal.sl) {
                    hitType = "SL";
                    hitPrice = currentPrice;
                }
            }
            else { // DOWN
                if (currentPrice <= signal.tp) {
                    hitType = "TP";
                    hitPrice = currentPrice;
                }
                else if (currentPrice >= signal.sl) {
                    hitType = "SL";
                    hitPrice = currentPrice;
                }
            }
            if (hitType) {
                let pnl = 0;
                if (signal.trend === 'UP')
                    pnl = hitPrice - signal.entry;
                else
                    pnl = signal.entry - hitPrice;
                await prisma.$transaction([
                    prisma.tradeStat.create({
                        data: {
                            symbol: signal.symbol,
                            trend: signal.trend,
                            action: signal.action,
                            entry: signal.entry,
                            sl: signal.sl,
                            tp: signal.tp,
                            hitType,
                            pnl,
                            hitPrice
                        }
                    }),
                    prisma.activeSignal.deleteMany({ where: { id: signal.id } })
                ]);
                console.log(`[Signal Hit] ${symbol} hit ${hitType} at ${hitPrice}`);
            }
        }
    }
    catch (err) {
        console.error(`[checkSignalsAgainstPrice] Error:`, err);
    }
}
// ---------------------------------------------------------------------------
// Binance WebSocket (crypto)
// ---------------------------------------------------------------------------
let binanceWs = null;
function buildBinanceUrl() {
    const streams = [...cryptoSymbols].map(s => `${s.toLowerCase()}@trade`).join('/');
    return `wss://stream.binance.com:9443/stream?streams=${streams}`;
}
function connectBinance() {
    if (binanceWs) {
        binanceWs.removeAllListeners();
        binanceWs.terminate();
    }
    if (cryptoSymbols.size === 0)
        return;
    const url = buildBinanceUrl();
    binanceWs = new ws_1.default(url);
    binanceWs.on('open', () => console.log('[Binance] Connected:', url));
    binanceWs.on('message', (data) => {
        try {
            const parsed = JSON.parse(data.toString());
            if (parsed.data && parsed.stream) {
                const symbol = parsed.data.s;
                const price = parseFloat(parsed.data.p);
                latestPrices[symbol] = price;
                io.emit('priceUpdate', { symbol, price, timestamp: parsed.data.T });
                checkSignalsAgainstPrice(symbol, price);
            }
        }
        catch (err) {
            console.error('[Binance] Parse error:', err);
        }
    });
    binanceWs.on('error', err => console.error('[Binance] Error:', err));
    binanceWs.on('close', () => console.log('[Binance] Disconnected'));
}
// ---------------------------------------------------------------------------
// Yahoo Finance polling (forex / commodities)
// ---------------------------------------------------------------------------
const POLL_INTERVAL_MS = 10_000; // 10 seconds
async function fetchForexPrice(symbol) {
    try {
        const yahooSymbol = toYahooSymbol(symbol);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const quote = await yahooFinance.quote(yahooSymbol);
        const price = quote?.regularMarketPrice;
        if (price !== undefined && price !== null) {
            latestPrices[symbol] = price;
            io.emit('priceUpdate', { symbol, price, timestamp: Date.now() });
            console.log(`[Yahoo] ${symbol} = ${price}`);
            checkSignalsAgainstPrice(symbol, price);
        }
    }
    catch (err) {
        console.error(`[Yahoo] Error fetching ${symbol}:`, err);
    }
}
function startForexPolling(symbol) {
    if (forexPollers.has(symbol))
        return; // already polling
    // Fetch immediately, then on interval
    fetchForexPrice(symbol);
    const timer = setInterval(() => fetchForexPrice(symbol), POLL_INTERVAL_MS);
    forexPollers.set(symbol, timer);
    console.log(`[Yahoo] Started polling ${symbol} every ${POLL_INTERVAL_MS / 1000}s`);
}
function stopForexPolling(symbol) {
    const timer = forexPollers.get(symbol);
    if (timer) {
        clearInterval(timer);
        forexPollers.delete(symbol);
    }
}
// ---------------------------------------------------------------------------
// REST API
// ---------------------------------------------------------------------------
app.get('/api/symbols', (_req, res) => {
    res.json({
        crypto: [...cryptoSymbols],
        forex: [...forexSymbols],
        all: [...cryptoSymbols, ...forexSymbols],
    });
});
app.post('/api/symbols', (req, res) => {
    const { symbol } = req.body;
    if (!symbol || typeof symbol !== 'string') {
        res.status(400).json({ error: 'symbol is required' });
        return;
    }
    const upper = symbol.trim().toUpperCase();
    const alreadyTracked = cryptoSymbols.has(upper) || forexSymbols.has(upper);
    if (alreadyTracked) {
        res.json({ message: 'Already subscribed', symbol: upper });
        return;
    }
    if (isCryptoSymbol(upper)) {
        cryptoSymbols.add(upper);
        io.emit('symbolsUpdated', { crypto: [...cryptoSymbols], forex: [...forexSymbols] });
        connectBinance(); // reconnect with new stream
        console.log(`[Crypto] Added ${upper}`);
    }
    else {
        forexSymbols.add(upper);
        io.emit('symbolsUpdated', { crypto: [...cryptoSymbols], forex: [...forexSymbols] });
        startForexPolling(upper);
        console.log(`[Forex] Added ${upper}`);
    }
    res.json({ message: 'Symbol added', symbol: upper });
});
app.delete('/api/symbols/:symbol', (req, res) => {
    const upper = req.params.symbol.toUpperCase();
    if (cryptoSymbols.has(upper)) {
        cryptoSymbols.delete(upper);
        delete latestPrices[upper];
        connectBinance();
    }
    else if (forexSymbols.has(upper)) {
        forexSymbols.delete(upper);
        delete latestPrices[upper];
        stopForexPolling(upper);
    }
    else {
        res.status(404).json({ error: 'Symbol not found' });
        return;
    }
    io.emit('symbolsUpdated', { crypto: [...cryptoSymbols], forex: [...forexSymbols] });
    io.emit('symbolRemoved', upper);
    res.json({ message: 'Symbol removed', symbol: upper });
});
app.post('/api/signals', async (req, res) => {
    try {
        const { symbol, trend, action, entry, sl, tp } = req.body;
        if (!symbol || !trend || !action || entry === undefined || sl === undefined || tp === undefined) {
            res.status(400).json({ error: 'Missing required fields' });
            return;
        }
        const existing = await prisma.activeSignal.findFirst({
            where: { symbol, trend, entry, sl, tp }
        });
        if (existing) {
            res.json({ message: 'Signal already active', signal: existing });
            return;
        }
        const newSignal = await prisma.activeSignal.create({
            data: { symbol, trend, action, entry, sl, tp }
        });
        console.log(`[Signal] New active signal registered for ${symbol}`);
        res.json({ message: 'Signal registered', signal: newSignal });
    }
    catch (err) {
        console.error(`[POST /api/signals] Error:`, err);
        res.status(500).json({ error: 'Database error' });
    }
});
app.get('/api/stats', async (req, res) => {
    try {
        const stats = await prisma.tradeStat.findMany({
            orderBy: { createdAt: 'desc' },
            take: 100 // limit to last 100 for perf
        });
        res.json(stats);
    }
    catch (err) {
        console.error(`[GET /api/stats] Error:`, err);
        res.status(500).json({ error: 'Database error' });
    }
});
app.get('/api/signals', async (req, res) => {
    try {
        const active = await prisma.activeSignal.findMany({
            orderBy: { createdAt: 'desc' }
        });
        res.json(active);
    }
    catch (err) {
        console.error(`[GET /api/signals] Error:`, err);
        res.status(500).json({ error: 'Database error' });
    }
});
app.get('/api/history', async (req, res) => {
    const { symbol, interval, limit } = req.query;
    if (!symbol || typeof symbol !== 'string')
        return res.status(400).json({ error: 'symbol is required' });
    if (!interval || typeof interval !== 'string')
        return res.status(400).json({ error: 'interval is required' });
    const upper = symbol.trim().toUpperCase();
    const limitNum = limit ? parseInt(limit) : 100;
    // Allowed intervals: 1m, 5m, 15m, 30m, 1h, 4h, 1D
    const isCrypto = isCryptoSymbol(upper);
    try {
        let rawData = [];
        if (isCrypto) {
            // Binance intervals: 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 6h, 8h, 12h, 1d, 3d, 1w, 1M
            const binanceInterval = interval === '1D' ? '1d' : interval;
            // Cap at 1000 for Binance API
            const finalLimit = Math.min(1000, limitNum);
            const url = `https://api.binance.com/api/v3/klines?symbol=${upper}&interval=${binanceInterval}&limit=${finalLimit}`;
            const response = await axios_1.default.get(url);
            rawData = response.data.map((k) => ({
                timestamp: k[0],
                open: parseFloat(k[1]),
                high: parseFloat(k[2]),
                low: parseFloat(k[3]),
                close: parseFloat(k[4]),
                price: parseFloat(k[4]) // close price
            }));
        }
        else {
            // Yahoo Finance
            const yahooSymbol = toYahooSymbol(upper);
            let yInterval = '1m';
            let period1 = new Date();
            // If we need 30 days backtest, we need at least 30 days of data
            const periodDays = limitNum > 100 ? 40 : 1; // Basic logic for backtest range
            switch (interval) {
                case '1m':
                    yInterval = '1m';
                    period1.setDate(period1.getDate() - Math.max(1, Math.min(7, periodDays)));
                    break; // Yahoo limit 7 days for 1m
                case '5m':
                    yInterval = '5m';
                    period1.setDate(period1.getDate() - Math.max(5, periodDays));
                    break;
                case '15m':
                    yInterval = '15m';
                    period1.setDate(period1.getDate() - Math.max(5, periodDays));
                    break;
                case '30m':
                    yInterval = '30m';
                    period1.setDate(period1.getDate() - Math.max(10, periodDays));
                    break;
                case '1h':
                    yInterval = '60m';
                    period1.setDate(period1.getDate() - Math.max(30, periodDays));
                    break;
                case '4h':
                    yInterval = '60m';
                    period1.setDate(period1.getDate() - Math.max(60, periodDays * 2));
                    break; // Sample from 1h
                case '1D':
                    yInterval = '1d';
                    period1.setDate(period1.getDate() - Math.max(300, periodDays * 10));
                    break;
                default:
                    yInterval = '1d';
                    period1.setDate(period1.getDate() - 30);
            }
            const result = await yahooFinance.chart(yahooSymbol, { period1, interval: yInterval });
            const quotes = result.quotes;
            const sliceLimit = -limitNum;
            if (interval === '4h') {
                let sampled = [];
                for (let i = 0; i < quotes.length; i += 4) {
                    if (quotes[i].close !== null) {
                        sampled.push({
                            timestamp: new Date(quotes[i].date).getTime(),
                            open: quotes[i].open ?? quotes[i].close,
                            high: quotes[i].high ?? quotes[i].close,
                            low: quotes[i].low ?? quotes[i].close,
                            close: quotes[i].close,
                            price: quotes[i].close
                        });
                    }
                }
                rawData = sampled.slice(sliceLimit);
            }
            else {
                rawData = quotes.filter(q => q.close !== null).map(q => ({
                    timestamp: new Date(q.date).getTime(),
                    open: q.open ?? q.close,
                    high: q.high ?? q.close,
                    low: q.low ?? q.close,
                    close: q.close,
                    price: q.close
                })).slice(sliceLimit);
            }
        }
        res.json({ symbol: upper, interval, data: rawData });
    }
    catch (err) {
        console.error(`[History] Error fetching ${upper}:`, err.message);
        res.status(500).json({ error: 'Failed to fetch history' });
    }
});
// ---------------------------------------------------------------------------
// Socket.IO
// ---------------------------------------------------------------------------
io.on('connection', (socket) => {
    console.log('[Socket] Client connected:', socket.id);
    // Snapshot current prices
    Object.entries(latestPrices).forEach(([symbol, price]) => {
        socket.emit('priceUpdate', { symbol, price, timestamp: Date.now() });
    });
    // Send current symbol lists
    socket.emit('symbolsUpdated', { crypto: [...cryptoSymbols], forex: [...forexSymbols] });
    socket.on('disconnect', () => {
        console.log('[Socket] Client disconnected:', socket.id);
    });
});
// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------
connectBinance();
// Start polling any pre-seeded forex symbols (none by default)
forexSymbols.forEach(s => startForexPolling(s));
const PORT = process.env.PORT || 4003;
server.listen(PORT, () => {
    console.log(`Backend running on http://localhost:${PORT}`);
});
