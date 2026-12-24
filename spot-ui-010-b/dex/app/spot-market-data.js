(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.LQCSpotMarketData = api;
})(globalThis, function () {
  'use strict';

  const minute = 60_000;
  const day = 1440 * minute;
  const fixed = Object.freeze({'1m':minute,'3m':3*minute,'5m':5*minute,'15m':15*minute,'1h':60*minute,'1d':day,'1w':7*day});
  const intervals = Object.freeze([...Object.keys(fixed), '1M']);
  const monday = 4 * day;

  function bucketStart(timestamp, interval) {
    if (!Number.isSafeInteger(timestamp) || timestamp < 0 || !intervals.includes(interval)) throw new Error('Invalid OHLCV bucket');
    if (interval === '1M') {
      const date = new Date(timestamp);
      return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
    }
    const origin = interval === '1w' ? monday : 0;
    return Math.floor((timestamp - origin) / fixed[interval]) * fixed[interval] + origin;
  }

  function aggregateTrades(trades, interval) {
    const rows = new Map();
    for (const {time, price, amount} of [...trades].sort((a,b)=>a.time-b.time)) {
      if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(amount) || amount <= 0) throw new Error('Invalid trade fixture');
      const start = bucketStart(time, interval);
      const existing = rows.get(start);
      if (existing) {
        existing.high = Math.max(existing.high,price);
        existing.low = Math.min(existing.low,price);
        existing.close = price;
        existing.volume += amount;
      } else rows.set(start,{time:start,open:price,high:price,low:price,close:price,volume:amount});
    }
    return [...rows.values()];
  }

  function validBar(row, interval) {
    return row && Number.isSafeInteger(row.time) && row.time >= 0 && row.time === bucketStart(row.time,interval)
      && [row.open,row.high,row.low,row.close].every(value=>Number.isFinite(value)&&value>0)
      && Number.isFinite(row.volume) && row.volume >= 0
      && row.low <= Math.min(row.open,row.close) && row.high >= Math.max(row.open,row.close);
  }

  function readFrame(frame, query, prior) {
    if (!frame || frame.pair !== query.pair || frame.interval !== query.interval ||
      !['synthetic','market'].includes(frame.kind) || typeof frame.source !== 'string' || !frame.source ||
      !Number.isSafeInteger(frame.revision) || frame.revision < 0 ||
      !Number.isSafeInteger(frame.asOf) || frame.asOf < 0 || !Array.isArray(frame.bars)) throw new Error('Invalid OHLCV frame');
    if (prior && (frame.kind !== prior.kind || frame.source !== prior.source)) throw new Error('Changed OHLCV source');
    if (prior && (frame.revision <= prior.revision || frame.asOf < prior.asOf)) return prior;
    const rows = new Map(prior?.bars.map(row=>[row.time,row]));
    const times = new Set();
    for (const row of frame.bars) {
      if (!validBar(row,query.interval) || times.has(row.time) || row.time > frame.asOf) throw new Error('Invalid OHLCV row');
      times.add(row.time);
      rows.set(row.time,Object.freeze({time:row.time,open:row.open,high:row.high,low:row.low,close:row.close,volume:row.volume}));
    }
    return Object.freeze({...frame,bars:Object.freeze([...rows.values()].sort((a,b)=>a.time-b.time).slice(-1500))});
  }

  // load returns a snapshot. subscribe receives its revision and emits only subsequent
  // revisioned rows or connection state. The adapter owns gaps and replay for its transport.
  function createSession(adapter, onChange) {
    let controller, stop, timeout, generation = 0;
    const emit = (status,frame=null) => onChange({status,frame});

    function close() {
      generation++;
      controller?.abort();
      stop?.();
      stop = undefined;
      clearTimeout(timeout);
    }

    async function select(pair, interval) {
      if (!intervals.includes(interval)) throw new Error('Unsupported OHLCV interval');
      close();
      const id = generation;
      const query = {pair,interval};
      controller = new AbortController();
      const {signal} = controller;
      let frame = null;
      function healthy() {
        emit(frame.bars.length ? 'ready' : 'empty',frame);
        clearTimeout(timeout);
        if (frame.kind === 'market' && Number.isFinite(adapter.staleAfterMs) && adapter.staleAfterMs>0) {
          timeout = setTimeout(()=>emit('delayed',frame),adapter.staleAfterMs);
        }
      }
      function receive(event) {
        if (id !== generation) return;
        try {
          if (event.type === 'rows') {
            const next = readFrame(event.frame,query,frame);
            if (next !== frame) { frame = next; healthy(); }
          } else if (['delayed','failed'].includes(event.type)) {
            clearTimeout(timeout);
            emit(event.type,frame);
          }
        } catch { clearTimeout(timeout); emit('failed',frame); }
      }
      emit('loading');
      try {
        const snapshot = await adapter.load(query,{signal});
        if (id !== generation) return;
        frame = readFrame(snapshot,query);
        healthy();
        if (adapter.subscribe) stop = adapter.subscribe(query,{signal,afterRevision:frame.revision},receive);
      } catch {
        if (id === generation) { clearTimeout(timeout); emit('failed',frame); }
      }
    }
    return {select,close};
  }

  return {intervals,bucketStart,aggregateTrades,createSession};
});
