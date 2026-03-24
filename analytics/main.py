from fastapi import FastAPI
from pydantic import BaseModel
from fastapi.middleware.cors import CORSMiddleware
import numpy as np
import pandas as pd
from typing import List, Dict

app = FastAPI(title="Investment Tracker Analytics API")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

class PriceHistory(BaseModel):
    prices: List[float]

class Candle(BaseModel):
    open: float
    high: float
    low: float
    close: float
    timestamp: int

class SignalRequest(BaseModel):
    symbol: str
    candles: List[Candle]

class BacktestRequest(BaseModel):
    symbol: str
    candles: List[Candle]
    initial_capital: float = 10000.0

class PortfolioData(BaseModel):
    assets: Dict[str, PriceHistory]

@app.get("/")
def read_root():
    return {"status": "Analytics Service is running"}

@app.post("/risk_analysis")
def calculate_risk(portfolio: PortfolioData):
    results = {}
    for asset, history in portfolio.assets.items():
        if len(history.prices) < 2:
            continue
            
        # Calculate daily returns
        prices = np.array(history.prices)
        returns = np.diff(prices) / prices[:-1]
        
        # Volatility (Standard Deviation of returns)
        volatility = np.std(returns)
        
        # Value at Risk (VaR) 95%
        # Assuming normal distribution, VaR at 95% confidence level
        var_95 = np.percentile(returns, 5)
        
        # Expected Return
        expected_return = np.mean(returns)
        
        results[asset] = {
            "volatility": float(volatility),
            "VaR_95": float(var_95),
            "expected_return": float(expected_return)
        }
        
    return results

@app.post("/backtest")
def run_backtest(portfolio: PortfolioData, initial_capital: float = 10000.0, strategy: str = "buy_and_hold"):
    # Simple backtesting simulation
    # For now, assumes equal weight distribution of initial capital
    num_assets = len(portfolio.assets)
    if num_assets == 0:
        return {"error": "No assets provided"}
        
    capital_per_asset = initial_capital / num_assets
    final_value = 0
    asset_performance = {}
    
    for asset, history in portfolio.assets.items():
        if not history.prices:
            continue
            
        start_price = history.prices[0]
        end_price = history.prices[-1]
        
        units_bought = capital_per_asset / start_price
        asset_final_value = units_bought * end_price
        
        final_value += asset_final_value
        asset_performance[asset] = {
            "initial_value": capital_per_asset,
            "final_value": asset_final_value,
            "roi_percent": (asset_final_value - capital_per_asset) / capital_per_asset * 100
        }
        
    total_roi = (final_value - initial_capital) / initial_capital * 100
    
    return {
        "initial_capital": initial_capital,
        "final_value": final_value,
        "total_roi_percent": total_roi,
        "asset_performance": asset_performance
    }

@app.post("/analyze_signal")
def analyze_signal(request: SignalRequest):
    if len(request.candles) < 30:
        return {"error": "Insufficient data"}
        
    # Optimize memory by specifying dtypes
    df = pd.DataFrame([c.model_dump() for c in request.candles])
    for col in ['open', 'high', 'low', 'close']:
        df[col] = df[col].astype('float32')
        
    close = df['close']
    
    # 1. RSI Calculation (14-period)
    delta = close.diff()
    gain = (delta.where(delta > 0, 0)).rolling(window=14).mean()
    loss = (-delta.where(delta < 0, 0)).rolling(window=14).mean()
    rs = gain / loss
    df['rsi'] = (100 - (100 / (1 + rs))).astype('float32')
    
    # 2. Bollinger Bands (20-period, 2 std dev)
    ma20 = close.rolling(window=20).mean()
    std20 = close.rolling(window=20).std()
    df['upper_band'] = (ma20 + (std20 * 2)).astype('float32')
    df['lower_band'] = (ma20 - (std20 * 2)).astype('float32')
    
    # 3. EMA & ATR for SL/TP
    df['ema20'] = close.ewm(span=20, adjust=False).mean().astype('float32')
    df['ema50'] = close.ewm(span=50, adjust=False).mean().astype('float32')
    
    tr = pd.concat([
        df['high'] - df['low'], 
        (df['high'] - df['close'].shift()).abs(), 
        (df['low'] - df['close'].shift()).abs()
    ], axis=1).max(axis=1)
    df['atr'] = tr.rolling(window=14).mean().astype('float32')
    
    # Final Analysis (using the latest candle)
    latest = df.iloc[-1]
    
    rsi = latest['rsi']
    price = latest['close']
    atr = latest['atr']
    
    trend = "UP" if latest['ema20'] > latest['ema50'] else "DOWN"
    confidence = 50
    reasons = []
    
    # Trend alignment logic
    reasons.append(f"EMA 20/50 indicates an {trend.lower()}trend.")
    confidence += 10
        
    # RSI logic
    if rsi < 30:
        confidence += 20
        reasons.append(f"RSI is oversold ({rsi:.1f}), potential reversal upward.")
    elif rsi > 70:
        confidence += 20
        reasons.append(f"RSI is overbought ({rsi:.1f}), potential reversal downward.")
    
    # Bollinger Band logic
    if price <= latest['lower_band']:
        confidence += 15
        reasons.append("Price is touching the lower Bollinger Band.")
    elif price >= latest['upper_band']:
        confidence += 15
        reasons.append("Price is touching the upper Bollinger Band.")
        
    # Final Action
    if trend == "UP" and rsi < 50:
        action = "BUY (LONG)"
    elif trend == "DOWN" and rsi > 50:
        action = "SELL (SHORT)"
    elif rsi < 30:
        action = "BUY (LONG)"
    elif rsi > 70:
        action = "SELL (SHORT)"
    else:
        action = "WAIT / NEUTRAL"
        confidence = 30
        reasons.append("Signals are mixed or consolidating.")

    # TP/SL Calculation
    offset = atr * 2.0
    reward = atr * 3.0
    
    if "BUY" in action:
        tp = price + reward
        sl = price - offset
    elif "SELL" in action:
        tp = price - reward
        sl = price + offset
    else:
        tp = price + reward
        sl = price - offset

    return {
        "symbol": request.symbol,
        "trend": trend,
        "action": action,
        "entry": float(price),
        "tp": float(tp),
        "sl": float(sl),
        "confidence": min(confidence, 98),
        "rationale": " ".join(reasons)
    }

@app.post("/backtest_signal")
def backtest_signal(request: BacktestRequest):
    if len(request.candles) < 50:
        return {"error": "Insufficient data for backtest (minimum 50 candles required)"}
        
    # Use generators or optimized DataFrame creation
    df = pd.DataFrame([c.model_dump() for c in request.candles])
    for col in ['open', 'high', 'low', 'close']:
        df[col] = df[col].astype('float32')
    
    close = df['close']
    delta = close.diff()
    gain = (delta.where(delta > 0, 0)).rolling(window=14).mean()
    loss = (-delta.where(delta < 0, 0)).rolling(window=14).mean()
    df['rsi'] = (100 - (100 / (1 + (gain / loss)))).astype('float32')
    
    ma20 = close.rolling(window=20).mean()
    std20 = close.rolling(window=20).std()
    df['upper_band'] = (ma20 + (std20 * 2)).astype('float32')
    df['lower_band'] = (ma20 - (std20 * 2)).astype('float32')
    
    df['ema20'] = close.ewm(span=20, adjust=False).mean().astype('float32')
    df['ema50'] = close.ewm(span=50, adjust=False).mean().astype('float32')
    
    tr = pd.concat([
        df['high'] - df['low'], 
        (df['high'] - df['close'].shift()).abs(), 
        (df['low'] - df['close'].shift()).abs()
    ], axis=1).max(axis=1)
    df['atr'] = tr.rolling(window=14).mean().astype('float32')
    
    # Simulation variables
    trades = []
    current_trade = None
    capital = request.initial_capital
    
    # Vectorized signal generation for entry (faster and less RAM than loop if done right, 
    # but here we keep the loop for logic clarity but optimize the lookup)
    # Convert to numpy for faster iteration
    data_np = df[['close', 'rsi', 'ema20', 'ema50', 'atr', 'high', 'low', 'timestamp']].to_numpy()
    
    for i in range(30, len(data_np)):
        row = data_np[i]
        price, rsi, ema20, ema50, atr, high, low, timestamp = row
        
        if current_trade is None:
            trend = "UP" if ema20 > ema50 else "DOWN"
            
            action = None
            if trend == "UP" and rsi < 50: action = "BUY"
            elif trend == "DOWN" and rsi > 50: action = "SELL"
            elif rsi < 30: action = "BUY"
            elif rsi > 70: action = "SELL"
            
            if action:
                offset = atr * 2.0
                reward = atr * 3.0
                tp = price + reward if action == "BUY" else price - reward
                sl = price - offset if action == "BUY" else price + offset
                
                current_trade = {
                    "entry_index": i,
                    "entry_price": float(price),
                    "action": action,
                    "tp": float(tp),
                    "sl": float(sl),
                    "timestamp": int(timestamp)
                }
        else:
            hit = None
            exit_price = 0
            
            if current_trade['action'] == "BUY":
                if high >= current_trade['tp']:
                    hit = "TP"; exit_price = current_trade['tp']
                elif low <= current_trade['sl']:
                    hit = "SL"; exit_price = current_trade['sl']
            else: # SELL
                if low <= current_trade['tp']:
                    hit = "TP"; exit_price = current_trade['tp']
                elif high >= current_trade['sl']:
                    hit = "SL"; exit_price = current_trade['sl']
                    
            if hit:
                pnl_pct = (exit_price - current_trade['entry_price']) / current_trade['entry_price'] if current_trade['action'] == "BUY" else (current_trade['entry_price'] - exit_price) / current_trade['entry_price']
                pnl_amount = capital * pnl_pct
                capital += pnl_amount
                
                trades.append({
                    **current_trade,
                    "exit_price": float(exit_price),
                    "exit_index": i,
                    "exit_timestamp": int(timestamp),
                    "result": hit,
                    "pnl_pct": float(pnl_pct * 100),
                    "pnl_amount": float(pnl_amount)
                })
                current_trade = None

    # Summary Stats
    total_trades = len(trades)
    winning_trades = len([t for t in trades if t['result'] == 'TP'])
    win_rate = (winning_trades / total_trades * 100) if total_trades > 0 else 0
    net_pnl = capital - request.initial_capital
    roi = (net_pnl / request.initial_capital) * 100
    
    return {
        "symbol": request.symbol,
        "initial_capital": request.initial_capital,
        "final_capital": float(capital),
        "total_trades": total_trades,
        "win_rate": float(win_rate),
        "net_pnl_percent": float(roi),
        "trades": trades
    }
