// Runs the real sync code from index.html against a fake account database.
import fs from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const source = html.slice(html.indexOf('// ==================== DB HELPERS'), html.indexOf('// ==================== TABS ='));

function makeServer() {
  const server = { rows: new Map(), fail: false, writes: 0 };
  const id = (u, k) => u + '|' + k;
  server.from = () => {
    const filters = {};
    let op = 'select';
    let payload;
    const run = async () => {
      await new Promise(r => setTimeout(r, 1));
      if (server.fail) return { data: null, error: { message: 'offline' } };
      if (op === 'select') return { data: [...server.rows].filter(([k]) => k.startsWith(filters.user_id + '|')).map(([k, v]) => ({ key: k.split('|')[1], value: JSON.parse(v) })), error: null };
      server.writes++;
      if (op === 'delete') server.rows.delete(id(filters.user_id, filters.key));
      else server.rows.set(id(payload.user_id, payload.key), JSON.stringify(payload.value));
      return { error: null };
    };
    const q = {
      select: () => q, delete: () => { op = 'delete'; return q; },
      upsert: row => { op = 'upsert'; payload = row; return q; },
      eq: (c, v) => { filters[c] = v; return q; },
      then: (a, b) => run().then(a, b),
    };
    return q;
  };
  server.get = (u, k) => server.rows.has(id(u, k)) ? JSON.parse(server.rows.get(id(u, k))) : undefined;
  server.put = (u, k, v) => server.rows.set(id(u, k), JSON.stringify(v));
  return server;
}

function makeDevice(server, stored = {}) {
  const store = new Map(Object.entries(stored).map(([k, v]) => ['td_' + k, JSON.stringify(v)]));
  const status = { style: {}, textContent: '' };
  const ctx = vm.createContext({
    console: { warn() {} }, setTimeout, SUPABASE_ENABLED: true, _supabase: server, currentUser: null,
    window: { addEventListener() {} },
    document: { getElementById: x => x === 'sync-status' ? status : null },
    localStorage: { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
    getStoredKey: () => '', normalizePortfolioSim() {},
    watchlist: [], trades: [], paperData: null, clsNotes: [], _quizHistory: [], strategyScanner: {}, strategyScanResults: [], portfolioSim: {},
    populateFinnhubKey() {}, renderWatchlistWithNotes() {}, renderScannerSymbolOptions() {}, renderTradeLog() {}, renderJournalStats() {},
    renderPaperCalendar() {}, renderClsNotes() {}, loadChecks() {}, renderQuizHistory() {}, renderPortfolioSim() {}, renderStrategyAlerts() {}, renderToday() {},
  });
  vm.runInContext(source, ctx);
  return {
    ctx, store, status,
    get: k => store.has('td_' + k) ? JSON.parse(store.get('td_' + k)) : undefined,
    signIn: async id => { ctx.currentUser = { id }; await vm.runInContext('dbInit()', ctx); },
    signOut: () => { ctx.currentUser = null; vm.runInContext('_syncReadyFor = null', ctx); },
    set: (k, v) => { ctx.__v = v; return vm.runInContext(`dbSet(${JSON.stringify(k)}, __v)`, ctx); },
    remove: k => vm.runInContext(`dbRemove(${JSON.stringify(k)})`, ctx),
    reload: () => { const d = makeDevice(server); for (const [k, v] of store) d.store.set(k, v); return d; },
  };
}

const tests = {
  async 'first sign-in uploads what is on the device'() {
    const s = makeServer(); const d = makeDevice(s, { trades: [{ t: 1 }] });
    await d.signIn('a');
    assert.deepEqual(s.get('a', 'trades'), [{ t: 1 }]);
    assert.equal(d.status.textContent, '✓ Synced');
  },
  async 'second device combines its trades instead of losing them'() {
    const s = makeServer(); s.put('a', 'trades', [{ x: 1, t: 1 }]);
    const d = makeDevice(s, { trades: [{ t: 2 }, { t: 1, x: 1 }] });
    await d.signIn('a');
    assert.deepEqual(d.get('trades'), [{ t: 2 }, { t: 1, x: 1 }]);
    assert.equal(s.get('a', 'trades').length, 2);
    assert.equal(d.ctx.trades.length, 2, 'the page must show the combined list');
  },
  async 'a replaced value is kept in a backup, without API keys'() {
    const s = makeServer(); s.put('a', 'portfolio_sim', { cash: 1 }); s.put('a', 'yt_key', 'new');
    const d = makeDevice(s, { portfolio_sim: { cash: 9 }, yt_key: 'old' });
    await d.signIn('a');
    assert.deepEqual(d.get('portfolio_sim'), { cash: 1 });
    assert.deepEqual(JSON.parse(d.store.get('tradelab_sync_backup')), { 'before-first-sign-in': { portfolio_sim: { cash: 9 } } });
  },
  async 'a failed load changes nothing and says so'() {
    const s = makeServer(); s.fail = true; const d = makeDevice(s, { trades: [{ t: 1 }] });
    await d.signIn('a');
    assert.deepEqual(d.get('trades'), [{ t: 1 }]);
    assert.equal(d.status.textContent, '⚠ Not synced');
    s.fail = false; await d.signIn('a');
    assert.deepEqual(s.get('a', 'trades'), [{ t: 1 }]);
  },
  async 'a failed save survives a reload and is sent later'() {
    const s = makeServer(); let d = makeDevice(s); await d.signIn('a');
    s.fail = true; await d.set('trades', [{ t: 5 }]);
    assert.equal(d.status.textContent, '⚠ Not synced');
    s.fail = false; d = d.reload(); await d.signIn('a');
    assert.deepEqual(d.get('trades'), [{ t: 5 }]);
    assert.deepEqual(s.get('a', 'trades'), [{ t: 5 }]);
  },
  async 'edits made while signed out are sent at the next sign-in'() {
    const s = makeServer(); const d = makeDevice(s); await d.signIn('a'); await d.set('watchlist', [{ sym: 'A' }]);
    d.signOut(); await d.set('watchlist', []); await d.signIn('a');
    assert.deepEqual(s.get('a', 'watchlist'), []);
  },
  async 'rapid saves end on the newest value'() {
    const s = makeServer(); const d = makeDevice(s); await d.signIn('a');
    await Promise.all([1, 2, 3, 4].map(n => d.set('trades', [{ n }]))); await new Promise(r => setTimeout(r, 30));
    assert.deepEqual(s.get('a', 'trades'), [{ n: 4 }]);
  },
  async 'a removal reaches the other device'() {
    const s = makeServer(); const one = makeDevice(s, { paper: { days: {} } }); await one.signIn('a');
    let two = makeDevice(s); await two.signIn('a'); assert.ok(two.get('paper'));
    await one.remove('paper'); assert.equal(s.get('a', 'paper'), undefined);
    two = two.reload(); await two.signIn('a');
    assert.equal(two.get('paper'), undefined); assert.equal(s.get('a', 'paper'), undefined);
  },
  async 'one account never receives another account\'s data'() {
    const s = makeServer(); const d = makeDevice(s, { trades: [{ secret: 1 }], anthropic_key: 'k' });
    await d.signIn('a'); d.signOut(); await d.signIn('b');
    assert.equal(s.get('b', 'trades'), undefined); assert.equal(s.get('b', 'anthropic_key'), undefined);
    assert.equal(d.get('trades'), undefined); assert.equal(d.get('anthropic_key'), undefined);
    assert.deepEqual(s.get('a', 'trades'), [{ secret: 1 }]);
  },
  async 'nothing is written when nothing changed'() {
    const s = makeServer(); s.put('a', 'cls_checks', { b: 1, a: 2 }); const d = makeDevice(s, { cls_checks: { a: 2, b: 1 } });
    await d.signIn('a'); assert.equal(s.writes, 0);
  },
};

for (const [name, run] of Object.entries(tests)) { await run(); console.log('ok -', name); }
