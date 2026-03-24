import React, { useEffect, useState, useRef, useMemo, useCallback } from 'react';
import { io } from 'socket.io-client';
import axios from 'axios';
import { Activity, TrendingUp, TrendingDown, PieChart, Plus, X, History, ChevronDown, Search } from 'lucide-react';
import { Line, XAxis, YAxis, Tooltip, ResponsiveContainer, ComposedChart, Bar, ReferenceLine, ReferenceArea, Brush, CartesianGrid } from 'recharts';

interface CandlestickProps {
  x: number;
  y: number;
  width: number;
  height: number;
  payload: {
    open: number;
    close: number;
    high: number;
    low: number;
  };
  type: 'candle' | 'bar';
}

// Memoize Candlestick to prevent thousands of re-renders
const Candlestick = React.memo((props: CandlestickProps) => {
  const { x, y, width, height, payload, type } = props;
  const { open, close, high, low } = payload;
  const diff = high - low;
  if (diff === 0 || diff == null) return null;

  const isUp = close >= open;
  const pixelPerValue = height / diff;
  
  const openY = y + (high - open) * pixelPerValue;
  const closeY = y + (high - close) * pixelPerValue;
  
  const boxTop = Math.min(openY, closeY);
  const boxBottom = Math.max(openY, closeY);
  const boxHeight = Math.max(boxBottom - boxTop, 1);
  const centerX = x + width / 2;

  const color = isUp ? '#10b981' : '#f43f5e';

  if (type === 'bar') {
    return (
      <g stroke={color} strokeWidth={2}>
        <line x1={centerX} y1={y} x2={centerX} y2={y + height} />
        <line x1={centerX - width / 2.5} y1={openY} x2={centerX} y2={openY} />
        <line x1={centerX} y1={closeY} x2={centerX + width / 2.5} y2={closeY} />
      </g>
    );
  }

  return (
    <g stroke={color} fill={isUp ? 'transparent' : color} strokeWidth={1.5}>
      <line x1={centerX} y1={y} x2={centerX} y2={boxTop} />
      <line x1={centerX} y1={boxBottom} x2={centerX} y2={y + height} />
      <rect x={x + width * 0.15} y={boxTop} width={width * 0.7} height={boxHeight} />
    </g>
  );
});

const CRYPTO_QUOTES = ['USDT', 'USDC', 'BTC', 'ETH', 'BNB', 'BUSD'];
function isCrypto(symbol: string) {
  return CRYPTO_QUOTES.some(q => symbol.toUpperCase().endsWith(q));
}

const socket = io('http://localhost:4003');

interface PriceData {
  symbol: string;
  price: number;
  timestamp: number;
}

interface AnalyticsData {
  volatility: number;
  VaR_95: number;
  expected_return: number;
}

interface AiSignal {
  symbol: string;
  trend: string;
  action: string;
  entry: number;
  tp: number;
  sl: number;
  confidence: number;
  rationale: string;
}

interface BacktestResult {
  symbol: string;
  initial_capital: number;
  final_capital: number;
  total_trades: number;
  win_rate: number;
  net_pnl_percent: number;
  trades: {
    action: string;
    entry_price: number;
    exit_price: number;
    result: string;
    pnl_pct: number;
    pnl_amount: number;
    timestamp: number;
  }[];
}

function App() {
  const [prices, setPrices] = useState<Record<string, number>>({});
  const [priceHistory, setPriceHistory] = useState<Record<string, number[]>>({});
  const [forexSymbolsSet, setForexSymbolsSet] = useState<Set<string>>(new Set());
  const [allSymbols, setAllSymbols] = useState<string[]>([]);
  const [selectedChartSymbol, setSelectedChartSymbol] = useState<string | null>(null);
  
  const [selectedInterval, setSelectedInterval] = useState<string>('1m');
  const [expandedChartData, setExpandedChartData] = useState<{index: number, open: number, high: number, low: number, close: number, price: number}[]>([]);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);
  const [chartType, setChartType] = useState<'line' | 'candle' | 'bar'>('candle');
  
  const [zoomLeft, setZoomLeft] = useState<string | number | null>(null);
  const [zoomRight, setZoomRight] = useState<string | number | null>(null);
  const [refAreaLeft, setRefAreaLeft] = useState<string | number | null>(null);
  const [refAreaRight, setRefAreaRight] = useState<string | number | null>(null);
  const activeLabelRef = useRef<number | null>(null);
  const [aiSignal, setAiSignal] = useState<AiSignal | null>(null);
  const [backtestResult, setBacktestResult] = useState<BacktestResult | null>(null);
  const [isBacktesting, setIsBacktesting] = useState(false);
  const [showTfDropdown, setShowTfDropdown] = useState(false);

  const [showModal, setShowModal] = useState(false);
  const [pairInput, setPairInput] = useState('');
  const [addError, setAddError] = useState('');
  const [addLoading, setAddLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handlePriceUpdate = (data: PriceData) => {
      setPrices(prev => ({ ...prev, [data.symbol]: data.price }));
      setPriceHistory(prev => {
        const history = prev[data.symbol] || [];
        const updated = [...history, data.price].slice(-50); // Keep only last 50
        return { ...prev, [data.symbol]: updated };
      });
    };

    const handleSymbolsUpdated = (data: { crypto: string[]; forex: string[] }) => {
      setForexSymbolsSet(new Set(data.forex));
      const combined = [...data.crypto, ...data.forex];
      setAllSymbols(combined);
      if (!selectedChartSymbol && combined.length > 0) {
        setSelectedChartSymbol(combined[0]);
      }
    };

    const handleSymbolRemoved = (symbol: string) => {
      setPrices(prev => { const n = { ...prev }; delete n[symbol]; return n; });
      setPriceHistory(prev => { const n = { ...prev }; delete n[symbol]; return n; });
      setAllSymbols(prev => prev.filter(s => s !== symbol));
    };

    socket.on('priceUpdate', handlePriceUpdate);
    socket.on('symbolsUpdated', handleSymbolsUpdated);
    socket.on('symbolRemoved', handleSymbolRemoved);

    return () => {
      socket.off('priceUpdate', handlePriceUpdate);
      socket.off('symbolsUpdated', handleSymbolsUpdated);
      socket.off('symbolRemoved', handleSymbolRemoved);
    };
  }, [selectedChartSymbol]);

  useEffect(() => {
    if (selectedChartSymbol) {
      setLoadingHistory(true);
      setZoomLeft(null);
      setZoomRight(null);
      setRefAreaLeft(null);
      setRefAreaRight(null);
      setAiSignal(null);

      axios.get(`http://localhost:4003/api/history?symbol=${selectedChartSymbol}&interval=${selectedInterval}`)
        .then(res => {
          const rawData = res.data.data.map((d: { open: number, high: number, low: number, close: number, timestamp: number }, i: number) => ({ index: i, ...d }));
          setExpandedChartData(rawData);

          if (rawData.length > 30) {
            axios.post('http://localhost:8000/analyze_signal', {
              symbol: selectedChartSymbol,
              candles: rawData
            })
            .then(aiRes => {
              setAiSignal(aiRes.data);
              axios.post('http://localhost:4003/api/signals', { ...aiRes.data, symbol: selectedChartSymbol }).catch(console.error);
            })
            .catch(console.error);
          }
        })
        .catch(console.error)
        .finally(() => setLoadingHistory(false));
    }
  }, [selectedChartSymbol, selectedInterval]);

  const handleAddPair = useCallback(async () => {
    const symbol = pairInput.trim().toUpperCase();
    if (!symbol) return;
    setAddLoading(true);
    try {
      await axios.post('http://localhost:4003/api/symbols', { symbol });
      setShowModal(false);
      setPairInput('');
    } catch (err: unknown) {
      setAddError('เพิ่มคู่เงินไม่สำเร็จ');
    } finally {
      setAddLoading(false);
    }
  }, [pairInput]);

  const handleBacktest = useCallback(async () => {
    if (!selectedChartSymbol) return;
    setIsBacktesting(true);
    setBacktestResult(null);
    try {
      const historyRes = await axios.get(`http://localhost:4003/api/history?symbol=${selectedChartSymbol}&interval=${selectedInterval}&limit=1000`);
      const backtestRes = await axios.post('http://localhost:8000/backtest_signal', {
        symbol: selectedChartSymbol,
        candles: historyRes.data.data,
        initial_capital: 10000
      });
      setBacktestResult(backtestRes.data);
    } catch (error) {
      alert('Backtest failed.');
    } finally {
      setIsBacktesting(false);
    }
  }, [selectedChartSymbol, selectedInterval]);

  const filteredSymbols = useMemo(() => 
    allSymbols.filter(s => s.toLowerCase().includes(searchTerm.toLowerCase())),
    [allSymbols, searchTerm]
  );

  // Optimized chart data mapping
  const chartData = useMemo(() => 
    expandedChartData.map(d => ({ ...d, range: [d.low, d.high] })),
    [expandedChartData]
  );

  return (
    <div className="flex h-screen bg-slate-50 overflow-hidden font-sans text-slate-900">
      {/* Sidebar */}
      <aside className="w-80 flex-shrink-0 bg-white border-r border-slate-200 flex flex-col shadow-sm">
        <div className="p-6 border-b border-slate-100 bg-white">
          <div className="flex items-center gap-2 mb-6">
            <div className="w-10 h-10 bg-indigo-600 rounded-xl flex items-center justify-center text-white shadow-lg shadow-indigo-100">
              <Activity size={24} />
            </div>
            <h1 className="text-xl font-bold tracking-tight text-slate-900 italic">Nexus Tracker</h1>
          </div>
          
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" size={16} />
            <input 
              type="text" 
              placeholder="Search assets..." 
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full pl-10 pr-4 py-2 bg-slate-50 border border-slate-100 rounded-xl text-sm focus:outline-none focus:ring-2 focus:ring-indigo-50 transition-all font-medium"
            />
          </div>
        </div>

        <nav className="flex-1 overflow-y-auto py-4 px-3 space-y-1 custom-scrollbar">
          {filteredSymbols.map(symbol => {
            const price = prices[symbol];
            const history = priceHistory[symbol] || [];
            const isUp = history.length > 1 && price >= history[history.length - 2];
            const isSelected = selectedChartSymbol === symbol;
            const isForex = forexSymbolsSet.has(symbol) || !isCrypto(symbol);

            return (
              <button
                key={symbol}
                onClick={() => setSelectedChartSymbol(symbol)}
                className={`w-full flex items-center justify-between p-3.5 rounded-2xl transition-all group ${
                  isSelected 
                    ? 'bg-indigo-50 border border-indigo-100 shadow-sm' 
                    : 'hover:bg-slate-50 border border-transparent'
                }`}
              >
                <div className="flex items-center gap-3">
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold text-xs transition-colors ${
                    isSelected ? 'bg-indigo-600 text-white shadow-md' : 'bg-slate-100 text-slate-500 group-hover:bg-white border border-transparent group-hover:border-slate-100'
                  }`}>
                    {symbol.substring(0, 3)}
                  </div>
                  <div className="text-left">
                    <p className={`text-sm font-bold tracking-wide ${isSelected ? 'text-indigo-900' : 'text-slate-700'}`}>{symbol}</p>
                    <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest">{isForex ? 'Forex' : 'Crypto'}</p>
                  </div>
                </div>
                <div className="text-right">
                  <p className={`text-sm font-mono font-bold ${isUp ? 'text-emerald-600' : 'text-rose-600'}`}>
                    ${price?.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) || '---'}
                  </p>
                  <p className={`text-[10px] font-bold flex items-center justify-end gap-0.5 ${isUp ? 'text-emerald-500' : 'text-rose-500'}`}>
                    {isUp ? <TrendingUp size={10} /> : <TrendingDown size={10} />}
                    {isUp ? 'Rise' : 'Fall'}
                  </p>
                </div>
              </button>
            );
          })}
        </nav>

        <div className="p-6 bg-slate-50/50 border-t border-slate-100">
          <button
            onClick={() => setShowModal(true)}
            className="w-full bg-white border border-slate-200 hover:border-indigo-500 text-slate-700 font-bold py-3 rounded-2xl text-sm transition-all flex items-center justify-center gap-2 shadow-sm hover:shadow-md group"
          >
            <Plus size={18} className="text-indigo-600 group-hover:rotate-90 transition-transform" />
            Add New Asset
          </button>
        </div>
      </aside>

      {/* Main Workspace */}
      <main className="flex-1 flex flex-col min-w-0 bg-white shadow-2xl relative z-10">
        {selectedChartSymbol ? (
          <>
            {/* Workspace Header */}
            <header className="px-8 py-5 border-b border-slate-100 flex items-center justify-between bg-white relative z-20">
              <div className="flex items-center gap-6">
                <div>
                  <h2 className="text-3xl font-black font-mono tracking-tighter text-slate-900">{selectedChartSymbol}</h2>
                  <div className="flex items-center gap-2 mt-1">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                    <span className="text-[10px] font-black uppercase tracking-widest text-slate-400">Real-time Terminal</span>
                  </div>
                </div>
                
                <div className="h-10 w-px bg-slate-100 mx-2" />

                <div className="flex items-baseline gap-2">
                  <p className="text-4xl font-light text-slate-800 tracking-tight">
                    ${prices[selectedChartSymbol]?.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-4">
                <div className="flex gap-1.5 bg-slate-50 p-1 rounded-xl border border-slate-100 shadow-inner">
                  {['line', 'candle', 'bar'].map(type => (
                    <button
                      key={type}
                      onClick={() => setChartType(type as 'line' | 'candle' | 'bar')}
                      className={`px-3 py-1.5 rounded-lg text-[10px] font-black uppercase tracking-widest transition-all ${
                        chartType === type 
                          ? 'bg-white text-indigo-700 shadow-sm border border-slate-100' 
                          : 'text-slate-400 hover:text-slate-600'
                      }`}
                    >
                      {type}
                    </button>
                  ))}
                </div>

                <div className="relative">
                  <button
                    onClick={() => setShowTfDropdown(!showTfDropdown)}
                    className="px-4 py-2 rounded-xl text-xs font-bold bg-white text-slate-700 border border-slate-200 hover:border-indigo-500 transition-all flex items-center gap-2 shadow-sm"
                  >
                    <Activity size={14} className="text-indigo-600" />
                    Timeframe: <span className="text-indigo-700">{selectedInterval}</span>
                    <ChevronDown size={14} className={`transition-transform ${showTfDropdown ? 'rotate-180' : ''}`} />
                  </button>
                  {showTfDropdown && (
                    <div className="absolute top-full mt-2 right-0 w-32 bg-white border border-slate-200 rounded-2xl shadow-xl z-50 overflow-hidden py-1.5">
                      {['1m', '5m', '15m', '30m', '1h', '4h', '1D'].map(tf => (
                        <button
                          key={tf}
                          onClick={() => { setSelectedInterval(tf); setShowTfDropdown(false); }}
                          className={`w-full px-4 py-2.5 text-left text-xs font-bold transition-all ${
                            selectedInterval === tf ? 'text-indigo-600 bg-indigo-50' : 'text-slate-500 hover:bg-slate-50'
                          }`}
                        >
                          {tf}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                <button
                  onClick={handleBacktest}
                  disabled={isBacktesting || !selectedChartSymbol || expandedChartData.length < 30}
                  className={`px-4 py-2 rounded-xl text-xs font-bold transition-all flex items-center gap-2 border shadow-sm ${
                    isBacktesting 
                      ? 'bg-slate-50 text-slate-400 border-slate-200' 
                      : 'bg-indigo-600 text-white border-indigo-500 hover:bg-indigo-700 shadow-indigo-100'
                  }`}
                >
                  {isBacktesting ? <div className="w-3 h-3 border-2 border-white/30 border-t-white rounded-full animate-spin" /> : <History size={14} />}
                  Backtest 30D
                </button>
              </div>
            </header>

            {/* Chart Area */}
            <div className="flex-1 relative bg-white overflow-hidden flex flex-col">
              {loadingHistory && (
                <div className="absolute inset-0 z-50 bg-white/60 backdrop-blur-sm flex items-center justify-center">
                  <div className="flex flex-col items-center gap-4">
                    <div className="w-12 h-12 border-4 border-slate-100 border-t-indigo-600 rounded-full animate-spin" />
                    <p className="text-xs font-bold uppercase tracking-widest text-slate-500">Syncing Market Data...</p>
                  </div>
                </div>
              )}

              {/* AI Signal Box (Floating) */}
              {aiSignal && (
                <div className="mx-8 mt-6 bg-white/95 backdrop-blur-md border border-slate-200 p-5 rounded-3xl shadow-xl z-30 flex flex-col gap-4">
                  <div className="flex justify-between items-center border-b border-slate-100 pb-3">
                    <div className="flex gap-8 items-center">
                      <div>
                        <p className="text-slate-400 text-[9px] uppercase font-black tracking-widest mb-1.5">AI Analysis</p>
                        <div className={`text-xl font-black italic tracking-tighter ${aiSignal.action.includes('BUY') ? 'text-emerald-600' : 'text-rose-600'}`}>
                          {aiSignal.action}
                        </div>
                      </div>
                      <div className="w-px h-8 bg-slate-100" />
                      <div>
                        <p className="text-slate-400 text-[9px] uppercase font-black tracking-widest mb-1.5">Signal Strength</p>
                        <div className="flex items-center gap-3">
                          <div className="w-32 h-1.5 bg-slate-100 rounded-full overflow-hidden">
                            <div className="h-full bg-indigo-600 transition-all duration-1000" style={{ width: `${aiSignal.confidence}%` }} />
                          </div>
                          <span className="font-mono font-bold text-slate-700 text-sm">{aiSignal.confidence}%</span>
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-4 bg-slate-50 px-4 py-2 rounded-2xl border border-slate-100">
                      <div className="text-right">
                        <p className="text-slate-400 text-[9px] uppercase font-black tracking-widest mb-0.5">TP Target</p>
                        <p className="font-mono text-emerald-600 font-bold">${aiSignal.tp.toLocaleString()}</p>
                      </div>
                      <div className="w-px h-6 bg-slate-200" />
                      <div className="text-right">
                        <p className="text-slate-400 text-[9px] uppercase font-black tracking-widest mb-0.5">SL Guard</p>
                        <p className="font-mono text-rose-600 font-bold">${aiSignal.sl.toLocaleString()}</p>
                      </div>
                    </div>
                  </div>
                  <p className="text-xs text-slate-600 leading-relaxed font-medium">
                    <span className="text-indigo-600 font-bold mr-2">RATIONALE:</span>
                    {aiSignal.rationale}
                  </p>
                </div>
              )}

              {/* The actual Recharts container */}
              <div className="flex-1 min-h-0 pt-4" onWheel={(e) => {
                if (activeLabelRef.current === null) return;
                const direction = e.deltaY < 0 ? 1 : -1;
                const zoomFactor = 0.15;
                const currentLeft = zoomLeft !== null ? (zoomLeft as number) : 0;
                const currentRight = zoomRight !== null ? (zoomRight as number) : expandedChartData.length - 1;
                const mouseIndex = activeLabelRef.current;
                const range = currentRight - currentLeft;
                const newRange = range * (1 - direction * zoomFactor);
                if (newRange < 10 && direction === 1) return;
                const ratio = range === 0 ? 0.5 : (mouseIndex - currentLeft) / range;
                let newLeft = Math.floor(mouseIndex - newRange * ratio);
                let newRight = Math.ceil(newLeft + newRange);
                setZoomLeft(Math.max(0, newLeft));
                setZoomRight(Math.min(expandedChartData.length - 1, newRight));
              }}>
                <ResponsiveContainer width="100%" height="100%">
                  <ComposedChart 
                    data={chartData}
                    margin={{ top: 20, right: 30, left: 20, bottom: 20 }}
                    onMouseDown={(e) => setRefAreaLeft(e?.activeLabel ?? null)}
                    onMouseMove={(e) => {
                      if (e?.activeLabel !== undefined) activeLabelRef.current = e.activeLabel as number;
                      if (refAreaLeft) setRefAreaRight(e?.activeLabel ?? null);
                    }}
                    onMouseLeave={() => { activeLabelRef.current = null; }}
                    onMouseUp={() => {
                      if (refAreaLeft === refAreaRight || refAreaRight === null || refAreaLeft === null) {
                        setRefAreaLeft(null); setRefAreaRight(null); return;
                      }
                      let [l, r] = [refAreaLeft, refAreaRight] as [number, number];
                      if (l > r) [l, r] = [r, l];
                      setZoomLeft(l); setZoomRight(r); setRefAreaLeft(null); setRefAreaRight(null);
                    }}
                  >
                    <CartesianGrid strokeDasharray="3 3" stroke="#f1f5f9" vertical={false} />
                    <XAxis dataKey="index" hide domain={[zoomLeft || 'auto', zoomRight || 'auto']} type="number" />
                    <YAxis domain={['auto', 'auto']} tick={{ fill: '#94a3b8', fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(v) => `$${v.toLocaleString()}`} width={80} />
                    <Tooltip contentStyle={{ borderRadius: '12px', border: 'none', boxShadow: '0 10px 15px -3px rgb(0 0 0 / 0.1)' }} />
                    {aiSignal && (
                      <>
                        <ReferenceLine y={aiSignal.sl} stroke="#f43f5e" strokeDasharray="4 4" label={{ value: 'SL', fill: '#f43f5e', fontSize: 10, fontWeight: 'bold' }} />
                        <ReferenceLine y={aiSignal.tp} stroke="#10b981" strokeDasharray="4 4" label={{ value: 'TP', fill: '#10b981', fontSize: 10, fontWeight: 'bold' }} />
                        <ReferenceLine y={aiSignal.entry} stroke="#6366f1" label={{ value: 'ENTRY', fill: '#6366f1', fontSize: 10, fontWeight: 'bold' }} />
                      </>
                    )}
                    {chartType === 'line' ? (
                      <Line type="monotone" dataKey="close" stroke="#6366f1" strokeWidth={3} dot={false} isAnimationActive={false} />
                    ) : (
                      <Bar dataKey="range" shape={(p: any) => <Candlestick {...p} type={chartType} />} isAnimationActive={false} />
                    )}
                    {refAreaLeft && refAreaRight && <ReferenceArea x1={refAreaLeft} x2={refAreaRight} fill="#6366f1" fillOpacity={0.05} />}
                    <Brush dataKey="index" height={30} stroke="#e2e8f0" fill="#f8fafc" travellerWidth={10} />
                  </ComposedChart>
                </ResponsiveContainer>
              </div>
            </div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center bg-slate-50">
            <div className="w-20 h-20 bg-white shadow-xl rounded-3xl flex items-center justify-center text-indigo-200 mb-6">
              <PieChart size={40} />
            </div>
            <h2 className="text-2xl font-black text-slate-800 tracking-tight">Welcome to Nexus Terminal</h2>
            <p className="text-slate-400 text-sm mt-3 font-medium">Select an asset from the sidebar to begin analysis</p>
          </div>
        )}
      </main>

      {/* Backtest & Modals (Rest unchanged logic) */}
      {backtestResult && (
        <div className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/40 backdrop-blur-md p-8" onClick={(e) => e.target === e.currentTarget && setBacktestResult(null)}>
          <div className="bg-white rounded-[40px] p-10 w-full max-w-2xl shadow-3xl relative max-h-[85vh] flex flex-col border border-slate-100">
            <button onClick={() => setBacktestResult(null)} className="absolute top-8 right-8 text-slate-400 hover:text-slate-900 transition-colors"><X size={24} /></button>
            <div className="mb-10">
              <div className="flex items-center gap-4 mb-3">
                <div className="p-3 bg-indigo-600 text-white rounded-2xl shadow-lg shadow-indigo-100"><History size={24} /></div>
                <h2 className="text-3xl font-black tracking-tight text-slate-900">Backtest Report</h2>
              </div>
              <p className="text-slate-400 text-sm font-bold uppercase tracking-widest">{backtestResult.symbol} • Last 1000 Candles</p>
            </div>
            <div className="grid grid-cols-2 gap-4 mb-10">
              <div className="bg-slate-50 p-6 rounded-3xl border border-slate-100 group hover:bg-white hover:shadow-xl transition-all duration-300">
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2">Net ROI</p>
                <p className={`text-4xl font-black tracking-tighter ${backtestResult.net_pnl_percent >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                  {backtestResult.net_pnl_percent >= 0 ? '+' : ''}{backtestResult.net_pnl_percent.toFixed(2)}%
                </p>
              </div>
              <div className="bg-slate-50 p-6 rounded-3xl border border-slate-100 group hover:bg-white hover:shadow-xl transition-all duration-300">
                <p className="text-[10px] font-black uppercase tracking-widest text-slate-400 mb-2">Win Rate</p>
                <p className="text-4xl font-black tracking-tighter text-indigo-600">{backtestResult.win_rate.toFixed(1)}%</p>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto custom-scrollbar pr-2">
              <div className="space-y-3">
                {backtestResult.trades.map((t, i) => (
                  <div key={i} className="bg-slate-50 border border-slate-100 rounded-2xl p-4 flex justify-between items-center hover:bg-white hover:shadow-lg transition-all border-l-4 border-l-transparent hover:border-l-indigo-500">
                    <div className="flex gap-4 items-center">
                      <div className={`w-10 h-10 rounded-xl flex items-center justify-center font-bold text-xs ${t.action === 'BUY' ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'}`}>{t.action}</div>
                      <div>
                        <p className="text-slate-900 font-bold text-sm">${t.entry_price.toLocaleString()} → ${t.exit_price.toLocaleString()}</p>
                        <p className="text-slate-400 text-[10px] font-bold uppercase tracking-widest">Outcome: {t.result}</p>
                      </div>
                    </div>
                    <p className={`font-black tracking-tight ${t.pnl_pct >= 0 ? 'text-emerald-600' : 'text-rose-600'}`}>
                      {t.pnl_pct >= 0 ? '+' : ''}{t.pnl_pct.toFixed(2)}%
                    </p>
                  </div>
                )).reverse()}
              </div>
            </div>
          </div>
        </div>
      )}

      {showModal && (
        <div className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/40 backdrop-blur-md" onClick={(e) => e.target === e.currentTarget && setShowModal(false)}>
          <div className="bg-white rounded-[40px] p-10 w-full max-w-md shadow-3xl relative border border-slate-100">
            <button onClick={() => setShowModal(false)} className="absolute top-8 right-8 text-slate-400 hover:text-slate-900 transition-colors"><X size={24} /></button>
            <div className="mb-8">
              <h2 className="text-2xl font-black text-slate-900 tracking-tight">Add New Asset</h2>
              <p className="text-slate-400 text-sm mt-2 font-medium">Enter a symbol from Binance or Forex (e.g., BTCUSDT, EURUSD)</p>
            </div>
            <input 
              ref={inputRef} type="text" placeholder="Symbol (e.g. XAUUSD)" 
              value={pairInput} onChange={(e) => { setPairInput(e.target.value.toUpperCase()); setAddError(''); }}
              onKeyDown={(e) => e.key === 'Enter' && handleAddPair()}
              className="w-full bg-slate-50 border border-slate-100 focus:ring-2 focus:ring-indigo-100 outline-none rounded-2xl px-6 py-4 font-bold text-slate-900 placeholder-slate-300 transition-all mb-4"
            />
            {addError && <p className="text-rose-500 text-xs font-bold mb-4">{addError}</p>}
            <button onClick={handleAddPair} disabled={addLoading} className="w-full bg-indigo-600 text-white font-black py-4 rounded-2xl shadow-xl shadow-indigo-100 hover:bg-indigo-700 transition-all">
              {addLoading ? 'Syncing...' : 'Track Asset'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default App;
