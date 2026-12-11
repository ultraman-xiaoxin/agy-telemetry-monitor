(() => {
  'use strict';
  // Local 2.5D rendering of the existing artwork. No network/model/API calls.
  window.AGYPortraitMotion = function createPortraitMotion(root, onStatus = () => {}) {
    const scenes=[...root.querySelectorAll('.ca-scene')];
    const sidebarMedia=matchMedia('(max-width:1019px)');
    const canvas=document.createElement('canvas');canvas.className='ca-portrait-canvas';canvas.setAttribute('aria-hidden','true');
    const gl=canvas.getContext('webgl',{alpha:false,antialias:false,depth:false,stencil:false,premultipliedAlpha:false,powerPreference:'low-power'});
    if(!gl){onStatus('unavailable');return {setState(){},destroy(){}};}
    const vertex=`attribute vec2 position;varying vec2 uv;void main(){uv=position*.5+.5;gl_Position=vec4(position,0.,1.);}`;
    const fragment=`precision highp float;
      varying vec2 uv;uniform sampler2D artwork;
      uniform float time,aspect,sourceAspect,kind,displayScale,cropPosition;
      // Each region falls off to exactly zero outside the garment or hair tip.
      float region(vec2 p,vec2 center,vec2 radius){
        return 1.-smoothstep(.2,1.,length((p-center)/radius));
      }
      vec2 swing(vec2 p,vec2 pivot,float angle){
        vec2 d=p-pivot;
        float s=sin(angle),c=cos(angle);
        return vec2(c*d.x+s*d.y,-s*d.x+c*d.y)-d;
      }
      vec4 sampleArt(vec2 p){return texture2D(artwork,vec2(p.x,1.-p.y));}
      void main(){
        vec2 source=vec2(uv.x,1.-uv.y);
        if(aspect>sourceAspect)source.y*=sourceAspect/aspect;
        else source.x=(1.-aspect/sourceAspect)*cropPosition+source.x*aspect/sourceAspect;
        vec2 size=vec2(1672.,941.);
        vec2 p=source*size;
        vec2 shift=vec2(0.);
        if(kind<.5){
          float hair=region(p,vec2(1535.,841.),vec2(138.,151.));
          float tassel=region(p,vec2(1196.,422.),vec2(21.,53.));
          shift+=hair*swing(p,vec2(1480.,708.),radians(1.2)*sin(time*.57));
          shift+=tassel*swing(p,vec2(1206.,369.),radians(1.2)*sin(time*.57+.94));
        }else if(kind<2.5){
          float hair=region(p,vec2(1530.,455.),vec2(140.,132.));
          float hem=region(p,vec2(875.,762.),vec2(248.,112.));
          shift.y-=2./displayScale*sin(time*.9)*(max(hair,hem));
        }else if(kind<3.5){
          float tassel=region(p,vec2(898.,777.),vec2(27.,73.));
          shift+=tassel*swing(p,vec2(901.,713.),radians(1.1)*sin(time*.71));
        }
        gl_FragColor=sampleArt((p+shift)/size);
      }`;
    const compile=(type,source)=>{const shader=gl.createShader(type);gl.shaderSource(shader,source);gl.compileShader(shader);if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw new Error(gl.getShaderInfoLog(shader));return shader;};
    let program;
    try{program=gl.createProgram();gl.attachShader(program,compile(gl.VERTEX_SHADER,vertex));gl.attachShader(program,compile(gl.FRAGMENT_SHADER,fragment));gl.linkProgram(program);if(!gl.getProgramParameter(program,gl.LINK_STATUS))throw new Error(gl.getProgramInfoLog(program));}
    catch(error){onStatus('unavailable');console.warn('Portrait motion unavailable:',error.message);return {setState(){},destroy(){}};}
    gl.useProgram(program);
    const buffer=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,buffer);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,1,-1,-1,1,-1,1,1,-1,1,1]),gl.STATIC_DRAW);
    const position=gl.getAttribLocation(program,'position');gl.enableVertexAttribArray(position);gl.vertexAttribPointer(position,2,gl.FLOAT,false,0,0);
    const uniform=name=>gl.getUniformLocation(program,name);
    const loc=Object.fromEntries(['time','aspect','sourceAspect','kind','displayScale','cropPosition'].map(name=>[name,uniform(name)]));
    const textures=new Map(),textureSources=new Map();let index=0,running=false,requestedRunning=false,frame=0,lastPaint=0,elapsed=0,lastTime=0,status='loading',destroyed=false,cropValue=0,cropDirty=true;
    const setStatus=value=>{if(status!==value){status=value;onStatus(value);}};
    const ready=i=>{
      const image=scenes[i].querySelector('.ca-art');if(!image.complete||!image.naturalWidth)return false;
      if(!textures.has(i)||textureSources.get(i)!==image.src){
        // A first texture upload also waits until the live resize has finished.
        if(root.dataset.resizing==='true')return false;
        if(textures.has(i))gl.deleteTexture(textures.get(i));
        const texture=gl.createTexture();gl.bindTexture(gl.TEXTURE_2D,texture);gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,image);textures.set(i,texture);textureSources.set(i,image.src);cropDirty=true;
      }
      return true;
    };
    function paint(){
      if(destroyed||!ready(index))return false;
      const plane=scenes[index].querySelector('.ca-parallax-layer'),rect=plane.getBoundingClientRect();
      if(!rect.width||!rect.height)return false;
      const image=scenes[index].querySelector('.ca-art');
      const resizing=root.dataset.resizing==='true';
      const crispSidebar=index===3&&sidebarMedia.matches;
      const density=Math.min(devicePixelRatio||1,crispSidebar?2:1.5);
      const limit=crispSidebar?image.naturalWidth:1672;
      const width=Math.min(limit,Math.max(1,Math.round(rect.width*density)));
      const height=Math.max(1,Math.round(width*rect.height/rect.width));
      // Keep the drawing buffer during a live resize; allocate once it settles.
      if(!resizing&&(canvas.width!==width||canvas.height!==height)){canvas.width=width;canvas.height=height;}
      gl.viewport(0,0,canvas.width,canvas.height);
      gl.useProgram(program);gl.bindTexture(gl.TEXTURE_2D,textures.get(index));
      gl.uniform1f(loc.time,elapsed);gl.uniform1f(loc.kind,index);gl.uniform1f(loc.aspect,rect.width/rect.height);
      gl.uniform1f(loc.sourceAspect,image.naturalWidth/image.naturalHeight);
      if(cropDirty){cropValue=parseFloat(getComputedStyle(image).objectPosition)/100;cropDirty=false;}
      gl.uniform1f(loc.cropPosition,cropValue);
      gl.uniform1f(loc.displayScale,Math.max(rect.width/1672,rect.height/941));
      gl.drawArrays(gl.TRIANGLES,0,6);
      if(canvas.parentNode!==plane)plane.insertBefore(canvas,plane.querySelector('.ca-atmosphere'));
      scenes[index].classList.add('ca-portrait-active');
      root.dataset.portraitFrames=String(Number(root.dataset.portraitFrames||0)+1);
      setStatus(running?'running':'paused');return true;
    }
    function tick(time){
      frame=0;if(!running||destroyed)return;
      if(lastTime)elapsed+=Math.min((time-lastTime)/1000,.1);lastTime=time;
      if(time-lastPaint>=1000/30){paint();lastPaint=time;}
      frame=requestAnimationFrame(tick);
    }
    function setState(next){
      if(destroyed||gl.isContextLost())return;
      const changed=index!==next.index;
      if(changed){scenes[index].classList.remove('ca-portrait-active');cropDirty=true;}
      index=next.index;
      requestedRunning=Boolean(next.running);
      // Nocturne and Silver Ward retain their original portrait layer.
      const videoAssetId=({0:'ca-tea-video-data',1:'ca-nocturne-video-data',2:'ca-tidal-video-data',3:'ca-moon-video-data',4:'ca-silver-video-data'})[index];
      const hasWideVideo=!sidebarMedia.matches&&Boolean(videoAssetId&&root.querySelector('#'+videoAssetId));
      running=requestedRunning&&index!==1&&index!==4&&!(sidebarMedia.matches&&index===2)&&!hasWideVideo;
      if(!running){cancelAnimationFrame(frame);frame=0;lastTime=0;scenes.forEach(scene=>scene.classList.remove('ca-portrait-active'));setStatus('paused');return;}
      if(changed||!frame)paint();if(!frame){lastTime=0;frame=requestAnimationFrame(tick);}
    }
    const updateSidebarMotion=()=>{root.dataset.resizing='true';cropDirty=true;setState({index,running:requestedRunning});};
    sidebarMedia.addEventListener('change',updateSidebarMotion);
    for(const scene of scenes)scene.querySelector('.ca-art').addEventListener('load',()=>{if(running)paint();});
    canvas.addEventListener('webglcontextlost',()=>{cancelAnimationFrame(frame);frame=0;running=false;scenes.forEach(scene=>scene.classList.remove('ca-portrait-active'));setStatus('unavailable');});
    return {setState,destroy(){destroyed=true;cancelAnimationFrame(frame);sidebarMedia.removeEventListener('change',updateSidebarMotion);for(const texture of textures.values())gl.deleteTexture(texture);gl.deleteProgram(program);gl.deleteBuffer(buffer);canvas.remove();}};
  };
})();

(() => {
  'use strict';
  const root = document.getElementById('agy-character-atlas');
  if (!root) return;
  const $ = selector => root.querySelector(selector);
  const $$ = selector => [...root.querySelectorAll(selector)];
  const packedElement = $('#ca-art-data');
  const packed = packedElement ? JSON.parse(packedElement.textContent) : null;
  if (packed) packed.assets.forEach((asset, index) => {
    const bytes = new Uint8Array(asset.length);
    for (let offset = 0, pos = 0; offset < asset.data.length; offset += 5) {
      let value = 0;
      for (let j = 0; j < 5; j++) value = value * 85 + packed.alphabet.indexOf(asset.data[offset + j]);
      for (let j = 0; j < 4 && pos < bytes.length; j++) bytes[pos++] = (value >>> (24 - j * 8)) & 255;
    }
    let binary = '';
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    $(`[data-art="${index}"]`).src = 'data:image/webp;base64,' + btoa(binary);
  });

  const state = { index:0, compact:false, focus:false, reduce:false, strength:.85, currency:'USD', metric:'requests', range:'24h', proxyEnabled:true };
  const chapters = ['MORNING TEA / I','NOCTURNE / II','TIDAL GARDEN / III','MOON GATE / IV','SILVER WARD / V'];
  const names = ['晨光茶室','月下协奏','潮汐庭院','月门账阁','银白结界'];
  const product = $('.ca-product'), card = $('.ca-content'), nav = $('.ca-nav');
  const scenes = $$('.ca-scene'), panels = $$('.ca-panel'), buttons = $$('[data-scene-go]');
  const systemReduce = matchMedia('(prefers-reduced-motion: reduce)');
  const DURATION = 340, EASE = 'cubic-bezier(0.22, 1, 0.36, 1)';
  const transitionJobs = new Set(), entryJobs = new Set(), numericJobs = new Map();
  const values = { tokens:0, requests:0, cost:0, processes:0, modelA:0, modelB:0, average:0 };
  let visible = true, transitionVersion = 0, testTimer = 0, scanJob = null, demoTimer = 0, externalData = true, portrait = null, portraitStatus = 'loading';
  let inFlightCount = 0;
  let focusJob=null,focusTarget=null,focusVersion=0;
  function settleFocus(){
    ++focusVersion;
    if(focusJob){focusJob.cancel();focusJob=null;}
    if(focusTarget!==null){state.focus=focusTarget;focusTarget=null;}
    card.inert=false;
  }
  function togglePanel(){
    const desired=!(focusTarget??state.focus);
    const frame={opacity:getComputedStyle(card).opacity,transform:getComputedStyle(card).transform};
    const wasHidden=state.focus;
    settleFocus();
    if(reduceMotion()||systemReduce.matches){state.focus=desired;settleMotion();persist();return;}
    // Keep layout stable during the exit; remove the panel only after it fades.
    if(wasHidden||!desired){state.focus=false;settleMotion();}
    focusTarget=desired;
    card.inert=desired;
    const version=++focusVersion;
    focusJob=card.animate([
      wasHidden?{opacity:0,transform:'scale(.985)'}:frame,
      desired?{opacity:0,transform:'scale(.985)'}:{opacity:1,transform:'scale(1)'}
    ],{duration:300,easing:EASE,fill:'both'});
    focusJob.finished.then(()=>{
      if(version!==focusVersion)return;
      state.focus=desired;focusTarget=null;focusJob.cancel();focusJob=null;card.inert=false;
      syncUI();persist();
    }).catch(()=>{});
  }
  let allowSystemMotion = true;
  const systemPaused = () => systemReduce.matches && !allowSystemMotion;
  const reduceMotion = () => state.reduce || systemPaused();
  const finite = (value, fallback) => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : fallback;
  const text = (element, value) => { if (element && element.textContent !== String(value)) element.textContent = String(value); };
  const attr = (element, name, value) => { if (element.getAttribute(name) !== String(value)) element.setAttribute(name, String(value)); };
  const compact = n => n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : Math.round(n).toLocaleString('en-US');
  const integer = n => Math.round(n).toLocaleString('en-US');
  let exchangeRate = 7.25;
  const rate = () => state.currency === 'CNY' ? exchangeRate : 1;
  const money = n => (state.currency === 'CNY' ? '¥' : '$') + n.toFixed(3);
  const svgNS = 'http://www.w3.org/2000/svg';

  // Decorations and all data marks are allocated once, outside the update path.
  function svg(content, className, viewBox = '0 0 1672 941') {
    const element = document.createElementNS(svgNS, 'svg');
    element.setAttribute('viewBox', viewBox); element.setAttribute('preserveAspectRatio', 'xMidYMin slice');
    element.setAttribute('aria-hidden', 'true'); element.classList.add(className); element.innerHTML = content;
    return element;
  }
  function at(x, y, markup) {
    return `<g transform="translate(${x} ${y})">${markup}</g>`;
  }
  const sidebarArtwork=JSON.parse($('#ca-sidebar-art-data')?.textContent||'{}');
  const narrowArtwork=matchMedia('(max-width:1019px)');
  const originalArtwork=scenes.map(scene=>scene.querySelector('.ca-art').src);
  function applySidebarArtwork(){
    scenes.forEach((scene,index)=>{
      const source=narrowArtwork.matches&&sidebarArtwork[index]?sidebarArtwork[index]:originalArtwork[index];
      const image=scene.querySelector('.ca-art');
      // The existing canvas keeps its last frame until the replacement is ready.
      if(image.src!==source)image.src=source;
    });
  }
  let artworkTimer=0;
  function syncSidebarArtwork(delay=0){
    clearTimeout(artworkTimer);
    const run=()=>{if(root.dataset.resizing==='true'){artworkTimer=setTimeout(run,120);return;}applySidebarArtwork();};
    if(delay)artworkTimer=setTimeout(run,delay);else run();
  }
  narrowArtwork.addEventListener('change',()=>syncSidebarArtwork(160));
  syncSidebarArtwork();
  function createEdgeFill(image, side) {
    const fill=document.createElementNS(svgNS,'svg');
    fill.classList.add('ca-edge-fill','ca-edge-'+side);
    fill.setAttribute('aria-hidden','true');
    fill.setAttribute('viewBox',side==='left'?'0 0 2 941':'1670 0 2 941');
    fill.setAttribute('preserveAspectRatio','none');
    const strip=document.createElementNS(svgNS,'image');
    strip.setAttribute('width','1672');
    strip.setAttribute('height','941');
    const update=()=>strip.setAttribute('href',image.currentSrc||image.src);
    image.addEventListener('load',update);
    update();
    fill.append(strip);
    return fill;
  }
  const atmospheres = scenes.map(scene => {
    const image=scene.querySelector('.ca-art');
    if(sidebarArtwork[image.dataset.art])scene.classList.add('ca-sidebar-replacement');
    else scene.append(createEdgeFill(image,'left'),createEdgeFill(image,'right'));
    const plane = document.createElement('div'); plane.className = 'ca-parallax-layer';
    plane.append(scene.querySelector('.ca-art')); scene.append(plane);
    const layer = document.createElement('div'); layer.className = 'ca-atmosphere'; layer.setAttribute('aria-hidden','true'); plane.append(layer);
    return layer;
  });
  const steamPaths = [0, 1].map(i => at(921 + i * 15, 486,
    `<path class="ca-loop ca-steam-path" style="--delay:${-i * 2}s" d="M0 0C-3 -23 14 -39 4 -61C-5 -81 -31 -88 -30 -114"/>`));
  atmospheres[0].append(svg(steamPaths.join(''), 'ca-tea-svg'));

  const fluteTrail = 'M660 466 C588 580 261 617 74 514';
  const staff = Array.from({length:5}, (_, i) => at(0, (i - 2) * 6,
    `<path class="ca-loop ca-staff-glow" d="${fluteTrail}"/>`)).join('');
  const notes = Array.from({length:5}, (_, i) =>
    `<g class="ca-loop ca-note-drift" style="--delay:${-i * 2.6}s">
      <ellipse rx="4.5" ry="3.2"/><path d="M3 0V-17L12-12V-8L5-13V0Z"/>
    </g>`).join('');
  const nocturne = svg(staff + notes +
    '<path class="ca-loop ca-moon-halo" d="M946 329 A301 297 0 0 1 1548 329"/>', 'ca-nocturne-svg');
  for (const note of nocturne.querySelectorAll('.ca-note-drift')) note.style.offsetPath = `path("${fluteTrail}")`;
  atmospheres[1].append(nocturne);

  const ripples = at(1383, 680, [0, 1, 2].map(i =>
    `<ellipse class="ca-loop ca-wave" rx="66" ry="24" style="--delay:${-i * 5 / 3}s"/>`).join(''));
  const highlights = [[520,450],[584,520],[626,369],[737,301],[883,206],[1010,53],
    [1451,63],[1578,186],[1610,311],[1412,756],[1541,852],[1126,886]];
  const glints = highlights.map(([x,y], i) => {
    const delay = -Math.random() * 7;
    const duration = 5 + Math.random() * 5;
    return `<circle class="ca-loop ca-water-glint" cx="${x}" cy="${y}" r="${i % 3 === 0 ? 4 : 2.6}"
      style="--delay:${delay}s;--period:${duration}s"/>`;
  }).join('');
  atmospheres[2].append(svg(ripples + glints, 'ca-tidal-svg'));

  const petals = Array.from({length:7}, (_, i) => at(45 + i * 88, 122 + (i % 3) * 52,
    `<path class="ca-loop ca-falling-petal" style="--delay:${-i * 2.7}s;--period:${14 + i % 3 * 3}s"
      d="M0 0C9-7 15 1 7 9C3 10 0 5 0 0Z"/>`)).join('');
  const bambooLight = '<defs><radialGradient id="ca-bamboo-light"><stop stop-color="#fff1b8"/><stop offset="1" stop-color="#fff1b8" stop-opacity="0"/></radialGradient></defs>' +
    [[1489,84,72,95],[1547,254,50,98],[1031,202,33,66]].map(([x,y,rx,ry], i) =>
      `<ellipse class="ca-loop ca-bamboo-glint" cx="${x}" cy="${y}" rx="${rx}" ry="${ry}"
        fill="url(#ca-bamboo-light)" style="--delay:${-i * 3.4}s"/>`).join('');
  atmospheres[3].append(svg(petals + bambooLight, 'ca-petal-svg'));

  const dust = Array.from({length:12}, (_, i) => {
    const driftX = -(115 + i * 7);
    const driftY = 28 + i % 5 * 11;
    return at(541 + i % 3 * 3, 468 + i % 4 * 4,
      `<circle class="ca-loop ca-fingertip-particle" r="${1.8 + i % 3 * .65}"
        style="--delay:${-i * .69}s;--drift-x:${driftX}px;--drift-y:${driftY}px"/>`);
  }).join('');
  atmospheres[4].append(svg(dust, 'ca-ward-svg'));

  $('.ca-seal').append(svg('<circle class="ca-loop ca-seal-spin" cx="32" cy="32" r="30"/>','ca-seal-aura','0 0 64 64'));
  const orbit = $('.ca-orbit');
  orbit.prepend(svg('<g class="ca-loop ca-ready-outer" fill="none" stroke="var(--ca-accent)"><circle cx="44" cy="44" r="42" stroke-width="1" stroke-dasharray="92 10 4 10"/><circle cx="44" cy="2" r="2" fill="var(--ca-accent)"/></g><g class="ca-loop ca-ready-inner" fill="none" stroke="var(--ca-accent)"><circle cx="44" cy="44" r="33" stroke-width=".8" stroke-dasharray="46 8 3 8"/></g>','ca-ready-rings','0 0 88 88'));
  const scan = document.createElement('span'); scan.className = 'ca-scan-beam'; orbit.append(scan);
  const indicator = document.createElement('span'); indicator.className = 'ca-nav-indicator'; indicator.setAttribute('aria-hidden','true'); nav.prepend(indicator);
  const motionStatus=document.createElement('span');motionStatus.className='ca-motion-status';motionStatus.setAttribute('role','status');motionStatus.setAttribute('aria-live','polite');$('.ca-top-note').prepend(motionStatus);
  let navMetrics=[];
  const processValue = $('.ca-metrics').lastElementChild.querySelector('dd'); processValue.classList.add('ca-processes');
  const barsGroup = document.createElementNS(svgNS,'g'); barsGroup.classList.add('ca-trend-bars');
  const chart = $('.ca-trend'), oldBarPath = chart.querySelectorAll('path')[1];
  const heights = [11,24,20,43,38,26,46,62,41,29,37,51,39,66];
  const bars = heights.map((height,i)=>{ const bar=document.createElementNS(svgNS,'rect'); bar.classList.add('ca-trend-bar'); for(const [key,value] of Object.entries({x:5+i*21,y:72-height,width:6,height,rx:1,fill:'var(--ca-accent)',opacity:.65}))bar.setAttribute(key,value); barsGroup.append(bar); return bar; });
  oldBarPath.replaceWith(barsGroup);
  const trendDot=document.createElementNS(svgNS,'circle');trendDot.classList.add('ca-trend-dot');trendDot.setAttribute('r','2.3');trendDot.setAttribute('fill','var(--ca-accent)');
  chart.append(trendDot);
  function syncTrendDot(){const d=chart.querySelector('.ca-trend-line')?.getAttribute('d')||'',point=/([\d.]+)[ ,]([\d.]+)\s*$/.exec(d);if(!point){trendDot.setAttribute('opacity','0');return;}trendDot.setAttribute('cx',point[1]);trendDot.setAttribute('cy',point[2]);trendDot.setAttribute('opacity','1');}
  syncTrendDot();
  const heat = $('.ca-heat'), heatCells = [], heatValues = [];
  const now = new Date();
  const fragment = document.createDocumentFragment();
  for(let i=0;i<84;i++) {
    const cell=document.createElement('span'); cell.className='ca-heat-cell'; cell.dataset.cell=String(i);
    const date=new Date(now); date.setDate(date.getDate()-83+i);
    heatValues.push({date:date.toLocaleDateString('sv-SE'),requests:i%13?2+(i*7)%19:0,tokens:i%13?5000+(i*12793)%100000:0});
    heatCells.push(cell); fragment.append(cell);
  }
  heat.replaceChildren(fragment);
  const tooltip=document.createElement('div'); tooltip.className='ca-heat-tooltip'; tooltip.setAttribute('role','tooltip'); tooltip.hidden=true; heat.append(tooltip);

  function animate(element, keyframes, options, pool = entryJobs) {
    const job=element.animate(keyframes,options); pool.add(job);
    job.finished.catch(()=>{}).finally(()=>{if(pool!==transitionJobs)pool.delete(job);}); return job;
  }
  function stopEntry() { for(const job of entryJobs)job.cancel(); entryJobs.clear(); }
  function numberTo(element, target, format, duration = 260) {
    const old=numericJobs.get(element); if(old)cancelAnimationFrame(old.frame);
    const from=element.caValue??target;
    const finish=()=>{ element.caValue=target; text(element,format(target)); numericJobs.delete(element); };
    if(reduceMotion()||!visible||document.hidden||Math.abs(target-from)<.000001){finish();return;}
    // A changed reading settles in quietly; polled values never snap in.
    element.animate([{opacity:.45},{opacity:1}],{duration:520,easing:'ease-out'});
    if(duration===0){finish();return;}
    const job={frame:0,finish};numericJobs.set(element,job);const start=performance.now();
    const step=time=>{const t=Math.min(1,(time-start)/duration),p=1-Math.pow(1-t,3);element.caValue=from+(target-from)*p;text(element,format(element.caValue));if(t<1)job.frame=requestAnimationFrame(step);else finish();};
    job.frame=requestAnimationFrame(step);
  }
  function updateNumbers() {
    for(const [element,target,format] of [[$('.ca-token'),values.tokens,compact],[$('.ca-requests'),values.requests,integer],[$('.ca-money'),values.cost*rate(),money],[processValue,values.processes,integer]]) {
      if(element.caTarget!==target||element.caCurrency!==state.currency){element.caTarget=target;element.caCurrency=state.currency;numberTo(element,target,format,0);}
    }
    for(const [selector,value] of [['.ca-cost-total',values.cost],['.ca-model-a',values.modelA],['.ca-model-b',values.modelB],['.ca-average',values.average]]) {
      const element=$(selector),target=value*rate();if(element.caTarget!==target||element.caCurrency!==state.currency){element.caTarget=target;element.caCurrency=state.currency;numberTo(element,target,money,260);}
    }
  }
  function updateHeat() {
    const max=Math.max(1,...heatValues.map(v=>v[state.metric]||0));
    heatCells.forEach((cell,i)=>{const data=heatValues[i],value=data[state.metric]||0,alpha=value?Math.max(.22,Math.ceil(value/max*4)/4):.1;
      if(cell.caAlpha!==alpha){cell.caAlpha=alpha;cell.style.setProperty('--heat-alpha',alpha);}
      const label=`${data.date} · ${integer(data.requests)} 次请求 · ${compact(data.tokens)} Token`;
      attr(cell,'aria-label',label);cell.dataset.tip=label;
    });
  }
  function entry(index) {
    stopEntry();if(reduceMotion())return;
    if(index===2)heatCells.forEach((cell,i)=>animate(cell,[{transform:'scale(.83)',opacity:.08},{transform:'scale(1)',opacity:cell.caAlpha}],{duration:240,delay:(i%12)*20,easing:EASE}));
  }
  function measureNav() { navMetrics=buttons.map(button=>({left:button.offsetLeft,width:button.offsetWidth})); }
  function moveIndicator(instant=false) {
    if(!navMetrics.length)measureNav();
    const target=navMetrics[state.index];
    indicator.style.transitionDuration=instant||reduceMotion()?'0ms':'260ms';
    indicator.style.width=target.width+'px';
    indicator.style.transform=`translateX(${target.left}px)`;
  }
  function syncAmbient() {
    const reduced=reduceMotion();product.classList.toggle('ca-reduced',reduced);
    product.classList.toggle('ca-ambient-on',!reduced&&visible&&!document.hidden);
    product.classList.toggle('ca-proxy-enabled',state.proxyEnabled);
    product.style.setProperty('--ca-fx-strength',String(state.strength));
    const motionLabel=reduced?'开启动效':'减少动态';
    attr($('.ca-ambient-toggle'),'aria-pressed',reduced);attr($('.ca-ambient-toggle'),'aria-label',motionLabel);text($('.ca-ambient-toggle'),motionLabel);
    $('.ca-ambient-toggle').disabled=false;
    const burst = !externalData || inFlightCount > 0;
    product.classList.toggle('ca-burst', burst);
    portrait?.setState({index:state.index,running:!reduced&&visible&&!document.hidden,burst});syncMotionStatus();
  }
  function syncMotionStatus(){
    const paused=reduceMotion()||!visible||document.hidden;
    product.dataset.motionState=paused?'paused':'running';product.dataset.portraitMotion=portraitStatus;
    text(motionStatus, paused ? (systemPaused() && !state.reduce ? '系统已暂停动画' : '动效已暂停') :
      portraitStatus === 'unavailable' ? '环境动效运行中' : '场景动效已开启');
  }
  function syncUI() {
    attr(product,'data-scene',state.index);product.style.maxWidth=state.compact?'390px':'100%';product.classList.toggle('ca-art-focus',state.focus);
    const panelLabel=state.focus?'显示面板':'隐藏面板';
    attr($('.ca-view-art'),'aria-pressed',state.focus);
    attr($('.ca-view-art'),'aria-label',panelLabel);
    text($('.ca-view-art'),panelLabel);
    panels.forEach((panel,i)=>{if(panel.hidden!==(i!==state.index))panel.hidden=i!==state.index;attr(panel,'aria-hidden',i!==state.index);});
    scenes.forEach((scene,i)=>scene.classList.toggle('ca-scene-active',i===state.index));
    buttons.forEach((button,i)=>attr(button,'aria-pressed',i===state.index));text($('.ca-chapter'),chapters[state.index]);
    $('.ca-switch').checked=state.proxyEnabled;text($('.ca-ward-state'),state.proxyLabel||(state.proxyEnabled?'就绪':'关闭'));text($('.ca-toggle-copy'),state.proxyEnabled?'免 TUN 已开启':'免 TUN 已关闭');
    syncAmbient();moveIndicator();
  }
  function finishTransition() {
    for(const job of transitionJobs)job.cancel();transitionJobs.clear();
    scenes.forEach(scene=>scene.classList.remove('ca-scene-exiting'));
  }
  function goTo(next, save = true) {
    next=Math.max(0,Math.min(4,Number(next)||0));if(next===state.index)return;
    settleFocus();
    const previous=state.index, direction=next>previous?1:-1, version=++transitionVersion;
    const frames=scenes.map(scene=>{const style=getComputedStyle(scene);return {opacity:style.visibility==='hidden'?0:Number(style.opacity),transform:getComputedStyle(scene.querySelector('.ca-parallax-layer')).transform};});
    const cardFrame={transform:getComputedStyle(card).transform,opacity:getComputedStyle(card).opacity};
    finishTransition();stopEntry();state.index=next;product.dataset.direction=direction>0?'forward':'backward';syncUI();tooltip.hidden=true;
    card.scrollTop=0;
    // Silver Ward keeps one stable background; only its data card gently settles.
    if(previous===4||next===4){
      updateNumbers();
      if(!reduceMotion()&&!systemReduce.matches&&!state.focus){
        const job=animate(card,[{transform:'scale(.985)',opacity:.35},{transform:'scale(1)',opacity:1}],{duration:300,easing:EASE,fill:'both'},transitionJobs);
        job.finished.then(()=>{if(version===transitionVersion){finishTransition();entry(next);}}).catch(()=>{});
      }else entry(next);
      if(save)persist();
      return;
    }
    if(reduceMotion()||systemReduce.matches){
      // One-frame, zero-displacement fade; no translated frames in reduced mode.
      const fade=animate(card,[{opacity:.96},{opacity:1}],{duration:1},transitionJobs);fade.finished.then(()=>{if(version===transitionVersion)finishTransition();}).catch(()=>{});updateNumbers();if(save)persist();return;
    }
    scenes.forEach((scene,i)=>{
      const plane=scene.querySelector('.ca-parallax-layer'),old=frames[i];
      if(i===next){
        // The incoming portrait waits a beat, so two characters never read as one image.
        animate(scene,[{opacity:old.opacity},{opacity:old.opacity,offset:.2},{opacity:1}],{duration:DURATION,easing:EASE,fill:'both'},transitionJobs);
        animate(plane,[{transform:old.opacity>.01?old.transform:`translateX(${direction*36}px)`},{transform:'translateX(0px)'}],{duration:DURATION,easing:EASE,fill:'both'},transitionJobs);
      }else if(old.opacity>.005){
        scene.classList.add('ca-scene-exiting');
        animate(scene,[{opacity:old.opacity},{opacity:0,offset:.8},{opacity:0}],{duration:DURATION,easing:EASE,fill:'both'},transitionJobs);
        animate(plane,[{transform:old.transform},{transform:`translateX(${-direction*36}px)`}],{duration:DURATION,easing:EASE,fill:'both'},transitionJobs);
      }
    });
    const cardOpacity=Math.min(.35,Number(cardFrame.opacity));
    const cardJob=animate(card,[{transform:cardFrame.transform==='none'?`translateX(${direction*32}px) scale(.985)`:cardFrame.transform,opacity:cardOpacity},{opacity:cardOpacity,offset:.12},{transform:'translateX(0px) scale(1)',opacity:1}],{duration:DURATION,easing:EASE,fill:'both'},transitionJobs);
    cardJob.finished.then(()=>{if(version!==transitionVersion)return;finishTransition();entry(next);}).catch(()=>{});
    if(save)persist();
  }
  function applySnapshot(snapshot = {}) {
    if(!snapshot||typeof snapshot!=='object')return;
    const wasBurst = product.classList.contains('ca-burst');
    const flightCount = snapshot.inFlightCount ?? snapshot.inFlight?.length;
    inFlightCount = finite(flightCount ?? inFlightCount, inFlightCount);
    if (wasBurst !== (!externalData || inFlightCount > 0)) syncAmbient();
    if(snapshot.config){state.currency=snapshot.config.currency||'USD';exchangeRate=finite(snapshot.config.usdToCnyRate,7.25);}
    const k=snapshot.kpis||{};
    values.tokens=finite(k.totalTokens,values.tokens);values.requests=finite(k.requests,values.requests);values.cost=finite(k.totalCostUsd,values.cost);
    values.processes=finite(snapshot.processes?.processCount,values.processes);values.average=finite(k.avgCostPerCallUsd,values.average);
    if(Array.isArray(snapshot.models)){values.modelA=finite(snapshot.models[0]?.costUsd,0);values.modelB=finite(snapshot.models[1]?.costUsd,0);}
    const days=snapshot.heatmaps?.daily;
    if(Array.isArray(days)){days.slice(-84).forEach((day,i)=>{if(!day||typeof day!=='object')return;heatValues[i]={date:String(day.date||heatValues[i].date),requests:finite(day.requests,heatValues[i].requests),tokens:finite(day.tokens,heatValues[i].tokens)};});updateHeat();}
    const calls=snapshot.callStream;
    if(Array.isArray(calls))$$('.ca-call').forEach((row,i)=>{const call=calls[i];if(!call)return;text(row.querySelector('strong'),String(call.modelLabel||call.model||''));text(row.querySelector('small'),(call.tools||[]).map(t=>t.name).join(', ')||'—');text(row.querySelector('.ca-call-value'),compact(finite(call.totalTokens,0)));if(call.createdAt)text(row.querySelector('time'),new Date(call.createdAt).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false}));});
    const trend=snapshot.dailyTrend;
    if(Array.isArray(trend)&&trend.length){const latest=trend.slice(-14),max=Math.max(1,...latest.map(day=>finite(day.totalTokens,0)));bars.forEach((bar,i)=>{const raw=latest[i]?finite(latest[i].totalTokens,0)/max*66:0,height=raw?raw:1;if(Number(bar.caHeight)===height)return;const grew=raw>Number(bar.caHeight||0);bar.caHeight=height;attr(bar,'y',72-height);attr(bar,'height',height);attr(bar,'opacity',raw?.65:.22);if(grew&&!reduceMotion()&&visible&&!document.hidden)animate(bar,[{transform:'scaleY(.8)'},{transform:'scaleY(1)'}],{duration:260,easing:EASE});});}
    syncTrendDot();
    const insights=snapshot.heatmaps?.insights;
    if(insights){const totals=$$('.ca-water-stats strong');if(insights.activeDays!=null)totals[0].firstChild.nodeValue=String(insights.activeDays);if(insights.totalDays!=null)text(totals[0].querySelector('span'),' / '+insights.totalDays);if(insights.currentStreakDays!=null)totals[1].firstChild.nodeValue=String(insights.currentStreakDays);if(insights.peakHourLabel)text(panels[2].querySelector('.ca-row span:last-child'),insights.peakHourLabel);}
    if(snapshot.processes)text(panels[1].querySelector('.ca-row span:last-child'),integer(values.processes)+' 个 · '+finite(snapshot.processes.totalMemoryMB,0).toFixed(1)+' MB');
    updateNumbers();product.dataset.updateCount=String(Number(product.dataset.updateCount||0)+1);
  }
  function settleMotion() {
    settleFocus();
    ++transitionVersion;finishTransition();stopEntry();
    for(const job of numericJobs.values()){cancelAnimationFrame(job.frame);job.finish();}
    if(scanJob){scanJob.cancel();scanJob=null;}syncUI();moveIndicator(true);
  }
  function persist() {
    try{window.openai?.setWidgetState?.({modelContent:{concept:'人物场景式监测面板',scene:names[state.index],page:['总览','调用','热力图','费用','代理'][state.index],reducedMotion:reduceMotion(),backgroundAnimation:!reduceMotion(),portraitAnimation:portraitStatus==='running'},privateContent:{index:state.index,compact:state.compact,focus:state.focus,reduce:state.reduce,allowSystemMotion,strength:state.strength,currency:state.currency,proxyEnabled:state.proxyEnabled,portraitVersion:1}})?.catch(()=>{});}catch{}
  }
  function restore(saved) {
    const value=saved?.privateContent;if(value){if(Number.isInteger(value.index))state.index=Math.max(0,Math.min(4,value.index));for(const key of ['compact','focus','reduce','proxyEnabled'])if(typeof value[key]==='boolean')state[key]=value[key];if(value.ambient===false||value.motion===false)state.reduce=true;if(['USD','CNY'].includes(value.currency))state.currency=value.currency;if(Number.isFinite(value.strength))state.strength=Math.max(.2,Math.min(1,value.strength));}
    if(value)allowSystemMotion=value.allowSystemMotion===true;
    settleMotion();updateNumbers();
  }

  buttons.forEach(button=>button.addEventListener('click',()=>goTo(button.dataset.sceneGo)));
  document.addEventListener('keydown',event=>{
    if(!visible||event.defaultPrevented||event.altKey||event.ctrlKey||event.metaKey||!['ArrowLeft','ArrowRight'].includes(event.key)||(event.target instanceof Element&&event.target.closest('input,select,textarea,[contenteditable="true"]')))return;
    const next=Math.max(0,Math.min(4,state.index+(event.key==='ArrowRight'?1:-1)));if(next===state.index)return;
    event.preventDefault();const navFocus=nav.contains(document.activeElement);goTo(next);if(navFocus)buttons[next].focus({preventScroll:true});
  });
  $('.ca-view-art').addEventListener('click',togglePanel);
  $('.ca-ambient-toggle').setAttribute('aria-label','减少动态');
  $('.ca-ambient-toggle').addEventListener('click',()=>{
    const enable=reduceMotion();
    state.reduce=!enable;
    allowSystemMotion=enable && systemReduce.matches;
    settleMotion();
    persist();
  });
  $$('.ca-filter [data-range]').forEach(button=>button.addEventListener('click',()=>{state.range=button.dataset.range;$$('.ca-filter [data-range]').forEach(b=>attr(b,'aria-pressed',b===button));if(!externalData)applySnapshot({kpis:state.range==='7d'?{totalTokens:24180000,requests:312,totalCostUsd:9.426}:{totalTokens:8043414,requests:58,totalCostUsd:2.867}});}));
  $('.ca-currency').addEventListener('click',()=>{state.currency=state.currency==='USD'?'CNY':'USD';updateNumbers();persist();});
  $('[data-metric]').addEventListener('click',event=>{state.metric=state.metric==='requests'?'tokens':'requests';text(event.currentTarget,state.metric==='requests'?'请求次数 ↔ Token':'Token ↔ 请求次数');updateHeat();if(state.index===2)entry(2);});
  heat.addEventListener('pointermove',event=>{
    const cell=event.target.closest('.ca-heat-cell');if(!cell){tooltip.hidden=true;return;}
    text(tooltip,cell.dataset.tip);tooltip.hidden=false;const rect=heat.getBoundingClientRect();
    tooltip.style.transform=`translate(${Math.max(0,Math.min(rect.width-tooltip.offsetWidth,event.clientX-rect.left+8))}px,${event.clientY-rect.top-tooltip.offsetHeight-8}px)`;
  });
  heat.addEventListener('pointerleave',()=>{tooltip.hidden=true;});
  root.addEventListener('agy:proxy',event=>{state.proxyEnabled=Boolean(event.detail.enabled);state.proxyLabel=({ready:'就绪',partial:'待检查',idle:'未启用'})[event.detail.overallStatus]||'待检查';syncUI();});
  systemReduce.addEventListener('change',()=>{allowSystemMotion=false;settleMotion();});
  document.addEventListener('visibilitychange',()=>{syncAmbient();if(document.hidden)settleMotion();});
  new IntersectionObserver(([event])=>{visible=event.isIntersecting;syncAmbient();}).observe(product);
  new ResizeObserver(()=>{measureNav();moveIndicator(true);tooltip.hidden=true;}).observe(nav);
  root.addEventListener('agy:telemetry',event=>{externalData=true;clearInterval(demoTimer);applySnapshot(event.detail);});
  Object.defineProperty(root,'agyController',{configurable:true,value:Object.freeze({applySnapshot:snapshot=>{externalData=true;clearInterval(demoTimer);applySnapshot(snapshot);},goTo,settle:()=>Promise.all([...transitionJobs].map(job=>job.finished.catch(()=>{}))),getState:()=>({...state,reducedMotion:reduceMotion(),duration:DURATION,easing:EASE})})});
  portrait=window.AGYPortraitMotion?.(root,status=>{portraitStatus=status;syncMotionStatus();})||null;
  if(!packed && new URLSearchParams(location.search).get('motion')==='on'){
    allowSystemMotion=systemReduce.matches;
  }
  updateHeat();restore(null);requestAnimationFrame(()=>{moveIndicator(true);entry(state.index);});
  window.addEventListener('openai:set_globals',event=>{if(event.detail?.globals?.widgetState)restore(event.detail.globals.widgetState);});
  // Preview-only 2s clock. A real read-only host snapshot cancels this clock.
  if(globalThis.Tweak){const tweak=new Tweak({container:product,onChange:()=>{settleMotion();persist();}});tweak.addToggle(state,'compact',{label:'窄侧栏预览'});tweak.addToggle(state,'reduce',{label:'减少动态'});tweak.addSlider(state,'strength',{label:'氛围动效强度',min:.2,max:1,step:.05});}
})();

(() => {
  'use strict';
  const root = document.getElementById('agy-character-atlas');
  const controller = root.agyController;
  const find = selector => root.querySelector(selector);
  const legacy = selector => document.querySelector(selector);
  const tabs = ['overview','monitor','heatmap','cost','proxy'];
  const details = legacy('#agy-details');
  const product=find('.ca-product');
  const filter=find('.ca-filter');
  const palette=['--ca-bg','--ca-ink','--ca-muted','--ca-line','--ca-soft','--ca-accent'];
  function syncScenePresentation(){
    const index=controller.getState().index;
    const theme=getComputedStyle(product);
    for(const name of palette){
      const value=theme.getPropertyValue(name).trim();
      if(root.style.getPropertyValue(name)!==value)root.style.setProperty(name,value);
    }
    root.dataset.scene=String(index);
    root.dataset.reducedMotion=String(controller.getState().reducedMotion);
    root.style.colorScheme=index===1?'dark':'light';
    if(index!==4){
      const panel=find('.ca-panel[data-panel="'+index+'"]');
      const caption=panel.querySelector('.ca-caption');
      if(filter.parentNode!==panel)caption.after(filter);
    }
  }
  syncScenePresentation();
  new MutationObserver(syncScenePresentation).observe(product,{
    attributes:true,attributeFilter:['data-scene','class']
  });
  // Keep the detailed metric selector beside the complementary hourly matrix.
  legacy('#hourly-matrix-wrap').closest('.bento-card').querySelector('.card-head')
    .append(legacy('#heatmap-metric-group'));
  const toggle = find('.ca-switch');
  const test = find('.ca-test');
  toggle.disabled = true;
  test.disabled = true;
  toggle.setAttribute('aria-label','免 TUN 代理开关');
  find('.ca-heat').setAttribute('aria-label','84 天活动热力图');
  const portState=find('.ca-panel[data-panel="4"] .ca-row span:last-child');
  portState.textContent='正在检测…';
  root.querySelectorAll('.ca-call').forEach(row => { row.hidden = true; });
  root.querySelectorAll('.ca-caption').forEach(label => {
    if(label.textContent.includes('模拟'))label.textContent='本地监测';
  });
  find('.ca-proxy-copy small').textContent = '正在读取代理状态…';
  find('.ca-test-state').textContent = '';
  find('.ca-row .ca-test-state')?.removeAttribute('aria-busy');
  root.querySelectorAll('.ca-fineprint').forEach(label => {
    label.textContent = '本地监测 · API 官方参考定价';
  });
  controller.applySnapshot({
    kpis:{totalTokens:0,requests:0,totalCostUsd:0},processes:{processCount:0},
    inFlight:[],dailyTrend:Array.from({length:14},()=>({totalTokens:0})),
    heatmaps:{daily:Array.from({length:84},()=>({requests:0,tokens:0})),
      insights:{activeDays:0,totalDays:84,currentStreakDays:0,peakHourLabel:'—'}}
  });
  const select = find('.ca-select');
  select.replaceChildren(new Option('正在连接…',''));
  select.addEventListener('change',()=>{
    legacy('#conv-select').value=select.value;
    legacy('#conv-select').dispatchEvent(new Event('change',{bubbles:true}));
  });
  root.querySelectorAll('[data-range]').forEach(button=>button.addEventListener('click',()=>{
    legacy('#range-group [data-range="'+button.dataset.range+'"]').click();
  }));
  // Synchronize actual page changes without synthesizing navigation clicks.
  // State replies and panel controls must never trigger scroll-to-top behavior.
  let selectedTab=0;
  new MutationObserver(()=>{
    const index=controller.getState().index;
    if(index===selectedTab)return;
    selectedTab=index;
    window.dispatchEvent(new CustomEvent('agy:select-tab',{detail:tabs[index]}));
  }).observe(find('.ca-product'),{attributes:true,attributeFilter:['data-scene']});
  legacy('#tab-nav').addEventListener('click',event=>{
    const index=tabs.indexOf(event.target.closest('[data-tab]')?.dataset.tab);
    if(index>=0){selectedTab=index;controller.goTo(index);}
  });
  find('.ca-currency').addEventListener('click',()=>legacy('#currency-btn').click());
  toggle.addEventListener('change',()=>{
    toggle.disabled=true;
    legacy('#proxy-master-toggle').checked=toggle.checked;
    legacy('#proxy-master-toggle').dispatchEvent(new Event('change',{bubbles:true}));
  });
  test.addEventListener('click',()=>legacy('#proxy-test-btn').click());
  new MutationObserver(()=>{
    find('.ca-test-state').textContent=legacy('#proxy-test-result').textContent;
  }).observe(legacy('#proxy-test-result'),{childList:true,subtree:true,characterData:true});
  new MutationObserver(()=>{
    toggle.disabled=legacy('#proxy-master-toggle').disabled;
  }).observe(legacy('#proxy-master-toggle'),{attributes:true,attributeFilter:['disabled']});
  window.addEventListener('agy:proxy',event=>{
    const data=event.detail;
    root.dispatchEvent(new CustomEvent('agy:proxy',{detail:data}));
    toggle.disabled=false;
    test.disabled=false;
    find('.ca-proxy-copy small').textContent=data.proxyUrl||'未配置';
    find('.ca-proxy-copy small:last-child').textContent=data.restartRequired?'待新进程生效':'标准代理环境';
    find('.ca-ward-state').textContent=({ready:'就绪',partial:'待检查',idle:'未启用'})[data.overallStatus]||'待检查';
    portState.textContent=({ready:'检查通过',partial:'请查看详细诊断',idle:'未启用'})[data.overallStatus]||'请查看详细诊断';
    find('.ca-toggle-copy').textContent=data.enabled?'免 TUN 已开启':'免 TUN 已关闭';
    find('.ca-test-state').textContent=data.lastError||'';
  });
  window.addEventListener('agy:snapshot',event=>{
    const {snapshot,currency}=event.detail;
    const nativeSelect=legacy('#conv-select');
    if(snapshot.meta.scope==='all'){
      if(select.options.length!==1||select.options[0].textContent!=='全部会话'){
        select.replaceChildren(new Option('全部会话',''));
      }
    }else{
      if(select.innerHTML!==nativeSelect.innerHTML)select.innerHTML=nativeSelect.innerHTML;
      select.value=nativeSelect.value;
    }
    select.disabled=nativeSelect.disabled;
    root.querySelectorAll('.ca-filter [data-range]').forEach(button=>{
      button.setAttribute('aria-pressed',String(button.dataset.range===snapshot.meta.range));
    });
    const calls=snapshot.callStream||[];
    root.querySelectorAll('.ca-call').forEach((row,index)=>{row.hidden=!calls[index];});
    const models=snapshot.models||[];
    ['a','b'].forEach((suffix,index)=>{
      const amount=find('.ca-model-'+suffix);
      const row=amount.closest('.ca-row');
      if(row)row.hidden=!models[index];
      const label=row.querySelector('div');
      if(label?.firstChild)label.firstChild.nodeValue=models[index]?.modelLabel||models[index]?.label||models[index]?.model||'—';
    });
    const trend=find('.ca-trend');
    const latest=(snapshot.dailyTrend||[]).slice(-14);
    const max=Math.max(1,...latest.map(day=>day.requests));
    const line=trend.querySelector('.ca-trend-line');
    if(line){
      line.setAttribute('d',latest.map((day,i)=>(i?'L':'M')+(8+i*21)+','+(72-day.requests/max*60)).join(' ')||'M0 72');
      const area=trend.querySelector('.ca-trend-area');
      if(area)area.setAttribute('d',line.getAttribute('d')+'L281 72L8 72Z');
    }
    controller.applySnapshot({...snapshot,config:{...snapshot.config,currency}});
  });
  // Show real connection failures in the main scene as well as the detailed view.
  const status=document.createElement('span');
  status.className='ca-connection-status';
  status.setAttribute('role','status');
  details.before(status);
  new MutationObserver(()=>{
    const message=legacy('#meta-summary').textContent;
    status.textContent=/失败|异常/.test(message)?message:'';
  }).observe(legacy('#meta-summary'),{childList:true,subtree:true,characterData:true});
})();

(() => {
  'use strict';

  const state = {
    conversationId: window.sidecar?.conversationId || '',
    scope: 'current',
    range: 'session',
    currency: null,
    heatmapMetric: 'requests',
    callSearch: '',
    callModel: '',
    polling: true,
    etag: '',
    snapshot: null,
    proxyStatus: null,
    selectedScript: 'launch-agy-proxy.bat',
    activeTab: 'overview',
  };

  const TAB_META = {
    overview: {
      title: '总览',
    },
    monitor: {
      title: '调用与进程',
    },
    heatmap: {
      title: '活动热力图',
    },
    cost: {
      title: '模型参考费用',
    },
    proxy: {
      title: '免 TUN 代理',
    },
  };

  const HOOK_EVENT_LABELS = {
    SessionStart: '会话启动',
    PreInvocation: '模型调用中',
    PostInvocation: '模型响应完成',
    PostToolUse: '工具调用完成',
    Stop: '轮次结束',
  };

  const ALERT_SOURCE_LABELS = {
    transcript: '会话日志',
    hook: '生命周期钩子',
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => [...document.querySelectorAll(sel)];
  const on = (sel, ev, fn) => {
    const el = $(sel);
    if (el) el.addEventListener(ev, fn);
  };

  async function sidecarFetch(path, init = {}) {
    if (!window.sidecar?.fetch) throw new Error('宿主鉴权通道尚未就绪');
    const f = window.sidecar.fetch.bind(window.sidecar);
    return f(path, init);
  }

  // ---------- Native AGY Client Theme Sync ----------
  function syncScheme() {
    const rootStyle = document.documentElement.style;
    const hasHostBg = Boolean(rootStyle.getPropertyValue('--background'));
    let theme = null;

    if (hasHostBg) {
      const probe = document.createElement('span');
      probe.style.cssText = 'position:absolute;visibility:hidden;color:var(--background, #f7f7f8)';
      document.documentElement.appendChild(probe);
      const c = getComputedStyle(probe).color;
      probe.remove();
      const nums = (c.match(/[\d.]+/g) || []).map(Number);
      if (nums.length >= 3) {
        const scale = c.startsWith('color(') ? 1 : 255;
        const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        theme = lum < 0.5 ? 'dark' : 'light';
      }
    } else if (window.matchMedia) {
      theme = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }

    if (theme && document.documentElement.dataset.theme !== theme) {
      document.documentElement.dataset.theme = theme;
    }
    const badge = $('#theme-badge');
    if (badge) {
      badge.textContent = hasHostBg
        ? `跟随 AGY 主题 (${theme === 'dark' ? '深色' : '浅色'})`
        : `跟随系统主题 (${theme === 'dark' ? '深色' : '浅色'})`;
    }
  }

  syncScheme();
  new MutationObserver(() => syncScheme()).observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['style'],
  });
  if (window.matchMedia) {
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => syncScheme());
  }

  const fmtInt = (n) => Number(n || 0).toLocaleString('en-US');
  const fmtCompact = (n) => {
    const num = Number(n || 0);
    if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(2)}M`;
    if (num >= 1_000) return `${(num / 1_000).toFixed(1)}K`;
    return String(num);
  };

  function esc(str) {
    return String(str ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function fmtMoney(usd, snap) {
    const cur = state.currency || snap?.config?.currency || 'USD';
    const rate = snap?.config?.usdToCnyRate || 7.25;
    const val = cur === 'CNY' ? Number(usd || 0) * rate : Number(usd || 0);
    const symbol = cur === 'CNY' ? '¥' : '$';
    return `${symbol}${val.toFixed(val >= 1 ? 3 : 4)}`;
  }

  function fmtTime(iso) {
    if (!iso) return '-';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '-';
    return d.toLocaleTimeString('zh-CN', { hour12: false });
  }

  // ---------- Compositor-Driven Tooltip ----------
  function showTooltip(ev, html) {
    const tip = $('#tooltip');
    if (!tip) return;
    tip.innerHTML = html;
    tip.hidden = false;
    const rect = tip.getBoundingClientRect();
    const x = Math.max(8, Math.min(window.innerWidth - rect.width - 8, ev.clientX + 12));
    const y = Math.max(8, Math.min(window.innerHeight - rect.height - 8, ev.clientY + 12));
    tip.style.setProperty('--tip-x', `${x}px`);
    tip.style.setProperty('--tip-y', `${y}px`);
  }

  function hideTooltip() {
    const tip = $('#tooltip');
    if (tip) tip.hidden = true;
  }

  // ---------- Segmented Micro-Block Meter (Bento Funnel / Share Style) ----------
  function renderBlockMeter(ratio, tone = 'good') {
    const pct = Math.max(0, Math.min(100, (Number(ratio) || 0) * 100));
    return `<div class="meter-track" aria-hidden="true"><span class="meter-fill ${tone}" style="--meter-pct:${pct}%"></span></div>`;
  }

  function revealRecentHeatmap() {
    const wrap = $('#daily-heatmap-wrap');
    if (state.activeTab === 'heatmap' && $('.tm-viewport').clientWidth < 540) {
      requestAnimationFrame(() => { wrap.scrollLeft = wrap.scrollWidth - wrap.clientWidth; });
    }
  }

  window.addEventListener('agy:select-tab',event=>switchTab(event.detail,false));

  function switchTab(nextTab, routeFocus = true) {
    if (!TAB_META[nextTab]) return;
    state.activeTab = nextTab;
    $$('#tab-nav button').forEach((button) => {
      const active = button.dataset.tab === nextTab;
      button.classList.toggle('active', active);
      if (active) button.setAttribute('aria-current', 'page');
      else button.removeAttribute('aria-current');
    });
    $$('.tab-panel').forEach((panel) => {
      const active = panel.id === `panel-${nextTab}`;
      panel.classList.toggle('active', active);
      panel.setAttribute('aria-hidden', String(!active));
    });
    $('#context-controls').hidden = nextTab === 'proxy';
    $('#page-heading').textContent = TAB_META[nextTab].title;
    const menu = $('#more-menu');
    if (typeof menu.hidePopover === 'function') menu.hidePopover();
    else { menu.hidden = true; $('#more-btn').setAttribute('aria-expanded', 'false'); }
    hideTooltip();
    if (routeFocus) {
      window.scrollTo({ top: 0, behavior: 'instant' });
      $('#page-heading').focus({ preventScroll: true });
    }
    if (state.snapshot) {
      if (nextTab === 'overview') renderDailyTrendChart($('#overview-trend-chart'), state.snapshot.dailyTrend, state.snapshot);
      if (nextTab === 'cost') renderDailyCostChart($('#cost-daily-chart'), state.snapshot.dailyTrend, state.snapshot);
    }
    if (nextTab === 'heatmap') { revealRecentHeatmap(); state.heatmapInitialized = true; }
    if (nextTab === 'proxy') fetchProxyStatus(!state.proxyStatus);
  }

  // Horizontal cubic controls keep interpolated values inside adjacent samples.
  function smoothPath(points) {
    if (!points.length) return '';
    if (points.length === 1) return `M${points[0].x - 4},${points[0].y}h8`;
    return points.reduce((path, point, index) => {
      if (!index) return `M${point.x},${point.y}`;
      const prev = points[index - 1];
      const dx = (point.x - prev.x) / 3;
      return path + `C${prev.x + dx},${prev.y} ${point.x - dx},${point.y} ${point.x},${point.y}`;
    }, '');
  }

  function bindChartHover(container) {
    const line = container.querySelector('.chart-crosshair');
    container.querySelectorAll('.chart-hit').forEach((hit) => {
      const show = (event) => {
        line.setAttribute('x1', hit.dataset.x);
        line.setAttribute('x2', hit.dataset.x);
        line.style.opacity = '.65';
        const box = hit.getBoundingClientRect();
        showTooltip(event.type === 'focus' ? { clientX: box.x + box.width / 2, clientY: box.y + 24 } : event, hit.dataset.tip);
      };
      hit.addEventListener('pointermove', show);
      hit.addEventListener('focus', show);
      const hide = () => { line.style.opacity = '0'; hideTooltip(); };
      hit.addEventListener('pointerleave', hide);
      hit.addEventListener('blur', hide);
    });
  }

  function renderTrend(container, dailyTrend, snap, cost = false) {
    if (!dailyTrend?.length) {
      container.innerHTML = '<div class="empty-state">暂无趋势数据</div>';
      return;
    }
    const w = Math.max(280, container.clientWidth || 640);
    const h = w > 500 ? 228 : 184;
    const left = 0, right = w, top = 26, bottom = h - 24;
    const height = bottom - top;
    const maxTok = Math.max(1, ...dailyTrend.map((d) => Number(d.totalTokens) || 0));
    const maxLine = Math.max(cost ? .01 : 1, ...dailyTrend.map((d) => Number(cost ? d.costUsd : d.requests) || 0));
    const slot = (right - left) / dailyTrend.length;
    const barWidth = Math.max(1, Math.min(10, slot * .38));
    const points = dailyTrend.map((d, i) => ({ x: left + slot * (i + .5), y: bottom - (Number(cost ? d.costUsd : d.requests) || 0) / maxLine * height }));
    const path = smoothPath(points);
    const gradientId = `${container.id}-area`;
    const lineColor = cost ? 'var(--tm-accent)' : 'var(--tm-chart-line)';
    // Cost is a single series: the line and its area carry it, without duplicate columns.
    const bars = cost ? '' : dailyTrend.map((d, i) => {
      const x = points[i].x - barWidth / 2;
      const hi = (Number(d.inputTokens) || 0) / maxTok * height;
      const ho = (Number(d.outputTokens) || 0) / maxTok * height;
      return `<rect x="${x}" y="${bottom - hi}" width="${barWidth}" height="${hi}" rx="2" fill="var(--tm-accent)" opacity=".8"/><rect x="${x}" y="${bottom - hi - ho}" width="${barWidth}" height="${ho}" rx="2" fill="var(--tm-chart-output)"/>`;
    }).join('');
    const hits = dailyTrend.map((d, i) => {
      const tip = `${esc(d.date)}<br>请求 ${fmtInt(d.requests)}<br>输入 ${fmtInt(d.inputTokens)} · 输出 ${fmtInt(d.outputTokens)}<br>参考费用 ${fmtMoney(d.costUsd, snap)}`;
      return `<rect class="chart-hit" x="${left + i * slot}" y="${top}" width="${slot}" height="${height}" data-x="${points[i].x}" data-tip="${esc(tip)}" tabindex="0" role="img" aria-label="${esc(`${d.date}，${d.requests} 次请求，${d.totalTokens} Token，参考费用 ${fmtMoney(d.costUsd, snap)}`)}"/>`;
    }).join('');
    const first = points[0], last = points.at(-1);
    const area = points.length > 1 ? `${path}L${last.x},${bottom}L${first.x},${bottom}Z` : '';
    container.innerHTML = `<svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" aria-label="${cost ? '费用' : 'Token 与请求'}趋势">
      <defs><linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${lineColor}" stop-opacity=".13"/><stop offset="1" stop-color="${lineColor}" stop-opacity="0"/></linearGradient></defs>
      ${[.25,.75].map((v) => `<line x1="0" x2="${w}" y1="${top + height * v}" y2="${top + height * v}" stroke="var(--tm-border-hairline)" stroke-dasharray="3 5"/>`).join('')}
      <text x="0" y="12" fill="var(--tm-fg-muted)" font-size="10.5">${cost ? fmtMoney(maxLine, snap) : `${fmtCompact(maxTok)} Token`}</text>
      ${cost ? '' : `<text x="${w}" y="12" text-anchor="end" fill="var(--tm-fg-muted)" font-size="10.5">${fmtInt(maxLine)} 请求</text>`}
      <line x1="0" x2="${w}" y1="${bottom}" y2="${bottom}" stroke="var(--tm-border-hairline)"/>
      <path d="${area}" fill="url(#${gradientId})"/>${bars}<path d="${path}" fill="none" stroke="${lineColor}" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"/>
      <circle cx="${last.x}" cy="${last.y}" r="2.6" fill="${lineColor}"/>
      <line class="chart-crosshair" x1="0" x2="0" y1="${top}" y2="${bottom}"/>
      <text x="0" y="${h - 2}" fill="var(--tm-fg-muted)" font-size="10.5">${esc(dailyTrend[0].date)}</text><text x="${w}" y="${h - 2}" text-anchor="end" fill="var(--tm-fg-muted)" font-size="10.5">${dailyTrend.length > 1 ? esc(dailyTrend.at(-1).date) : ''}</text>${hits}</svg>`;
    bindChartHover(container);
  }

  function renderDailyTrendChart(container, dailyTrend, snap) {
    renderTrend(container, dailyTrend, snap);
  }

  function renderDailyCostChart(container, dailyTrend, snap) {
    renderTrend(container, dailyTrend, snap, true);
  }

  function renderQuotaBars(container, quota) {
    const pace = quota.pace || {};
    $('#quota-pace-hint').textContent = `${pace.requestsPerHour5h || 0} 次/h`;
    const base = Math.max(1, quota.monthlyRequests?.used || 0, quota.dailyRequests?.used || 0, quota.fiveHour?.used || 0);
    const rows = [
      { label: '近 5 小时', value: quota.fiveHour?.used || 0, tone: 'good' },
      { label: '今日', value: quota.dailyRequests?.used || 0, tone: 'primary' },
      { label: '本月', value: quota.monthlyRequests?.used || 0, tone: 'muted' },
    ];
    const warnings = quota.rateLimitEvents?.length || 0;
    container.innerHTML = rows.map((row) => `<div class="meter-row"><div class="meter-top"><span class="meter-name">${row.label}</span><span class="meter-val">${fmtInt(row.value)} 次</span></div>${renderBlockMeter(row.value / base, row.tone)}</div>`).join('') +
      `<div class="insight-banner ${warnings ? 'warn' : ''}">${warnings ? `${warnings} 条限流记录` : '暂无限流记录'} · 预计 ${fmtInt(pace.projectedDailyRequests)} 次/日</div>`;
  }

  function renderOverviewModels(container, models, snap) {
    if (!models || models.length === 0) {
      container.innerHTML = '<div class="empty-state">暂无模型消耗数据</div>';
      return;
    }
    const tones = ['primary', 'good', 'muted', 'warn'];
    container.innerHTML = models.slice(0, 6).map((m, idx) => `
      <div class="meter-row">
        <div class="meter-top">
          <span class="meter-name" title="${esc(m.model)}"><strong>${esc(m.label)}</strong> <span class="hint mono">${fmtInt(m.requests)} 次</span></span>
          <span class="meter-val mono"><strong>${fmtCompact(m.totalTokens)}</strong> <span class="hint">${m.sharePct.toFixed(1)}%</span></span>
        </div>
        ${renderBlockMeter(m.sharePct / 100, tones[idx % tones.length], 16)}
      </div>
    `).join('');
  }

  function renderOverviewCalls(container, calls, snap) {
    if (!calls || calls.length === 0) {
      container.innerHTML = '<div class="empty-state">暂无近期调用</div>';
      return;
    }
    container.innerHTML = calls.slice(0, 6).map((c) => {
      const toolsStr = (c.tools || []).map((t) => t.name).join(', ');
      const subText = toolsStr
        ? `${fmtTime(c.createdAt)} · ${toolsStr}`
        : `${fmtTime(c.createdAt)} · ${c.conversationTitle}`;
      return `
        <div class="compact-row">
          <div class="compact-left">
            <span class="compact-badge mono">#${c.stepIndex}</span>
            <div class="compact-text">
              <div class="compact-title">${esc(c.modelLabel)}</div>
              <div class="compact-sub mono">${esc(subText)}</div>
            </div>
          </div>
          <div class="compact-right mono">
            <strong>${fmtCompact(c.totalTokens)}</strong>
            <span>${fmtMoney(c.costUsd, snap)}</span>
          </div>
        </div>
      `;
    }).join('');
  }

  function renderModelsTable(container, models, snap) {
    if (!models || models.length === 0) {
      container.innerHTML = '<div class="empty-state">暂无模型消耗数据</div>';
      return;
    }
    container.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>模型</th>
            <th>请求</th>
            <th>总 Token</th>
            <th>官方 API 单价 ($/1M)</th>
            <th>参考费用</th>
          </tr>
        </thead>
        <tbody>
          ${models.map((m) => `
            <tr>
              <td>
                <strong>${esc(m.label)}</strong>
                <div class="hint mono">${esc(m.model)}</div>
                ${m.unitPricing?.source ? `<div class="hint">${esc(m.unitPricing.source)}</div>` : ''}
              </td>
              <td>${fmtInt(m.requests)}</td>
              <td>${fmtCompact(m.totalTokens)}</td>
              <td class="mono hint">入 $${Number(m.unitPricing?.inputPer1M ?? 0)} · 缓 $${Number(m.unitPricing?.cacheReadPer1M ?? 0)} · 出 $${Number(m.unitPricing?.outputPer1M ?? 0)}</td>
              <td>${fmtMoney(m.costUsd, snap)}</td>
            </tr>
          `).join('')}
        </tbody>
      </table>
    `;
  }

  function renderMonitorTab(snap) {
    const calls = snap.callStream || [];
    const inFlight = snap.inFlight || [];

    const modelSel = $('#call-model-filter');
    const prevModel = state.callModel;
    const distinctModels = [...new Set(calls.map((c) => c.model))].filter(Boolean);
    modelSel.innerHTML = '<option value="">全部模型</option>' +
      distinctModels.map((m) => `<option value="${esc(m)}">${esc(m)}</option>`).join('');
    if (prevModel && distinctModels.includes(prevModel)) modelSel.value = prevModel;

    $('#inflight-banner').innerHTML = inFlight.map((f) => `
      <div class="inflight-item">
        <span><strong>进行中调用</strong> · ${esc(f.conversationTitle)}（${esc(HOOK_EVENT_LABELS[f.hookEventName] || f.hookEventName || '模型调用中')}）</span>
        <span class="pill info">${esc(f.lastTool || '等待模型响应')} · ${fmtTime(f.ts)}</span>
      </div>
    `).join('');

    const q = state.callSearch.trim().toLowerCase();
    const filtered = calls.filter((c) => {
      if (state.callModel && c.model !== state.callModel) return false;
      if (!q) return true;
      const toolText = (c.tools || []).map((t) => t.name).join(' ').toLowerCase();
      return (
        c.model.toLowerCase().includes(q) ||
        c.modelLabel.toLowerCase().includes(q) ||
        c.conversationTitle.toLowerCase().includes(q) ||
        toolText.includes(q)
      );
    });

    $('#call-stream-table').innerHTML = filtered.length
      ? `<table>
          <thead><tr><th>时间</th><th>会话 / 步骤</th><th>模型</th><th>输入</th><th>输出</th><th>参考费用</th><th>工具调用</th></tr></thead>
          <tbody>
            ${filtered.slice(0, 60).map((c) => `
              <tr>
                <td class="mono">${fmtTime(c.createdAt)}</td>
                <td>${esc(c.conversationTitle)} <span class="hint mono">#${c.stepIndex}</span></td>
                <td class="mono">${esc(c.model)}</td>
                <td>${fmtCompact(c.inputTokens)}</td>
                <td>${fmtCompact(c.outputTokens)}</td>
                <td>${fmtMoney(c.costUsd, snap)}</td>
                <td class="mono">${esc((c.tools || []).map((t) => t.name).join(', ') || '-')}</td>
              </tr>
            `).join('')}
          </tbody>
        </table>`
      : '<div class="empty-state">当前筛选条件下暂无 AI 调用记录</div>';

    renderOverviewCalls($('#overview-calls-preview'), calls, snap);

    const proc = snap.processes;
    if (proc) {
      $('#proc-summary-hint').textContent = `匹配 ${proc.processCount} 个进程 · 合计 ${proc.totalMemoryMB} MB · ${fmtTime(proc.sampledAt)}`;
      $('#self-health-pills').innerHTML = `
        <span class="pill info">插件 PID ${proc.self.pid}</span>
        <span class="pill">常驻内存 ${proc.self.rssMB} MB</span>
        <span class="pill">堆内存 ${proc.self.heapUsedMB} MB</span>
        <span class="pill">已运行 ${proc.self.uptimeSec} 秒</span>
        <span class="pill">${esc(proc.self.nodeVersion)}</span>
      `;
      $('#process-list-table').innerHTML = proc.processes.length
        ? `<table>
            <thead><tr><th>进程名</th><th>PID</th><th>工作集内存</th><th>CPU 时间</th></tr></thead>
            <tbody>
              ${proc.processes.map((p) => `
                <tr>
                  <td class="mono"><strong>${esc(p.name)}</strong></td>
                  <td class="mono">${p.pid}</td>
                  <td class="mono">${p.memoryMB} MB</td>
                  <td class="mono">${p.cpuSec !== null ? `${p.cpuSec} 秒` : '-'}</td>
                </tr>
              `).join('')}
            </tbody>
          </table>`
        : '<div class="empty-state">当前未检测到匹配允许列表的活跃进程</div>';

      const pe = proc.proxyEnv;
      $('#proxy-env-box').innerHTML = `

        ${pe.entries.length
          ? pe.entries.map((e) => `<div class="proxy-row"><span class="mono"><strong>${esc(e.name)}</strong></span><span class="mono">${esc(e.value)}</span></div>`).join('')
          : '<div class="hint">当前进程未配置代理变量</div>'}
      `;
    }

    const hs = snap.hooksSummary || { totalEvents: 0, recentEvents: [] };
    $('#hook-events-hint').textContent = `累计 ${hs.totalEvents} 条事件`;
    $('#hooks-recent-list').innerHTML = hs.recentEvents.length
      ? hs.recentEvents.slice(0, 8).map((ev) => `
          <div class="hook-row">
            <span class="mono"><strong>${esc(HOOK_EVENT_LABELS[ev.hookEventName] || ev.hookEventName)}</strong> ${ev.toolName ? `(${esc(ev.toolName)})` : ''}</span>
            <span class="mono hint">${fmtTime(ev.ts)}</span>
          </div>
        `).join('')
      : '<div class="empty-state">暂无被动生命周期事件记录</div>';
  }

  function renderHeatmaps(snap) {
    const previousHeatScroll = $('#daily-heatmap-wrap').scrollLeft;
    const ins = snap.heatmaps.insights || {};
    $('#heatmap-insights').innerHTML = `
      <div class="insight-box"><div class="lbl">84 天活跃天数</div><div class="val">${ins.activeDays || 0} / ${ins.totalDays || 84}</div></div>
      <div class="insight-box"><div class="lbl">当前连续活跃</div><div class="val">${ins.currentStreakDays || 0} 天</div></div>
      <div class="insight-box"><div class="lbl">活跃日均请求</div><div class="val">${ins.avgDailyRequests || 0} 次</div></div>
      <div class="insight-box"><div class="lbl">高峰时段</div><div class="val">${esc(ins.peakHourLabel || '暂无')}</div></div>
    `;
    const peakPill = $('#heatmap-peak-pill');
    if (peakPill) {
      peakPill.textContent = `高峰：${ins.peakHourLabel || '暂无'}`;
    }

    const metric = state.heatmapMetric;
    const daily = snap.heatmaps.daily || [];
    const maxDaily = Math.max(0.00001, ...daily.map((d) => Number(d[metric] || 0)));

    const firstWeekday = daily[0]?.weekday ?? 0;
    const cells = [];
    for (let i = 0; i < firstWeekday; i += 1) cells.push(null);
    for (const d of daily) cells.push(d);

    const weeks = [];
    for (let i = 0; i < cells.length; i += 7) {
      weeks.push(cells.slice(i, i + 7));
    }

    const dayNames = ['日', '一', '二', '三', '四', '五', '六'];
    let dailyHtml = `<div class="heatmap-grid" style="grid-template-columns: 28px repeat(${weeks.length}, 1fr);">`;
    for (let row = 0; row < 7; row += 1) {
      dailyHtml += `<div class="matrix-label">${dayNames[row]}</div>`;
      for (let col = 0; col < weeks.length; col += 1) {
        const cell = weeks[col][row];
        if (!cell) {
          dailyHtml += '<div></div>';
        } else {
          const val = Number(cell[metric] || 0);
          const lvl = val <= 0 ? 0 : Math.min(4, Math.ceil((val / maxDaily) * 4));
          const tip = `${cell.date} (周${dayNames[cell.weekday]})<br>请求: ${fmtInt(cell.requests)} 次<br>Token: ${fmtInt(cell.tokens)}<br>参考费用: ${fmtMoney(cell.costUsd, snap)}`;
          dailyHtml += `<div class="heat-cell" data-level="${lvl}" data-tip="${esc(tip)}"></div>`;
        }
      }
    }
    dailyHtml += '</div>';
    dailyHtml += `
      <div class="heat-legend">
        <span>少</span>
        <div class="heat-cell" data-level="0"></div>
        <div class="heat-cell" data-level="1"></div>
        <div class="heat-cell" data-level="2"></div>
        <div class="heat-cell" data-level="3"></div>
        <div class="heat-cell" data-level="4"></div>
        <span>多</span>
      </div>
    `;
    $('#daily-heatmap-wrap').innerHTML = dailyHtml;
    $('#daily-heatmap-wrap').scrollLeft = previousHeatScroll;
    if (!state.heatmapInitialized && state.activeTab === 'heatmap') { revealRecentHeatmap(); state.heatmapInitialized = true; }

    const matrix = snap.heatmaps.hourlyMatrix || [];
    let maxCell = 0.00001;
    for (const r of matrix) {
      for (const c of r) maxCell = Math.max(maxCell, Number(c[metric] || 0));
    }

    let mHtml = '<div class="matrix-grid"><div></div>';
    for (let h = 0; h < 24; h += 1) {
      mHtml += `<div class="matrix-label">${String(h).padStart(2, '0')}</div>`;
    }
    for (let w = 0; w < 7; w += 1) {
      mHtml += `<div class="matrix-label">周${dayNames[w]}</div>`;
      for (let h = 0; h < 24; h += 1) {
        const cell = matrix[w]?.[h] || { requests: 0, tokens: 0, costUsd: 0 };
        const val = Number(cell[metric] || 0);
        const lvl = val <= 0 ? 0 : Math.min(4, Math.ceil((val / maxCell) * 4));
        const tip = `周${dayNames[w]} ${String(h).padStart(2, '0')}:00-${String(h).padStart(2, '0')}:59<br>请求: ${fmtInt(cell.requests)} 次<br>Token: ${fmtInt(cell.tokens)}<br>参考费用: ${fmtMoney(cell.costUsd, snap)}`;
        mHtml += `<div class="heat-cell" data-level="${lvl}" data-tip="${esc(tip)}"></div>`;
      }
    }
    mHtml += '</div>';
    $('#hourly-matrix-wrap').innerHTML = mHtml;

    $$('#panel-heatmap .heat-cell[data-tip]').forEach((el) => {
      el.addEventListener('mousemove', (ev) => showTooltip(ev, el.getAttribute('data-tip')));
      el.addEventListener('mouseleave', hideTooltip);
    });
  }

  function renderCostTab(snap) {
    renderDailyCostChart($('#cost-daily-chart'), snap.dailyTrend, snap);
    renderModelsTable($('#cost-models-table'), snap.models, snap);

    const convs = [...(snap.conversations || [])].sort((a, b) => b.totalCostUsd - a.totalCostUsd).slice(0, 12);
    $('#cost-convs-table').innerHTML = convs.length
      ? convs.map((c, idx) => `
          <div class="compact-row clickable conv-row" data-conv="${esc(c.id)}">
            <div class="compact-left">
              <span class="compact-badge mono">${idx + 1}</span>
              <div class="compact-text">
                <div class="compact-title">${esc(c.title)}</div>
                <div class="compact-sub mono">${fmtInt(c.requestCount)} 次请求 · ${fmtCompact(c.totalTokens)} Token</div>
              </div>
            </div>
            <div class="compact-right mono">
              <strong>${fmtMoney(c.totalCostUsd, snap)}</strong>
            </div>
          </div>
        `).join('')
      : '<div class="empty-state">暂无会话数据</div>';

    $$('.conv-row').forEach((row) => {
      row.addEventListener('click', () => {
        state.conversationId = row.getAttribute('data-conv') || '';
        state.scope = 'current';
        state.etag = '';
        syncControls();
        fetchTelemetry(true);
      });
    });

    const alerts = snap.quota?.rateLimitEvents || [];
    $('#rate-limit-list').innerHTML = alerts.length
      ? alerts.map((a) => `
          <div class="step-item">
            <div>
              <strong>${esc(ALERT_SOURCE_LABELS[a.source] || a.source)}</strong> <span class="hint mono">${fmtTime(a.createdAt)}</span>
              <div class="hint">${esc(a.excerpt)}</div>
            </div>
            <span class="pill bad">告警</span>
          </div>
        `).join('')
      : '<div class="empty-state">未发现 429 / 配额 / 预算超限告警</div>';
  }

  function renderSnapshot(snap) {
    state.snapshot = snap;
    if (!state.currency) state.currency = snap.config.currency;
    if (!state.conversationId && snap.meta.activeConversationId) {
      state.conversationId = snap.meta.activeConversationId;
    }

    const select = $('#conv-select');
    const currentVal = state.conversationId || snap.meta.activeConversationId;
    select.innerHTML = (snap.conversations || []).map((c) => {
      return `<option value="${esc(c.id)}">${esc(c.title)} (${c.requestCount}轮)</option>`;
    }).join('') || '<option value="">未发现本地会话</option>';
    if (currentVal) select.value = currentVal;

    $('#meta-summary').textContent = `会话 ${snap.meta.conversationCount} · ${fmtTime(snap.meta.generatedAt)}`;

    const k = snap.kpis;
    $('#kpi-tokens').textContent = fmtCompact(k.totalTokens);
    $('#kpi-tokens-sub').textContent = `共 ${fmtInt(k.requests)} 次请求 · 均次 ${fmtCompact(k.avgTokensPerCall)}`;
    $('#kpi-token-pills').innerHTML = `
      <span class="pill info">入 ${fmtCompact(k.inputTokens)}</span>
      <span class="pill good">出 ${fmtCompact(k.outputTokens)}</span>
    `;

    const dq = snap.quota.dailyRequests;
    $('#kpi-quota').textContent = fmtInt(dq.used);
    $('#kpi-quota-sub').textContent = `今日 · 近 5h ${fmtInt(snap.quota.fiveHour.used)} 次`;
    $('#kpi-quota-foot').textContent = `${snap.quota.pace?.requestsPerHour5h || 0} 次/h · 限流 ${snap.quota.rateLimitEvents.length}`;

    $('#kpi-cost').textContent = fmtMoney(k.totalCostUsd, snap);
    $('#kpi-cost-sub').textContent = `均次调用约 ${fmtMoney(k.avgCostPerCallUsd, snap)}`;
    $('#kpi-cost-badge').innerHTML = `<span class="pill">官方 API 参考估算</span>`;

    const procCount = snap.processes?.processCount ?? 0;
    $('#kpi-monitor').textContent = fmtInt(procCount);
    $('#kpi-monitor-sub').textContent = `${k.activeCallCount} 调用中 · ${snap.processes?.totalMemoryMB ?? 0} MB`;

    const monitorBadge = $('#nav-badge-monitor');
    if (monitorBadge) {
      monitorBadge.textContent = String(procCount);
    }

    renderDailyTrendChart($('#overview-trend-chart'), snap.dailyTrend, snap);
    renderQuotaBars($('#overview-quota-bars'), snap.quota, snap);
    renderOverviewModels($('#overview-models-table'), snap.models, snap);
    renderMonitorTab(snap);
    renderHeatmaps(snap);
    renderCostTab(snap);
    syncControls();
    window.dispatchEvent(new CustomEvent('agy:snapshot',{detail:{snapshot:snap,currency:state.currency}}));
  }

  function syncControls() {
    $$('#scope-group button').forEach((b) => { b.classList.toggle('active', b.dataset.scope === state.scope); b.setAttribute('aria-pressed', String(b.dataset.scope === state.scope)); });
    $('#conv-select').disabled = state.scope === 'all';
    $('#conv-select').title = state.scope === 'all' ? '统计全部会话，在更多操作中切回当前会话' : '选择会话';
    $$('#range-group button').forEach((b) => { b.classList.toggle('active', b.dataset.range === state.range); b.setAttribute('aria-pressed', String(b.dataset.range === state.range)); });
    $$('#heatmap-metric-group button').forEach((b) => { b.classList.toggle('active', b.dataset.metric === state.heatmapMetric); b.setAttribute('aria-pressed', String(b.dataset.metric === state.heatmapMetric)); });
    const curCode = state.currency || state.snapshot?.config?.currency || 'USD';
    $('#currency-btn').textContent = curCode === 'CNY' ? '人民币 (¥)' : '美元 ($)';
    $('#poll-btn').textContent = state.polling ? '暂停轮询' : '恢复轮询';
    $('#live-dot').classList.toggle('active', state.polling);
    $('#live-label').textContent = state.polling ? '2s' : '暂停';
    $('.tm-live').title = state.polling ? '每 2 秒自动刷新' : '自动刷新已暂停';
  }

  async function fetchTelemetry(force = false) {
    const qs = new URLSearchParams({
      scope: state.scope,
      range: state.range,
    });
    if (state.conversationId) qs.set('conversationId', state.conversationId);
    if (!force && state.etag) qs.set('etag', state.etag);

    try {
      const init = force ? { method: 'GET' } : { method: 'GET', headers: { 'X-Sidecar-Background-Poll': '1' } };
      const resp = await sidecarFetch(`/api/telemetry?${qs.toString()}`, init);
      if (!resp.ok) {
        $('#meta-summary').textContent = `接口响应异常 (${resp.status})`;
        return;
      }
      const data = await resp.json();
      if (data.etag) state.etag = data.etag;
      if (data.unchanged) {
        $('#meta-summary').textContent = `会话 ${state.snapshot?.meta?.conversationCount || 0} · ${fmtTime(data.generatedAt)}`;
        return;
      }
      if (data && data.kpis && data.config) {
        renderSnapshot(data);
      } else {
        $('#meta-summary').textContent = '返回数据结构异常';
      }
    } catch (err) {
      $('#meta-summary').textContent = `连接监测服务失败: ${err?.message || '未知错误'}`;
    }
  }

  async function fetchProxyStatus(forceForm = false, refresh = false) {
    try {
      const url = refresh ? '/api/proxy/status?refresh=1' : '/api/proxy/status';
      const resp = await sidecarFetch(url);
      if (!resp.ok) return;
      const data = await resp.json();
      state.proxyStatus = data;
      renderProxyTab(data, forceForm);
    } catch {
      // Keep existing proxy panel state
    }
  }

  function renderProxyScriptPreview() {
    const scripts = state.proxyStatus?.scripts || [];
    const chosen = scripts.find((s) => s.name === state.selectedScript) || scripts[0];
    if (!chosen) return;
    state.selectedScript = chosen.name;
    $('#proxy-script-desc').textContent = chosen.description || '';
    $('#proxy-script-preview').textContent = chosen.content || '';
  }

  function syncProxyPill(data) {
    const pill = $('#topbar-proxy-pill');
    const navDot = $('#nav-badge-proxy');
    const isOn = Boolean(data?.enabled || data?.overallStatus === 'ready');
    if (navDot) navDot.classList.toggle('on', isOn);
    if (!pill || !data) return;
    pill.classList.toggle('on', isOn);
    if (data.overallStatus === 'ready') {
      pill.textContent = `免 TUN: 已生效 (${data.config?.port || 7890})`;
    } else if (data.restartRequired) {
      pill.textContent = '免 TUN: 待完全重启 AGY';
    } else if (data.enabled) {
      pill.textContent = `免 TUN: 已开启 (${data.config?.port || 7890})`;
    } else {
      pill.textContent = '免 TUN: 未开启';
    }
  }

  function renderProxyTab(data, forceForm = false) {
    if (!data) return;
    window.dispatchEvent(new CustomEvent('agy:proxy',{detail:data}));
    syncProxyPill(data);
    const toggleEl = $('#proxy-master-toggle');
    if (toggleEl) {
      toggleEl.checked = Boolean(data.enabled);
    }
    $('#proxy-address').textContent = data.proxyUrl || '未配置代理地址';
    const switchDesc = $('#proxy-switch-desc');
    if (data.enabled && data.checks?.userEnvPersisted && !data.checks.userEnvPersisted.ok) {
      switchDesc.textContent = `变量写入不完整：${data.checks.userEnvPersisted.detail}`;
    } else if (data.restartRequired) {
      switchDesc.textContent = '已开启 · 完全退出 AGY 后重新打开生效';
    } else {
      switchDesc.textContent = data.enabled ? '已开启 · 环境就绪' : '未开启 · 开关将更新用户级代理环境变量';
    }

    const banner = $('#proxy-restart-banner');
    if (banner) {
      if (data.lastError) {
        banner.hidden = false;
        banner.classList.add('error');
        banner.innerHTML = `<strong>免 TUN 操作失败：</strong>${esc(data.lastError)}`;
      } else if (data.restartRequired) {
        banner.hidden = false;
        banner.classList.remove('error');
        banner.innerHTML = '<strong>需要完全退出 AGY 后重新打开</strong><br>包括托盘与后台进程，新进程才能继承代理变量。';
      } else if (data.enabled && data.checks?.userEnvPersisted && !data.checks.userEnvPersisted.ok) {
        banner.hidden = false;
        banner.classList.remove('error');
        banner.innerHTML = `<strong>用户级环境变量写入不完整：</strong>${esc(data.checks.userEnvPersisted.detail)}。请点击上方「重新写入环境变量」完成落盘。`;
      } else {
        banner.classList.remove('error');
        banner.hidden = true;
        banner.textContent = '';
      }
    }

    const badgeMap = {
      ready: '已就绪',
      partial: '部分就绪',
      idle: '未启用',
    };
    $('#proxy-overall-badge').textContent = badgeMap[data.overallStatus] || data.overallStatus;

    const checks = Object.values(data.checks || {});
    $('#proxy-checks-grid').innerHTML = checks.map((check) => `
      <div class="check-item ${check.ok ? 'ok' : 'warn'}">
        <svg class="check-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" aria-label="${check.ok ? '通过' : '需检查'}">${check.ok ? '<path d="m3 8 3 3 7-7"/>' : '<path d="M8 2 15 14H1Z"/><path d="M8 6v4m0 1.5v1"/>'}</svg>
        <div class="check-copy"><strong>${esc(check.label)}</strong><span class="hint"> · ${esc(check.detail)}</span></div>
      </div>`).join('');

    const ports = data.detectedPorts || [];
    $('#proxy-detected-ports').innerHTML = ports.length
      ? ports.map((p) => `
          <button type="button" class="btn-chip proxy-port-pill" data-scheme="${esc(p.scheme)}" data-port="${p.port}">
            127.0.0.1:${p.port} · ${p.latencyMs}ms
          </button>
        `).join('')
      : '<span class="hint">未发现常用端口，可在下方手动填写。</span>';

    $$('.proxy-port-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        const form = $('#proxy-form');
        form.scheme.value = btn.dataset.scheme || 'http';
        form.host.value = '127.0.0.1';
        form.port.value = btn.dataset.port || '7890';
        $('#proxy-action-status').textContent = `已填入 127.0.0.1:${form.port.value}，可点击“测试代理与 Google API 隧道”或“保存并生成启动器”`;
      });
    });

    const form = $('#proxy-form');
    if (forceForm || !form.contains(document.activeElement)) {
      const cfg = data.config || {};
      form.scheme.value = cfg.scheme || 'http';
      form.host.value = cfg.host || '127.0.0.1';
      form.port.value = cfg.port || 7890;
      form.bypassList.value = cfg.bypassList || 'localhost,127.0.0.1,::1';
      form.agyExecutablePath.value = cfg.agyExecutablePath || '';
    }

    const sel = $('#proxy-script-select');
    const scripts = data.scripts || [];
    sel.innerHTML = scripts.map((s) => `<option value="${esc(s.name)}">${esc(s.label)}</option>`).join('');
    if (scripts.some((s) => s.name === state.selectedScript)) {
      sel.value = state.selectedScript;
    }
    renderProxyScriptPreview();

    $('#proxy-launchers-dir').textContent = data.launchersDir
      ? `脚本目录: ${data.launchersDir}`
      : '';
  }

  function bindEvents() {
    const menu = $('#more-menu');
    const more = $('#more-btn');
    if (typeof menu.showPopover === 'function') {
      menu.addEventListener('toggle', (event) => more.setAttribute('aria-expanded', String(event.newState === 'open')));
    } else {
      menu.hidden = true;
      more.removeAttribute('popovertarget');
      more.addEventListener('click', () => { menu.hidden = !menu.hidden; more.setAttribute('aria-expanded', String(!menu.hidden)); });
      document.addEventListener('pointerdown', (event) => { if (!menu.contains(event.target) && !more.contains(event.target)) { menu.hidden = true; more.setAttribute('aria-expanded', 'false'); } });
      document.addEventListener('keydown', (event) => { if (event.key === 'Escape') { menu.hidden = true; more.setAttribute('aria-expanded', 'false'); more.focus(); } });
    }
    on('#tab-nav', 'keydown', (event) => {
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
      const buttons = $$('#tab-nav button');
      const current = buttons.indexOf(document.activeElement);
      if (current < 0) return;
      event.preventDefault();
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1 : (current + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length;
      buttons[next].focus();
      switchTab(buttons[next].dataset.tab, false);
    });

    $$('#tab-nav button').forEach((btn) => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab, true));
    });

    on('#topbar-proxy-pill', 'click', () => switchTab('proxy', true));
    on('#kpi-monitor-card', 'click', () => switchTab('monitor', true));
    on('#kpi-monitor-card', 'keydown', (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        switchTab('monitor', true);
      }
    });

    on('#conv-select', 'change', (ev) => {
      state.conversationId = ev.target.value;
      state.etag = '';
      fetchTelemetry(true);
    });

    $$('#scope-group button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.scope = btn.dataset.scope;
        state.etag = '';
        syncControls();
        fetchTelemetry(true);
      });
    });

    $$('#range-group button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.range = btn.dataset.range;
        state.etag = '';
        syncControls();
        fetchTelemetry(true);
      });
    });

    $$('#heatmap-metric-group button').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.heatmapMetric = btn.dataset.metric;
        syncControls();
        if (state.snapshot) renderHeatmaps(state.snapshot);
      });
    });

    on('#call-search', 'input', (ev) => {
      state.callSearch = ev.target.value;
      if (state.snapshot) renderMonitorTab(state.snapshot);
    });

    on('#call-model-filter', 'change', (ev) => {
      state.callModel = ev.target.value;
      if (state.snapshot) renderMonitorTab(state.snapshot);
    });

    on('#currency-btn', 'click', async () => {
      const cur = state.currency || state.snapshot?.config?.currency || 'USD';
      const nextCurrency = cur === 'USD' ? 'CNY' : 'USD';
      state.currency = nextCurrency;
      syncControls();
      if (state.snapshot) renderSnapshot(state.snapshot);
      try {
        await sidecarFetch('/api/config', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ currency: nextCurrency }),
        });
      } catch {
        // Keep UI state even if background persistence fails
      }
    });

    on('#poll-btn', 'click', () => {
      state.polling = !state.polling;
      syncControls();
    });

    on('#refresh-btn', 'click', () => fetchTelemetry(true));

    on('#export-btn', 'click', async () => {
      const qs = new URLSearchParams({
        format: 'csv',
        scope: state.scope,
        range: state.range,
      });
      if (state.conversationId) qs.set('conversationId', state.conversationId);
      const resp = await sidecarFetch(`/api/export?${qs.toString()}`);
      if (!resp.ok) return;
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `agy-telemetry-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });

    async function applyProxyToggle(desired) {
      const toggle = $('#proxy-master-toggle');
      const reapplyBtn = $('#proxy-reapply-btn');
      const form = $('#proxy-form');
      if (toggle) toggle.disabled = true;
      if (reapplyBtn) reapplyBtn.disabled = true;

      let scheme = form?.scheme?.value || 'http';
      let host = form?.host?.value || '127.0.0.1';
      let port = Number(form?.port?.value || 7890);

      const detected = state.proxyStatus?.detectedPorts || [];
      const currentReachable = state.proxyStatus?.reachability?.ok;
      if (desired && !currentReachable && detected.length > 0 && Number(port) === 7890 && !detected.some((p) => p.port === 7890)) {
        scheme = detected[0].scheme;
        host = detected[0].host;
        port = detected[0].port;
        if (form) {
          form.scheme.value = scheme;
          form.host.value = host;
          form.port.value = port;
        }
      }

      $('#proxy-switch-desc').textContent = desired ? '正在写入并校验免 TUN 代理环境变量...' : '正在关闭免 TUN 代理并清理环境变量...';

      try {
        const resp = await sidecarFetch('/api/proxy/toggle', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            enabled: desired,
            scheme,
            host,
            port,
            bypassList: form?.bypassList?.value,
            agyExecutablePath: form?.agyExecutablePath?.value,
          }),
        });
        if (!resp.ok) {
          if (toggle) toggle.checked = !desired;
          $('#proxy-switch-desc').textContent = `切换失败 (${resp.status})`;
          return;
        }
        let res = await resp.json();
        let tries = 0;
        while (res.pending && res.jobId && tries < 60) {
          tries += 1;
          await new Promise((r) => setTimeout(r, 150));
          const pollResp = await sidecarFetch(`/api/proxy/toggle?jobId=${encodeURIComponent(res.jobId)}`);
          if (!pollResp.ok) break;
          res = await pollResp.json();
        }
        $('#proxy-switch-desc').textContent = res.message || (desired ? '免 TUN 代理已开启' : '免 TUN 代理已关闭');
        $('#proxy-action-status').textContent = res.message || '';
        if (!res.ok) {
          if (toggle) toggle.checked = Boolean(res.enabled);
          const banner = $('#proxy-restart-banner');
          if (banner) {
            banner.hidden = false;
            banner.classList.add('error');
            banner.innerHTML = `<strong>免 TUN 操作失败：</strong>${esc(res.message || '环境变量写入失败')}`;
          }
        }
        await fetchProxyStatus(true, true);
        setTimeout(() => fetchProxyStatus(false, false), 600);
      } catch {
        if (toggle) toggle.checked = !desired;
        $('#proxy-switch-desc').textContent = '切换失败，请重试';
      } finally {
        if (toggle) toggle.disabled = false;
        if (reapplyBtn) reapplyBtn.disabled = false;
      }
    }

    on('#proxy-master-toggle', 'change', (ev) => {
      void applyProxyToggle(Boolean(ev.target.checked));
    });

    on('#proxy-reapply-btn', 'click', () => {
      const toggle = $('#proxy-master-toggle');
      if (toggle) toggle.checked = true;
      void applyProxyToggle(true);
    });

    on('#proxy-launch-btn', 'click', async () => {
      const form = $('#proxy-form');
      $('#proxy-action-status').textContent = '正在通过外部合规启动器拉起 Antigravity...';
      const resp = await sidecarFetch('/api/proxy/launch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scheme: form?.scheme?.value || 'http',
          host: form?.host?.value || '127.0.0.1',
          port: Number(form?.port?.value || 7890),
          bypassList: form?.bypassList?.value,
          agyExecutablePath: form?.agyExecutablePath?.value,
        }),
      });
      if (resp.ok) {
        const res = await resp.json();
        $('#proxy-action-status').textContent = res.message || '已拉起代理会话';
      }
    });

    on('#proxy-rescan-btn', 'click', () => {
      fetchProxyStatus(false, true);
      setTimeout(() => fetchProxyStatus(false, false), 650);
    });

    on('#proxy-script-select', 'change', (ev) => {
      state.selectedScript = ev.target.value;
      renderProxyScriptPreview();
    });

    on('#proxy-test-btn', 'click', async () => {
      const form = $('#proxy-form');
      $('#proxy-test-result').textContent = '正在测试代理端口与 Google API CONNECT 隧道...';
      const resp = await sidecarFetch('/api/proxy/test', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scheme: form.scheme.value,
          host: form.host.value,
          port: Number(form.port.value),
          verifyTunnel: true,
        }),
      });
      if (!resp.ok) {
        $('#proxy-test-result').textContent = `测试请求失败 (${resp.status})`;
        return;
      }
      let res = await resp.json();
      let tries = 0;
      while (res.pending && res.testId && tries < 35) {
        tries += 1;
        await new Promise((r) => setTimeout(r, 150));
        const pollResp = await sidecarFetch(`/api/proxy/test?testId=${encodeURIComponent(res.testId)}`);
        if (!pollResp.ok) break;
        res = await pollResp.json();
      }
      if (res.ok && res.tunnelOk === true) {
        $('#proxy-test-result').textContent = `TCP ${res.latencyMs}ms · Google API CONNECT 隧道 200 OK (${res.target})`;
      } else if (res.ok) {
        $('#proxy-test-result').textContent = `${res.tunnelStatus || `${res.proxyUrl} 可达`} (${res.latencyMs}ms)`;
      } else {
        $('#proxy-test-result').textContent = `连接失败：${res.proxyUrl} (${res.error || '不可达'})`;
      }
    });

    on('#proxy-form', 'submit', async (ev) => {
      ev.preventDefault();
      const form = ev.target;
      const payload = {
        scheme: form.scheme.value,
        host: form.host.value,
        port: Number(form.port.value),
        bypassList: form.bypassList.value,
        agyExecutablePath: form.agyExecutablePath.value,
      };
      const resp = await sidecarFetch('/api/proxy/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (resp.ok) {
        const data = await resp.json();
        $('#proxy-action-status').textContent = `已保存配置并在 ${data.dir} 生成 ${data.files.length} 个启动器脚本`;
        await fetchProxyStatus(true, true);
        setTimeout(() => fetchProxyStatus(false, false), 500);
      }
    });

    on('#proxy-copy-btn', 'click', async () => {
      const text = $('#proxy-script-preview').textContent || '';
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        $('#proxy-action-status').textContent = `已复制 ${state.selectedScript} 到剪贴板`;
      } catch {
        $('#proxy-action-status').textContent = '当前环境不支持剪贴板写入，请使用“下载脚本”或手动框选复制';
      }
    });

    on('#proxy-download-btn', 'click', async () => {
      const file = state.selectedScript || 'launch-agy-proxy.bat';
      const resp = await sidecarFetch(`/api/proxy/download?file=${encodeURIComponent(file)}`);
      if (!resp.ok) return;
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = file;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
  }

  let previousWidth = 0;
  let resizeFrame=0,resizeTimer=0;
  new ResizeObserver(([entry]) => {
    if (Math.abs(entry.contentRect.width - previousWidth) < 1) return;
    previousWidth = entry.contentRect.width;
    hideTooltip();
    clearTimeout(resizeTimer);
    cancelAnimationFrame(resizeFrame);
    // Existing SVG viewBoxes stretch while the pane changes; rebuild only once.
    resizeTimer = setTimeout(() => {resizeFrame = requestAnimationFrame(() => {
      if (!state.snapshot) return;
      if (state.activeTab === 'overview') renderDailyTrendChart($('#overview-trend-chart'), state.snapshot.dailyTrend, state.snapshot);
      if (state.activeTab === 'cost') renderDailyCostChart($('#cost-daily-chart'), state.snapshot.dailyTrend, state.snapshot);
      revealRecentHeatmap();
    });},120);
  }).observe($('.tm-viewport'));
  window.addEventListener('scroll', hideTooltip, { passive: true });
  bindEvents();
  fetchTelemetry(true);
  fetchProxyStatus(true, false);
  setInterval(() => {
    if (state.polling) fetchTelemetry(false);
  }, 2000);
})();

(() => {
  'use strict';
  const root=document.getElementById('agy-character-atlas');
  if(!root)return;
  for(const [sceneIndex,assetId] of [[0,'ca-tea-video-data'],[1,'ca-nocturne-video-data'],[2,'ca-tidal-video-data'],[3,'ca-moon-video-data'],[4,'ca-silver-video-data']]){
  const packed=document.getElementById(assetId);
  if(!packed)continue;
  const product=root.querySelector('.ca-product');
  const scene=root.querySelectorAll('.ca-scene')[sceneIndex];
  const wide=matchMedia('(min-width:1020px)');
  const video=document.createElement('video');
  video.className='ca-scene-video';
  video.setAttribute('aria-hidden','true');
  video.setAttribute('playsinline','');
  video.muted=true;video.defaultMuted=true;video.loop=true;video.preload='none';
  scene.querySelector('.ca-parallax-layer').append(video);
  const status=document.createElement('button');
  status.type='button';status.className='ca-action ca-video-status';
  status.setAttribute('aria-live','polite');
  root.querySelector('.ca-top-note').append(status);
  let failed=false,source='',blocked=false,widenTimer=0,widenPending=false;
  function deferWide(){
    clearTimeout(widenTimer);widenPending=true;
    widenTimer=setTimeout(()=>{
      widenTimer=0;
      if(wide.matches&&root.dataset.resizing==='true'){deferWide();return;}
      widenPending=false;sync();
    },180);
  }
  function show(message,state='playing'){status.textContent=message;status.dataset.state=state;if(product.dataset.scene===String(sceneIndex))root.dataset.backgroundVideo=message;}
  function eligible(){
    return !failed&&wide.matches&&!document.hidden&&
      product.dataset.scene===String(sceneIndex)&&!product.classList.contains('ca-reduced');
  }
  function stop(){video.pause();scene.classList.remove('ca-video-playing');}
  function sync(){
    status.hidden=!(wide.matches&&product.dataset.scene===String(sceneIndex));
    if(!eligible()){
      stop();
      if(failed)show('视频加载失败 · 重试','failed');
      else if(product.classList.contains('ca-reduced'))show('背景视频已暂停','paused');
      return;
    }
    // Class mutations and clicks must not bypass the delayed breakpoint handler.
    if(widenPending||root.dataset.resizing==='true'){
      show('背景视频加载中','loading');
      if(!widenTimer)deferWide();
      return;
    }
    if(!source){
      try{
        // Slice the packed asset instead of parsing it: the payload is one long base64 run.
        const raw=packed.textContent;
        const typeStart=raw.indexOf('"type":"')+8;
        const typeEnd=raw.indexOf('"',typeStart);
        const dataStart=raw.indexOf('"data":"')+8;
        const dataEnd=raw.lastIndexOf('"');
        if(typeStart<8||typeEnd<typeStart||dataStart<8||dataEnd<dataStart)throw new Error('unexpected asset shape');
        source='data:'+raw.slice(typeStart,typeEnd)+';base64,'+raw.slice(dataStart,dataEnd);
        video.src=source;video.preload='auto';
        packed.textContent='';
      }catch(error){failed=true;show('视频加载失败 · 重试','failed');stop();return;}
    }
    if(blocked){show('点击播放背景','blocked');return;}
    if(video.paused){
      show('背景视频加载中','loading');
      video.play().catch(error=>{
        scene.classList.remove('ca-video-playing');
        if(error.name==='AbortError')return;
        blocked=true;show('点击播放背景','blocked');
      });
    }
  }
  video.addEventListener('playing',()=>{
    if(eligible()){scene.classList.add('ca-video-playing');show('背景视频播放中');}else stop();
  });
  video.addEventListener('error',()=>{failed=true;stop();show('视频加载失败 · 重试','failed');});
  status.addEventListener('click',()=>{
    if(product.classList.contains('ca-reduced')){
      root.querySelector('.ca-ambient-toggle').click();return;
    }
    blocked=false;
    if(failed){failed=false;if(source)video.load();}
    sync();
  });
  new MutationObserver(sync).observe(product,{attributes:true,attributeFilter:['data-scene','class']});
  wide.addEventListener('change',()=>{
    status.hidden=!(wide.matches&&product.dataset.scene===String(sceneIndex));
    clearTimeout(widenTimer);widenTimer=0;
    if(!wide.matches){widenPending=false;sync();return;}
    deferWide();
  });
  document.addEventListener('visibilitychange',sync);
  // Retry a browser-blocked play only after an explicit interaction.
  root.addEventListener('click',()=>{blocked=false;sync();});
  window.addEventListener('pagehide',stop);
  window.addEventListener('pageshow',sync);
  sync();
  }
})();

(() => {
  'use strict';
  const root=document.getElementById('agy-character-atlas');
  if(!root)return;
  const system=matchMedia('(prefers-reduced-motion:reduce)');
  const reduced=()=>system.matches||root.dataset.reducedMotion==='true';
  const finishers=new Set();
  for(const details of document.querySelectorAll('#agy-details,details.tm-disclosure')){
    const summary=details.querySelector(':scope > summary');
    const content=[...details.children].filter(child=>child!==summary);
    if(!summary||!content.length)continue;
    let desired=details.open,jobs=[],generation=0;
    const cancel=()=>{generation++;for(const job of jobs)job.cancel();jobs=[];};
    const finish=()=>{
      cancel();details.open=desired;
      content.forEach(el=>{el.inert=false;});
      summary.setAttribute('aria-expanded',String(desired));
    };
    finishers.add(finish);
    summary.setAttribute('aria-expanded',String(desired));
    summary.addEventListener('click',event=>{
      if(event.defaultPrevented)return;
      event.preventDefault();
      const from=content.map(el=>({opacity:getComputedStyle(el).opacity,transform:getComputedStyle(el).transform}));
      const wasOpen=details.open;
      desired=jobs.length?!desired:!wasOpen;
      cancel();
      summary.setAttribute('aria-expanded',String(desired));
      if(reduced()){finish();return;}
      details.open=true;
      content.forEach(el=>{el.inert=!desired;});
      const token=generation;
      jobs=content.map((el,i)=>el.animate([
        wasOpen?from[i]:{opacity:0,transform:'translateY(-4px) scale(.985)'},
        desired?{opacity:1,transform:'translateY(0) scale(1)'}:{opacity:0,transform:'translateY(-4px) scale(.985)'}
      ],{duration:300,easing:'cubic-bezier(.22,1,.36,1)',fill:'both'}));
      Promise.all(jobs.map(job=>job.finished)).then(()=>{if(token===generation)finish();}).catch(()=>{});
    });
    details.addEventListener('toggle',()=>{
      if(!jobs.length){desired=details.open;summary.setAttribute('aria-expanded',String(desired));}
    });
  }
  const settle=()=>{if(reduced())for(const finish of finishers)finish();};
  system.addEventListener('change',settle);
  new MutationObserver(settle).observe(root,{attributes:true,attributeFilter:['data-reduced-motion']});
})();

// Pane resize motion is confined to plugin UI; host geometry and video are untouched.
(() => {
  'use strict';
  const root=document.getElementById('agy-character-atlas');
  if(!root)return;
  const product=root.querySelector('.ca-product');
  // Follow the panel's own motion gate, so a system-wide animation switch cannot mute this fade alone.
  const reduced=()=>root.dataset.reducedMotion==='true';
  const measure=()=>({width:root.clientWidth,height:innerHeight,viewportWidth:innerWidth});
  let previous=measure(),latest=previous,timer=0,frame=0,generation=0,jobs=[];
  function stop(){
    ++generation;
    for(const job of jobs)job.cancel();
    jobs=[];
    delete root.dataset.paneTransition;
  }
  function cancelPending(){
    clearTimeout(timer);cancelAnimationFrame(frame);frame=0;stop();
    delete root.dataset.resizing;
    previous=latest=measure();
  }
  function fade(kind){
    const targets=[
      [product,.7,240],
      [document.querySelector('#agy-details[open]>.tm-viewport'),.85,240]
    ];
    // Read first, then cancel/write; skip any element running an animation this block does not own.
    const owned=new Set(jobs);
    const frames=targets.flatMap(([element,opacity,duration])=>{
      if(!element||!element.getClientRects().length)return [];
      const running=element.getAnimations().filter(job=>job.playState==='running');
      if(running.some(job=>!owned.has(job)))return [];
      return [{element,duration,opacity}];
    });
    stop();
    const token=generation;
    for(const {element,duration,opacity} of frames){
      jobs.push(element.animate([{opacity},{opacity:1}],{duration,easing:'cubic-bezier(.22,1,.36,1)',fill:'both'}));
    }
    if(!jobs.length)return;
    root.dataset.paneTransition=kind;
    Promise.all(jobs.map(job=>job.finished)).then(()=>{if(token===generation)stop();}).catch(()=>{});
  }
  function settle(){
    clearTimeout(timer);timer=0;
    delete root.dataset.resizing;
    const before=previous,next=latest;
    previous=next;
    if(jobs.length)return;
    const delta=next.width-before.width;
    const substantial=Math.abs(delta)>=140||Math.abs(next.height-before.height)>=160;
    if(!substantial||reduced()||document.hidden)return;
    fade(delta!==0?(delta>0?'expand':'restore'):(next.height>before.height?'expand':'restore'));
  }
  function queue(){
    if(frame)return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      const next=measure();
      // Ignore observer callbacks caused by data updates or disclosure height changes.
      if(next.width===latest.width&&next.height===latest.height&&next.viewportWidth===latest.viewportWidth)return;
      const crossed=(latest.viewportWidth<1020)!==(next.viewportWidth<1020);
      const expanding=next.viewportWidth>latest.viewportWidth;
      latest=next;clearTimeout(timer);
      if(reduced()||document.hidden){stop();previous=latest;delete root.dataset.resizing;return;}
      root.dataset.resizing='true';
      // The layout flips inside this frame, so the fade starts with it instead of trailing it.
      if(crossed){previous=next;fade(expanding?'expand':'restore');}
      // One trailing pass for the rest of the burst; it also clears the resizing flag.
      timer=setTimeout(settle,80);
    });
  }
  window.addEventListener('resize',queue,{passive:true});
  const observer=new ResizeObserver(queue);observer.observe(root);
  root.addEventListener('click',cancelPending,true);
  document.querySelector('#agy-details')?.addEventListener('click',cancelPending,true);
  new MutationObserver(()=>{if(reduced())cancelPending();}).observe(root,{attributes:true,attributeFilter:['data-reduced-motion']});
  document.addEventListener('visibilitychange',()=>{if(document.hidden)cancelPending();});
  window.addEventListener('pagehide',cancelPending);
})();
