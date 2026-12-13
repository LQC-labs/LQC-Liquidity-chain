(function (root) {
  'use strict';

  const ns = 'http://www.w3.org/2000/svg';
  const plotHeight = 330;
  const volumeHeight = 74;
  const axisHeight = 25;

  function svg(tag, attributes, content) {
    const node = document.createElementNS(ns,tag);
    for (const [key,value] of Object.entries(attributes)) node.setAttribute(key,value);
    if (content !== undefined) node.textContent = content;
    return node;
  }

  function mount(adapter, i18n) {
    const $ = id => document.getElementById(id);
    const priceChart = $('sampleChart'), volumeChart = $('volumeChart'), axis = $('sampleTimeAxis');
    const candles = $('candles'), volumes = $('volumeBars'), grid = $('chartGrid'), priceAxis = $('priceAxis');
    const crosshair = $('priceCrosshair'), volumeCursor = $('volumeCrosshair');
    const state = {status:'loading',frame:null};
    let pair, interval, baseUnit, quoteUnit, span = 36, end = 0, cursor = null, drag;
    let visible = [], scale;
    const t = key=>i18n.t(key);
    const numeric = (value,precision=6)=>value == null ? '—' :
      i18n.number(value,{maximumSignificantDigits:precision});
    const dateLabel = (time, options)=>i18n.date(time,{timeZone:'UTC',...options});
    const shortDate = time=>dateLabel(time,interval==='1M'?{year:'2-digit',month:'short'}:
      ['1d','1w'].includes(interval)?{month:'short',day:'numeric'}:{hour:'2-digit',minute:'2-digit'});
    const clearCursor = () => { cursor = null; };

    function updateMetadata() {
      const row = cursor == null ? state.frame?.bars.at(-1) : visible[cursor];
      for (const key of ['open','high','low','close','volume']) {
        $('chart-'+key).textContent = numeric(row?.[key])+(row&&key==='volume'?' '+baseUnit:'');
      }
      $('chartTimestamp').textContent = row
        ? dateLabel(row.time,{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'})+' UTC' : '—';
      $('chartTimestamp').dateTime = row ? new Date(row.time).toISOString() : '';
    }

    function draw() {
      $('chartReset').textContent = t('chartReset');
      $('chartKeyboardHelp').textContent = t('chartKeyboardHelp');
      const frame = state.frame;
      const hasRows = !!frame?.bars.length;
      $('chartStatus').textContent = t('chartState_'+state.status);
      $('chartStatus').dataset.state = state.status;
      $('chartSource').textContent = t(frame?.kind==='market'?'marketDataSource':'syntheticChartSource');
      $('chartPlaceholder').hidden = hasRows;
      $('chartPlaceholder').textContent = hasRows ? '' : t('chartState_'+state.status);
      for (const node of [priceChart,volumeChart,axis,$('sampleVolume'),$('chartControls'),$('chartReadout')]) node.toggleAttribute('hidden',!hasRows);
      $('sampleMarketDetails').hidden = !hasRows;
      $('marketDetailsUnavailable').hidden = hasRows;
      const latest = frame?.bars.at(-1), previous = frame?.bars.at(-2);
      $('samplePrice').textContent = latest ? numeric(latest.close)+' '+quoteUnit : '—';
      const change = latest && previous ? (latest.close-previous.close)/previous.close : null;
      $('sampleChange').textContent = change == null?'—':i18n.number(change,{style:'percent',signDisplay:'exceptZero',maximumFractionDigits:2});
      $('sampleChange').classList.toggle('negative',change<0);
      $('sampleChange').title = t('previousCandleChange');
      $('marketDataTime').textContent = frame ? dateLabel(frame.asOf,{dateStyle:'medium',timeStyle:'medium'}) : '—';
      $('marketDataUnit').textContent = baseUnit ?? '—';
      $('marketDataPair').textContent = $('selectedPairName').textContent;
      $('marketDataInterval').textContent = interval ?? '—';
      $('volumeUnit').textContent = baseUnit ? '('+baseUnit+')' : '';

      if (!hasRows) return;
      visible = frame.bars.slice(Math.max(0,end-span),end);
      if (cursor != null && cursor >= visible.length) cursor=visible.length-1;
      const width = Math.max(220,priceChart.clientWidth);
      const plotLeft = 10, plotRight = width-74;
      const first = visible[0].time, last = visible.at(-1).time;
      const pitch = (plotRight-plotLeft)/Math.max(visible.length,1);
      const x = row=>last===first?(plotLeft+plotRight)/2:plotLeft+pitch/2+(row.time-first)/(last-first)*(plotRight-plotLeft-pitch);
      const min = Math.min(...visible.map(row=>row.low)), max = Math.max(...visible.map(row=>row.high));
      const padding = (max-min || max*.01)*.1;
      const low = min-padding, high = max+padding;
      const y = value=>8+(high-value)/(high-low)*(plotHeight-20);
      const maxVolume = Math.max(1e-12,...visible.map(row=>row.volume));
      scale={width,x};
      priceChart.setAttribute('viewBox',`0 0 ${width} ${plotHeight}`);
      volumeChart.setAttribute('viewBox',`0 0 ${width} ${volumeHeight}`);
      axis.setAttribute('viewBox',`0 0 ${width} ${axisHeight}`);
      priceChart.dataset.firstTime = String(first);
      volumeChart.dataset.firstTime = String(first);
      priceChart.dataset.visibleCount = String(visible.length);
      volumeChart.dataset.visibleCount = String(visible.length);
      priceChart.dataset.interval = interval;
      priceChart.dataset.revision = String(frame.revision);

      const priceLines=[], priceText=[], timeText=[];
      for(let index=0;index<=4;index++){
        const value=high-(high-low)*index/4, py=y(value);
        priceLines.push(svg('line',{x1:plotLeft,x2:plotRight,y1:py,y2:py}));
        priceText.push(svg('text',{x:plotRight+8,y:py+4},numeric(value,5)));
      }
      const labelCount = width<440 ? 3 : 5;
      const tickIndices = new Set(Array.from({length:labelCount},(_,i)=>Math.round(i*(visible.length-1)/(labelCount-1))));
      for(const index of tickIndices) {
        const row=visible[index], px=x(row);
        priceLines.push(svg('line',{x1:px,x2:px,y1:8,y2:plotHeight-12}));
        timeText.push(svg('text',{x:px,y:17,'text-anchor':index===0?'start':index===visible.length-1?'end':'middle'},shortDate(row.time)));
      }
      grid.replaceChildren(...priceLines);
      priceAxis.replaceChildren(...priceText);
      axis.replaceChildren(...timeText);
      const candleNodes=[], volumeNodes=[];
      for(const row of visible){
        const px=x(row), bodyWidth=Math.min(13,pitch*.61);
        const direction=row.close>=row.open?'up':'down';
        const bodyTop=Math.min(y(row.open),y(row.close));
        candleNodes.push(svg('line',{class:'wick '+direction,x1:px,x2:px,y1:y(row.high),y2:y(row.low)}));
        candleNodes.push(svg('rect',{class:'candle '+direction,'data-time':row.time,x:px-bodyWidth/2,y:bodyTop,width:bodyWidth,
          height:Math.max(1.4,Math.abs(y(row.open)-y(row.close))),rx:1}));
        const barHeight=row.volume/maxVolume*(volumeHeight-9);
        volumeNodes.push(svg('rect',{class:'volume-bar '+direction,'data-time':row.time,x:px-bodyWidth/2,y:volumeHeight-barHeight,
          width:bodyWidth,height:barHeight,rx:1}));
      }
      candles.replaceChildren(...candleNodes);
      volumes.replaceChildren(...volumeNodes);
      drawCursor();
    }

    function drawCursor(py=null) {
      const row=visible[cursor];
      crosshair.replaceChildren();
      volumeCursor.replaceChildren();
      if (row) {
        const x=scale.x(row);
        crosshair.append(svg('line',{x1:x,x2:x,y1:0,y2:plotHeight}));
        if (py != null) crosshair.append(svg('line',{x1:0,x2:scale.width-74,y1:py,y2:py}));
        volumeCursor.append(svg('line',{x1:x,x2:x,y1:0,y2:volumeHeight}));
      }
      updateMetadata();
    }

    function pan(delta) {
      const length=state.frame?.bars.length ?? 0;
      end=Math.min(length,Math.max(Math.min(span,length),end+delta));
      clearCursor();
      draw();
    }

    function zoom(direction) {
      const length=state.frame?.bars.length??0;
      if (!length) return;
      const count=Math.min(length,span);
      const step=Math.max(1,Math.ceil(count/5));
      span=Math.min(length,120,Math.max(5,count+direction*step));
      pan(0);
    }

    for (const [id,action] of Object.entries({
      chartZoomIn:()=>zoom(-1),chartZoomOut:()=>zoom(1),chartPanLeft:()=>pan(-6),chartPanRight:()=>pan(6),
      chartReset:()=>{span=36;end=state.frame?.bars.length??0;clearCursor();draw();}
    })) $(id).onclick=action;

    priceChart.addEventListener('pointerdown',event=>{
      if (!visible.length || event.button!==0) return;
      drag={start:event.clientX,last:event.clientX};
      priceChart.setPointerCapture(event.pointerId);
    });
    priceChart.addEventListener('pointermove',event=>{
      if (!visible.length || !scale) return;
      const rect=priceChart.getBoundingClientRect();
      if (drag && Math.abs(drag.start-event.clientX)>5) {
        const step=Math.trunc((drag.last-event.clientX)/Math.max(8,rect.width/visible.length));
        if(step){pan(step);drag.last=event.clientX;}
        return;
      }
      const px=(event.clientX-rect.left)/rect.width*scale.width;
      cursor=visible.reduce((best,row,index)=>Math.abs(scale.x(row)-px)<Math.abs(scale.x(visible[best])-px)?index:best,0);
      drawCursor((event.clientY-rect.top)/rect.height*plotHeight);
    });
    for(const type of ['pointerup','pointercancel','lostpointercapture']) priceChart.addEventListener(type,()=>{drag=null;});
    priceChart.addEventListener('pointerleave',()=>{if(!drag){clearCursor();drawCursor();}});
    priceChart.addEventListener('wheel',event=>{
      if (!(event.ctrlKey||event.metaKey) || !visible.length) return;
      event.preventDefault();
      zoom(event.deltaY<0?-1:1);
    },{passive:false});
    priceChart.addEventListener('keydown',event=>{
      if (!visible.length) return;
      const direction = event.key==='ArrowLeft'?-1:event.key==='ArrowRight'?1:0;
      if (!direction && !['+','-','Escape'].includes(event.key)) return;
      event.preventDefault();
      if (event.key==='Escape') {clearCursor();drawCursor();}
      else if (event.key==='+') zoom(-1);
      else if (event.key==='-') zoom(1);
      else if (event.shiftKey) pan(direction*6);
      else {
        cursor=Math.max(0,Math.min(visible.length-1,(cursor??visible.length-1)+direction));
        drawCursor();
      }
    });

    const session=root.LQCSpotMarketData.createSession(adapter,next=>{
      const old=state.frame?.bars.length??0, atLatest=end>=old;
      Object.assign(state,next);
      if (atLatest) end=state.frame?.bars.length??0;
      if (!state.frame) {visible=[];clearCursor();scale=null;end=0;}
      draw();
    });
    new ResizeObserver(entries=>{
      const width=Math.max(220,Math.round(entries[0].contentRect.width));
      if (scale && scale.width!==width && state.frame?.bars.length) draw();
    }).observe(priceChart);
    root.addEventListener('pagehide',()=>session.close());
    root.addEventListener('pageshow',event=>{
      if (event.persisted && pair) void session.select(pair,interval);
    });
    return {
      select(nextPair,nextInterval,base,quote) {
        if (pair===nextPair && interval===nextInterval) {draw();return;}
        pair=nextPair; interval=nextInterval; baseUnit=base; quoteUnit=quote;
        span=36; clearCursor();
        void session.select(pair,interval);
      }
    };
  }

  root.LQCSpotChart={mount};
})(globalThis);
