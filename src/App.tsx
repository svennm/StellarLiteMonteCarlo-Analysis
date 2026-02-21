import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { 
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip as RechartsTooltip, ResponsiveContainer, ReferenceLine, AreaChart, Area
} from 'recharts';
import { 
  Settings, Play, RefreshCw, TrendingUp, AlertTriangle, ShieldAlert, 
  Activity, BarChart3, Info, CheckCircle2, XCircle, DollarSign,
  Briefcase, Lock
} from 'lucide-react';

// --- Types ---

interface PropFirmRules {
  initialBalance: number;
  profitTargetPercent: number;
  maxTotalDrawdownPercent: number;
  maxDailyDrawdownPercent: number;
  maxTradingDays: number; // 0 for unlimited
}

interface FxPair {
  id: number;
  name: string;
  winRate: number; // percentage 0-100
  riskReward: number; // e.g. 2.0
  riskPerTrade: number; // percentage of current balance (or static based on checkbox)
  tradesPerDay: number; // average frequency
  isActive: boolean;
}

interface SimulationResult {
  id: number;
  status: 'passed' | 'failed_total_dd' | 'failed_daily_dd' | 'timeout' | 'ongoing';
  finalBalance: number;
  maxDrawdown: number;
  maxDailyDrawdown: number;
  equityCurve: { day: number; balance: number }[];
  daysTaken: number;
}

interface SimulationStats {
  passRate: number;
  failRateTotalDD: number;
  failRateDailyDD: number;
  failRateTimeout: number;
  medianBalance: number;
  averageDrawdown: number;
  bestCase: number;
  worstCase: number;
}

// --- Components ---

const Card = ({ children, className = "" }: { children: React.ReactNode; className?: string }) => (
  <div className={`bg-slate-800 border border-slate-700 rounded-lg shadow-sm ${className}`}>
    {children}
  </div>
);

const InputGroup = ({ label, value, onChange, type = "number", step = "0.1", suffix, tooltip }: any) => (
  <div className="flex flex-col space-y-1 mb-3">
    <div className="flex items-center justify-between">
      <label className="text-xs font-medium text-slate-400 flex items-center gap-1">
        {label}
        {tooltip && <Info size={12} className="text-slate-500 cursor-help" title={tooltip} />}
      </label>
    </div>
    <div className="relative">
      <input
        type={type}
        step={step}
        value={value}
        onChange={(e) => onChange(parseFloat(e.target.value) || 0)}
        className="w-full bg-slate-900 border border-slate-700 rounded px-3 py-2 text-sm text-slate-100 focus:ring-2 focus:ring-blue-500 focus:border-transparent transition-all"
      />
      {suffix && (
        <span className="absolute right-3 top-2 text-xs text-slate-500">{suffix}</span>
      )}
    </div>
  </div>
);

export default function FXOptimizer() {
  // --- State ---

  const [activeTab, setActiveTab] = useState<'config' | 'results'>('config');
  const [isSimulating, setIsSimulating] = useState(false);
  
  // Prop Firm Constraints
  const [rules, setRules] = useState<PropFirmRules>({
    initialBalance: 100000,
    profitTargetPercent: 8,
    maxTotalDrawdownPercent: 10,
    maxDailyDrawdownPercent: 5,
    maxTradingDays: 30,
  });

  // Strategy / Portfolio
  const [pairs, setPairs] = useState<FxPair[]>([
    { id: 1, name: 'EURUSD', winRate: 45, riskReward: 2.0, riskPerTrade: 1.0, tradesPerDay: 0.8, isActive: true },
    { id: 2, name: 'GBPUSD', winRate: 40, riskReward: 2.5, riskPerTrade: 1.0, tradesPerDay: 0.5, isActive: true },
    { id: 3, name: 'USDJPY', winRate: 50, riskReward: 1.5, riskPerTrade: 0.5, tradesPerDay: 1.0, isActive: true },
    { id: 4, name: 'XAUUSD', winRate: 35, riskReward: 3.0, riskPerTrade: 0.5, tradesPerDay: 0.4, isActive: true },
    { id: 5, name: 'US30', winRate: 40, riskReward: 2.0, riskPerTrade: 0.5, tradesPerDay: 0.5, isActive: false },
  ]);

  // Sim Settings
  const [simCount, setSimCount] = useState(500);
  const [staticRisk, setStaticRisk] = useState(true); // true = risk % of initial, false = risk % of current

  // Results
  const [results, setResults] = useState<SimulationResult[]>([]);
  const [stats, setStats] = useState<SimulationStats | null>(null);

  // --- Logic ---

  const updatePair = (id: number, field: keyof FxPair, value: any) => {
    setPairs(pairs.map(p => p.id === id ? { ...p, [field]: value } : p));
  };

  const runSimulation = useCallback(async () => {
    setIsSimulating(true);
    setResults([]);
    setActiveTab('results');

    // Yield control to UI to show loading state
    await new Promise(resolve => setTimeout(resolve, 100));

    const activePairs = pairs.filter(p => p.isActive);
    if (activePairs.length === 0) {
      alert("Please activate at least one currency pair.");
      setIsSimulating(false);
      return;
    }

    const newResults: SimulationResult[] = [];
    const profitTarget = rules.initialBalance * (1 + rules.profitTargetPercent / 100);
    const maxTotalLossLevel = rules.initialBalance * (1 - rules.maxTotalDrawdownPercent / 100);
    const maxDailyLossAmount = rules.initialBalance * (rules.maxDailyDrawdownPercent / 100);

    // Run N simulations
    for (let i = 0; i < simCount; i++) {
      let currentBalance = rules.initialBalance;
      let maxBalance = rules.initialBalance; // High water mark for some trailing DD calculations, though prop firms usually use static or initial based. We'll use Static Total DD based on initial.
      let day = 0;
      let maxDD = 0;
      let maxDailyDD = 0;
      let status: SimulationResult['status'] = 'ongoing';
      const equityCurve = [{ day: 0, balance: rules.initialBalance }];

      // Simulation loop (Day by Day)
      // Limit days to maxTradingDays or a reasonable cap (e.g. 100) if unlimited
      const limitDays = rules.maxTradingDays > 0 ? rules.maxTradingDays : 100;

      while (day < limitDays) {
        day++;
        const dayStartBalance = currentBalance;
        let dailyPnL = 0;

        // Determine trades for the day for each pair
        for (const pair of activePairs) {
          // Poisson distribution approximation for number of trades
          // Simple check: how many trades happen today?
          // We'll treat tradesPerDay as a probability if < 1, or multiple trades if >= 1
          
          let tradesToday = 0;
          if (Math.random() < (pair.tradesPerDay % 1)) {
            tradesToday += 1;
          }
          tradesToday += Math.floor(pair.tradesPerDay);

          for (let t = 0; t < tradesToday; t++) {
            // Determine Win/Loss
            const isWin = Math.random() * 100 < pair.winRate;
            
            // Calculate Risk Amount
            const riskAmount = staticRisk 
              ? rules.initialBalance * (pair.riskPerTrade / 100)
              : currentBalance * (pair.riskPerTrade / 100);

            const tradePnL = isWin ? riskAmount * pair.riskReward : -riskAmount;
            
            dailyPnL += tradePnL;
            currentBalance += tradePnL;
            
            // Check Daily DD immediately within the day (intraday checks)
            if (dayStartBalance - currentBalance > maxDailyLossAmount) {
              status = 'failed_daily_dd';
              break;
            }

            // Check Total DD
            if (currentBalance < maxTotalLossLevel) {
              status = 'failed_total_dd';
              break;
            }
          }
          if (status !== 'ongoing') break;
        }

        const currentDailyDD = Math.max(0, dayStartBalance - currentBalance);
        if (currentDailyDD > maxDailyDD) maxDailyDD = currentDailyDD;

        if (currentBalance < maxTotalLossLevel) status = 'failed_total_dd';
        if (dayStartBalance - currentBalance > maxDailyLossAmount) status = 'failed_daily_dd';
        
        // Track stats
        const currentTotalDD = rules.initialBalance - currentBalance;
        if (currentTotalDD > maxDD) maxDD = currentTotalDD;

        equityCurve.push({ day, balance: currentBalance });

        // Check Targets
        if (currentBalance >= profitTarget) {
          status = 'passed';
          break;
        }
        
        if (status !== 'ongoing') break;
      }

      // Check timeout
      if (status === 'ongoing') {
        status = 'timeout';
      }

      newResults.push({
        id: i,
        status,
        finalBalance: currentBalance,
        maxDrawdown: maxDD,
        maxDailyDrawdown: maxDailyDD,
        equityCurve,
        daysTaken: day
      });
    }

    setResults(newResults);
    calculateStats(newResults);
    setIsSimulating(false);
  }, [rules, pairs, simCount, staticRisk]);

  const calculateStats = (sims: SimulationResult[]) => {
    const passed = sims.filter(s => s.status === 'passed').length;
    const failedTotal = sims.filter(s => s.status === 'failed_total_dd').length;
    const failedDaily = sims.filter(s => s.status === 'failed_daily_dd').length;
    const timedOut = sims.filter(s => s.status === 'timeout').length;
    
    const balances = sims.map(s => s.finalBalance).sort((a, b) => a - b);
    const medianBalance = balances[Math.floor(balances.length / 2)];
    
    // Avg max drawdown %
    const avgDD = sims.reduce((acc, curr) => acc + (curr.maxDrawdown / rules.initialBalance * 100), 0) / sims.length;

    setStats({
      passRate: (passed / sims.length) * 100,
      failRateTotalDD: (failedTotal / sims.length) * 100,
      failRateDailyDD: (failedDaily / sims.length) * 100,
      failRateTimeout: (timedOut / sims.length) * 100,
      medianBalance,
      averageDrawdown: avgDD,
      bestCase: balances[balances.length - 1],
      worstCase: balances[0]
    });
  };

  // --- Computed ---

  const formatCurrency = (val: number) => {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(val);
  };

  const getStatusColor = (status: string) => {
    switch (status) {
      case 'passed': return '#10b981'; // emerald-500
      case 'failed_total_dd': return '#ef4444'; // red-500
      case 'failed_daily_dd': return '#f59e0b'; // amber-500
      default: return '#64748b'; // slate-500
    }
  };

  // Memoize charts to prevent heavy re-renders
  const SampleChart = useMemo(() => {
    if (results.length === 0) return null;
    // Take first 30 sims only for clarity
    const sampleResults = results.slice(0, 30);
    
    return (
      <ResponsiveContainer width="100%" height={300}>
        <LineChart>
          <CartesianGrid strokeDasharray="3 3" stroke="#334155" />
          <XAxis dataKey="day" type="number" allowDecimals={false} stroke="#94a3b8" />
          <YAxis domain={['auto', 'auto']} stroke="#94a3b8" tickFormatter={(val) => `${(val/1000).toFixed(0)}k`} />
          <RechartsTooltip 
            contentStyle={{ backgroundColor: '#1e293b', borderColor: '#334155', color: '#f1f5f9' }}
            formatter={(value: any) => formatCurrency(value)}
            labelFormatter={(label) => `Day ${label}`}
          />
          <ReferenceLine y={rules.initialBalance * (1 + rules.profitTargetPercent/100)} stroke="#10b981" strokeDasharray="5 5" label={{ value: "Target", fill: "#10b981", position: "insideBottomRight" }} />
          <ReferenceLine y={rules.initialBalance * (1 - rules.maxTotalDrawdownPercent/100)} stroke="#ef4444" strokeDasharray="5 5" label={{ value: "Max DD", fill: "#ef4444", position: "insideTopRight" }} />
          {sampleResults.map((sim, idx) => (
            <Line 
              key={sim.id} 
              data={sim.equityCurve} 
              type="monotone" 
              dataKey="balance" 
              stroke={getStatusColor(sim.status)} 
              strokeWidth={1}
              dot={false}
              opacity={0.6}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    );
  }, [results, rules]);

  // --- Render ---

  return (
    <div className="min-h-screen bg-slate-950 text-slate-100 font-sans selection:bg-blue-500 selection:text-white pb-20">
      
      {/* Header */}
      <header className="bg-slate-900 border-b border-slate-800 sticky top-0 z-20">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-blue-600 rounded-lg shadow-lg shadow-blue-900/20">
              <Activity className="text-white" size={20} />
            </div>
            <h1 className="text-xl font-bold bg-clip-text text-transparent bg-gradient-to-r from-white to-slate-400">
              FX Prop Optimizer
            </h1>
          </div>
          <div className="flex items-center gap-2">
            <button 
              onClick={() => setActiveTab('config')}
              className={`px-4 py-2 rounded-md text-sm font-medium transition-colors ${activeTab === 'config' ? 'bg-slate-800 text-blue-400' : 'text-slate-400 hover:text-slate-200'}`}
            >
              Configuration
            </button>
            <button 
              onClick={() => setActiveTab('results')}
              className={`px-4 py-2 rounded-md text-sm font-medium transition-colors ${activeTab === 'results' ? 'bg-slate-800 text-blue-400' : 'text-slate-400 hover:text-slate-200'}`}
              disabled={results.length === 0}
            >
              Results
            </button>
          </div>
        </div>
      </header>

      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        
        {/* CONFIGURATION VIEW */}
        <div className={activeTab === 'config' ? 'block' : 'hidden'}>
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            
            {/* Left Column: Rules & Settings */}
            <div className="lg:col-span-4 space-y-6">
              <Card className="p-6">
                <h3 className="text-lg font-semibold flex items-center gap-2 mb-4 text-blue-400">
                  <ShieldAlert size={20} />
                  Prop Firm Constraints
                </h3>
                <InputGroup 
                  label="Initial Balance ($)" 
                  value={rules.initialBalance} 
                  onChange={(v: number) => setRules({...rules, initialBalance: v})}
                  step="1000"
                />
                <div className="grid grid-cols-2 gap-4">
                  <InputGroup 
                    label="Profit Target (%)" 
                    value={rules.profitTargetPercent} 
                    onChange={(v: number) => setRules({...rules, profitTargetPercent: v})}
                    suffix="%"
                  />
                  <InputGroup 
                    label="Max Time (Days)" 
                    value={rules.maxTradingDays} 
                    onChange={(v: number) => setRules({...rules, maxTradingDays: v})}
                    suffix="Days"
                    tooltip="0 for Unlimited"
                  />
                </div>
                <div className="grid grid-cols-2 gap-4">
                  <InputGroup 
                    label="Max Total DD (%)" 
                    value={rules.maxTotalDrawdownPercent} 
                    onChange={(v: number) => setRules({...rules, maxTotalDrawdownPercent: v})}
                    suffix="%"
                    tooltip="Usually 10%"
                  />
                  <InputGroup 
                    label="Max Daily DD (%)" 
                    value={rules.maxDailyDrawdownPercent} 
                    onChange={(v: number) => setRules({...rules, maxDailyDrawdownPercent: v})}
                    suffix="%"
                    tooltip="Usually 5%"
                  />
                </div>
              </Card>

              <Card className="p-6">
                <h3 className="text-lg font-semibold flex items-center gap-2 mb-4 text-purple-400">
                  <Settings size={20} />
                  Simulation Settings
                </h3>
                <InputGroup 
                  label="Number of Simulations" 
                  value={simCount} 
                  onChange={(v: number) => setSimCount(v)}
                  step="100"
                  tooltip="Higher = More accurate but slower"
                />
                <div className="flex items-center justify-between py-2">
                  <label className="text-sm font-medium text-slate-300">Risk Calculation</label>
                  <div className="flex bg-slate-900 rounded p-1 border border-slate-700">
                    <button 
                      onClick={() => setStaticRisk(true)}
                      className={`px-3 py-1 text-xs rounded transition-colors ${staticRisk ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'}`}
                    >
                      Static
                    </button>
                    <button 
                      onClick={() => setStaticRisk(false)}
                      className={`px-3 py-1 text-xs rounded transition-colors ${!staticRisk ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-white'}`}
                    >
                      Compound
                    </button>
                  </div>
                </div>
                <p className="text-xs text-slate-500 mt-2">
                  {staticRisk ? 'Risk % is calculated based on Initial Balance.' : 'Risk % is calculated based on Current Equity.'}
                </p>
                
                <button 
                  onClick={runSimulation}
                  disabled={isSimulating}
                  className="w-full mt-6 bg-gradient-to-r from-blue-600 to-indigo-600 hover:from-blue-500 hover:to-indigo-500 text-white font-bold py-3 px-4 rounded-lg shadow-lg shadow-blue-900/30 flex items-center justify-center gap-2 transition-all transform active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {isSimulating ? <RefreshCw className="animate-spin" /> : <Play fill="currentColor" />}
                  {isSimulating ? 'Simulating...' : 'Run Optimization'}
                </button>
              </Card>
            </div>

            {/* Right Column: FX Pairs Config */}
            <div className="lg:col-span-8">
              <Card className="p-6 h-full">
                <h3 className="text-lg font-semibold flex items-center gap-2 mb-6 text-emerald-400">
                  <Briefcase size={20} />
                  Strategy Portfolio (5 Pairs)
                </h3>
                
                <div className="space-y-4">
                  {pairs.map((pair) => (
                    <div 
                      key={pair.id} 
                      className={`relative border rounded-lg p-4 transition-all ${pair.isActive ? 'bg-slate-900/50 border-slate-600' : 'bg-slate-900/20 border-slate-800 opacity-60'}`}
                    >
                      <div className="flex items-center justify-between mb-4">
                        <div className="flex items-center gap-3">
                          <input 
                            type="checkbox" 
                            checked={pair.isActive}
                            onChange={(e) => updatePair(pair.id, 'isActive', e.target.checked)}
                            className="w-4 h-4 rounded border-slate-600 text-blue-600 focus:ring-blue-500 bg-slate-800"
                          />
                          <input 
                            type="text" 
                            value={pair.name}
                            onChange={(e) => updatePair(pair.id, 'name', e.target.value)}
                            className="bg-transparent border-b border-transparent hover:border-slate-600 focus:border-blue-500 outline-none font-bold text-slate-200 w-24"
                          />
                        </div>
                        {pair.isActive && (
                          <div className="text-xs text-slate-500">
                             Exp. Value: <span className={((pair.winRate/100 * pair.riskReward) - (1 - pair.winRate/100)) > 0 ? "text-emerald-400" : "text-red-400"}>
                               {(((pair.winRate/100 * pair.riskReward) - (1 - pair.winRate/100)) * pair.riskPerTrade).toFixed(2)}%
                             </span> / trade
                          </div>
                        )}
                      </div>

                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                        <div>
                          <label className="block text-xs text-slate-400 mb-1">Win Rate (%)</label>
                          <input 
                            type="number" 
                            value={pair.winRate} 
                            onChange={(e) => updatePair(pair.id, 'winRate', parseFloat(e.target.value))}
                            className="w-full bg-slate-800 border border-slate-700 rounded px-2 py-1 text-sm text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-slate-400 mb-1">Reward:Risk</label>
                          <input 
                            type="number" 
                            value={pair.riskReward} 
                            step="0.1"
                            onChange={(e) => updatePair(pair.id, 'riskReward', parseFloat(e.target.value))}
                            className="w-full bg-slate-800 border border-slate-700 rounded px-2 py-1 text-sm text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-slate-400 mb-1">Risk (%)</label>
                          <input 
                            type="number" 
                            value={pair.riskPerTrade} 
                            step="0.1"
                            onChange={(e) => updatePair(pair.id, 'riskPerTrade', parseFloat(e.target.value))}
                            className="w-full bg-slate-800 border border-slate-700 rounded px-2 py-1 text-sm text-white"
                          />
                        </div>
                        <div>
                          <label className="block text-xs text-slate-400 mb-1">Trades/Day</label>
                          <input 
                            type="number" 
                            value={pair.tradesPerDay} 
                            step="0.1"
                            onChange={(e) => updatePair(pair.id, 'tradesPerDay', parseFloat(e.target.value))}
                            className="w-full bg-slate-800 border border-slate-700 rounded px-2 py-1 text-sm text-white"
                          />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          </div>
        </div>

        {/* RESULTS VIEW */}
        <div className={activeTab === 'results' ? 'block' : 'hidden'}>
          {results.length === 0 ? (
            <div className="flex flex-col items-center justify-center h-96 text-slate-500">
              <BarChart3 size={64} strokeWidth={1} className="mb-4 text-slate-700" />
              <p className="text-lg">No simulation results yet.</p>
              <button onClick={() => setActiveTab('config')} className="text-blue-400 hover:underline mt-2">Configure Strategy</button>
            </div>
          ) : (
            <div className="space-y-6">
              
              {/* KPI Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
                <Card className="p-5 border-l-4 border-l-emerald-500">
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="text-slate-400 text-sm font-medium">Pass Rate</p>
                      <h2 className="text-3xl font-bold text-emerald-400">{stats?.passRate.toFixed(1)}%</h2>
                    </div>
                    <CheckCircle2 className="text-emerald-500 opacity-50" size={24} />
                  </div>
                  <p className="text-xs text-slate-500 mt-2">Reached target without violation</p>
                </Card>

                <Card className="p-5 border-l-4 border-l-red-500">
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="text-slate-400 text-sm font-medium">Risk of Ruin (Total)</p>
                      <h2 className="text-3xl font-bold text-red-400">{stats?.failRateTotalDD.toFixed(1)}%</h2>
                    </div>
                    <XCircle className="text-red-500 opacity-50" size={24} />
                  </div>
                  <p className="text-xs text-slate-500 mt-2">Hit Max Total Drawdown</p>
                </Card>

                <Card className="p-5 border-l-4 border-l-amber-500">
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="text-slate-400 text-sm font-medium">Daily DD Fail</p>
                      <h2 className="text-3xl font-bold text-amber-400">{stats?.failRateDailyDD.toFixed(1)}%</h2>
                    </div>
                    <AlertTriangle className="text-amber-500 opacity-50" size={24} />
                  </div>
                  <p className="text-xs text-slate-500 mt-2">Hit Max Daily Drawdown</p>
                </Card>

                <Card className="p-5 border-l-4 border-l-blue-500">
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="text-slate-400 text-sm font-medium">Median Profit</p>
                      <h2 className="text-2xl font-bold text-blue-400">{formatCurrency((stats?.medianBalance || 0) - rules.initialBalance)}</h2>
                    </div>
                    <DollarSign className="text-blue-500 opacity-50" size={24} />
                  </div>
                  <p className="text-xs text-slate-500 mt-2">Median Outcome (if passed/survived)</p>
                </Card>
              </div>

              {/* Main Chart */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <Card className="lg:col-span-2 p-6">
                  <h3 className="text-lg font-semibold text-slate-200 mb-6 flex items-center justify-between">
                    <span>Monte Carlo Equity Paths (Sample)</span>
                    <span className="text-xs font-normal text-slate-500 bg-slate-900 px-2 py-1 rounded">Showing first 30 simulations</span>
                  </h3>
                  {SampleChart}
                </Card>

                <Card className="p-6">
                  <h3 className="text-lg font-semibold text-slate-200 mb-4">Outcome Distribution</h3>
                  <div className="space-y-4">
                     <div className="space-y-2">
                       <div className="flex justify-between text-sm">
                         <span className="text-emerald-400">Passed</span>
                         <span className="text-slate-300">{stats?.passRate.toFixed(1)}%</span>
                       </div>
                       <div className="w-full bg-slate-900 rounded-full h-2">
                         <div className="bg-emerald-500 h-2 rounded-full" style={{ width: `${stats?.passRate}%` }}></div>
                       </div>
                     </div>

                     <div className="space-y-2">
                       <div className="flex justify-between text-sm">
                         <span className="text-red-400">Total DD Fail</span>
                         <span className="text-slate-300">{stats?.failRateTotalDD.toFixed(1)}%</span>
                       </div>
                       <div className="w-full bg-slate-900 rounded-full h-2">
                         <div className="bg-red-500 h-2 rounded-full" style={{ width: `${stats?.failRateTotalDD}%` }}></div>
                       </div>
                     </div>

                     <div className="space-y-2">
                       <div className="flex justify-between text-sm">
                         <span className="text-amber-400">Daily DD Fail</span>
                         <span className="text-slate-300">{stats?.failRateDailyDD.toFixed(1)}%</span>
                       </div>
                       <div className="w-full bg-slate-900 rounded-full h-2">
                         <div className="bg-amber-500 h-2 rounded-full" style={{ width: `${stats?.failRateDailyDD}%` }}></div>
                       </div>
                     </div>

                     <div className="space-y-2">
                       <div className="flex justify-between text-sm">
                         <span className="text-slate-400">Timeout (Time Limit)</span>
                         <span className="text-slate-300">{stats?.failRateTimeout.toFixed(1)}%</span>
                       </div>
                       <div className="w-full bg-slate-900 rounded-full h-2">
                         <div className="bg-slate-600 h-2 rounded-full" style={{ width: `${stats?.failRateTimeout}%` }}></div>
                       </div>
                     </div>
                  </div>
                  
                  <div className="mt-8 pt-6 border-t border-slate-700">
                    <h4 className="text-sm font-medium text-slate-300 mb-2">Detailed Stats</h4>
                    <div className="grid grid-cols-2 gap-y-2 text-sm">
                      <span className="text-slate-500">Best Case:</span>
                      <span className="text-emerald-400 text-right">{formatCurrency(stats?.bestCase || 0)}</span>
                      
                      <span className="text-slate-500">Worst Case:</span>
                      <span className="text-red-400 text-right">{formatCurrency(stats?.worstCase || 0)}</span>
                      
                      <span className="text-slate-500">Avg Drawdown:</span>
                      <span className="text-amber-400 text-right">{(stats?.averageDrawdown || 0).toFixed(2)}%</span>
                    </div>
                  </div>
                </Card>
              </div>

            </div>
          )}
        </div>
      </main>
    </div>
  );
}