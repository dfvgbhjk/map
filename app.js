/* TRACE PWA — first prototype. Map tiles are online; route and place data are stored locally. */
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const DB_NAME = 'trace-local-db';
const DB_VERSION = 1;
const TILE_URL = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const COLORS = ['#9c84e8','#5f9fe6','#58b99b','#d19a58','#d66e85','#8c9aaa','#c3b66b'];
const EMOJIS = ['📍','⭐','🏚️','🌳','🪦','🏛️','🌉','🚪','🧭','📷','❗','❤️'];

let db;
let routes = [];
let pins = [];
let currentMode = 'move';
let center = { lat: 0, lng: 0 };
let zoom = 3;
let currentPosition = null;
let watchId = null;
let activeRouteId = null;
let draftRoute = [];
let editRouteId = null;
let movePinId = null;
let dragState = null;
let vertexDrag = null;
let toastTimer;
let lastSavedAt = 0;
let wakeLock = null;

const mapEl = $('#map');
const tileLayer = $('#tileLayer');
const overlay = $('#overlay');
const markerLayer = $('#markerLayer');
const panel = $('#panel');
const panelContent = $('#panelContent');
const modal = $('#modal');

function openDB(){
  return new Promise((resolve,reject)=>{
    const request = indexedDB.open(DB_NAME,DB_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if(!database.objectStoreNames.contains('routes')) database.createObjectStore('routes',{keyPath:'id'});
      if(!database.objectStoreNames.contains('pins')) database.createObjectStore('pins',{keyPath:'id'});
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}
function dbPut(store,item){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(item);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});}
function dbDelete(store,id){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).delete(id);tx.oncomplete=()=>resolve();tx.onerror=()=>reject(tx.error);});}
function dbAll(store){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readonly');const req=tx.objectStore(store).getAll();req.onsuccess=()=>resolve(req.result||[]);req.onerror=()=>reject(req.error);});}
function id(){return crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;}
function fmtDate(value){return new Date(value).toLocaleString('ru-RU',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});}
function fmtDistance(meters){return meters<1000?`${Math.round(meters)} м`:`${(meters/1000).toFixed(2).replace('.',',')} км`;}
function distance(a,b){const r=6371000,rad=v=>v*Math.PI/180;const dLat=rad(b.lat-a.lat),dLng=rad(b.lng-a.lng);const q=Math.sin(dLat/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dLng/2)**2;return 2*r*Math.asin(Math.sqrt(q));}
function routeDistance(route){let sum=0;for(let i=1;i<(route.points||[]).length;i++)sum+=distance(route.points[i-1],route.points[i]);return sum;}
function toast(message){const el=$('#toast');el.textContent=message;el.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('show'),2800);}
function setStatus(text,live=false){$('#statusText').textContent=text.toUpperCase();$('#statusDot').classList.toggle('live',live);}
async function requestScreenWakeLock(){try{if('wakeLock' in navigator){wakeLock=await navigator.wakeLock.request('screen');wakeLock.addEventListener('release',()=>{wakeLock=null;});}}catch(error){console.warn('Wake lock unavailable:',error);}}
async function releaseScreenWakeLock(){if(wakeLock){try{await wakeLock.release();}catch{}wakeLock=null;}}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&watchId!==null&&!wakeLock)requestScreenWakeLock();});
function setHint(html){$('#mapHint').innerHTML=html;$('#mapHint').classList.remove('hidden');}
function hideHint(){ $('#mapHint').classList.add('hidden'); }
function setMode(mode){
  if(mode!=='move')movePinId=null;
  currentMode=mode;
  $$('[data-mode]').forEach(button=>button.classList.toggle('active',button.dataset.mode===mode));
  if(mode==='draw'){
    draftRoute=[];$('#drawFooter').classList.remove('hidden');$('#drawCount').textContent='Точек линии: 0';
    setHint('<b>Рисование маршрута</b><br>Касайся карты, чтобы добавлять вершины линии. Затем нажми «Сохранить линию».');
  }else if(mode==='pin'){
    $('#drawFooter').classList.add('hidden');setHint('<b>Новая точка</b><br>Коснись нужного места на карте — откроется редактор точки.');
  }else{
    $('#drawFooter').classList.add('hidden');hideHint();
  }
  renderMap();
}

// Web Mercator projection in world pixels.
function project(latlng,z=zoom){
  const size=256*Math.pow(2,z);const lat=Math.max(-85.05112878,Math.min(85.05112878,latlng.lat));
  const x=(latlng.lng+180)/360*size;
  const sin=Math.sin(lat*Math.PI/180);
  const y=(0.5-Math.log((1+sin)/(1-sin))/(4*Math.PI))*size;
  return {x,y};
}
function unproject(point,z=zoom){
  const size=256*Math.pow(2,z);const lng=point.x/size*360-180;
  const n=Math.PI-2*Math.PI*point.y/size;const lat=180/Math.PI*Math.atan(Math.sinh(n));
  return {lat,lng};
}
function worldOrigin(){const c=project(center);const rect=mapEl.getBoundingClientRect();return {x:rect.width/2-c.x,y:rect.height/2-c.y};}
function toScreen(latlng){const world=project(latlng);const origin=worldOrigin();return {x:world.x+origin.x,y:world.y+origin.y};}
function fromScreen(x,y){const origin=worldOrigin();return unproject({x:x-origin.x,y:y-origin.y});}
function updateTiles(){
  const rect=mapEl.getBoundingClientRect();if(!rect.width||!rect.height)return;
  const origin=worldOrigin();const minX=Math.floor((-origin.x)/256)-1;const maxX=Math.floor((rect.width-origin.x)/256)+1;
  const minY=Math.floor((-origin.y)/256)-1;const maxY=Math.floor((rect.height-origin.y)/256)+1;
  const maxTile=Math.pow(2,zoom);const fragment=document.createDocumentFragment();
  for(let ty=minY;ty<=maxY;ty++){
    if(ty<0||ty>=maxTile)continue;
    for(let tx=minX;tx<=maxX;tx++){
      const wrapped=((tx%maxTile)+maxTile)%maxTile;
      const image=document.createElement('img');image.alt='';image.draggable=false;
      image.src=TILE_URL.replace('{z}',zoom).replace('{x}',wrapped).replace('{y}',ty);
      image.style.left=`${tx*256+origin.x}px`;image.style.top=`${ty*256+origin.y}px`;
      image.onerror=()=>image.classList.add('tile-error');fragment.appendChild(image);
    }
  }
  tileLayer.replaceChildren(fragment);
}
function renderOverlay(){
  const rect=mapEl.getBoundingClientRect();overlay.setAttribute('viewBox',`0 0 ${rect.width} ${rect.height}`);overlay.setAttribute('width',rect.width);overlay.setAttribute('height',rect.height);
  const lines=[];
  const all=[...routes];
  if(activeRouteId){const active=routes.find(r=>r.id===activeRouteId);if(active&&!all.some(r=>r.id===active.id))all.push(active);}
  for(const route of all){if(!route.points||route.points.length<2)continue;const coords=route.points.map(p=>{const s=toScreen(p);return `${s.x},${s.y}`;}).join(' ');const color=route.color||'#9c84e8';
    lines.push(`<polyline points="${coords}" fill="none" stroke="#10131b" stroke-width="8" stroke-linecap="round" stroke-linejoin="round" opacity=".55"/>`);
    lines.push(`<polyline points="${coords}" fill="none" stroke="${color}" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>`);
  }
  if(draftRoute.length>0){const coords=draftRoute.map(p=>{const s=toScreen(p);return `${s.x},${s.y}`;}).join(' ');if(draftRoute.length>1)lines.push(`<polyline points="${coords}" fill="none" stroke="#1c2432" stroke-width="8" stroke-linecap="round"/>`,`<polyline points="${coords}" fill="none" stroke="#c2afff" stroke-width="4" stroke-linecap="round" stroke-dasharray="7 5"/>`);}
  overlay.innerHTML=lines.join('');
  const marker=currentPosition?toScreen(currentPosition):null;const current=$('#currentMarker');if(marker){current.classList.remove('hidden');current.style.left=`${marker.x}px`;current.style.top=`${marker.y}px`;}else current.classList.add('hidden');
}
function renderMarkers(){
  const fragment=document.createDocumentFragment();
  pins.forEach(pin=>{const p=toScreen(pin);const button=document.createElement('button');button.className='map-marker';button.style.left=`${p.x}px`;button.style.top=`${p.y}px`;button.style.setProperty('--pin-color',pin.color||COLORS[0]);button.textContent=pin.emoji||'📍';button.title=pin.name||'Место';button.setAttribute('aria-label',pin.name||'Место');button.addEventListener('pointerdown',e=>e.stopPropagation());button.addEventListener('click',e=>{e.stopPropagation();openPinDetail(pin.id);});fragment.appendChild(button);});
  if(editRouteId){const route=routes.find(r=>r.id===editRouteId);if(route){const stride=Math.max(1,Math.ceil(route.points.length/60));route.points.forEach((point,index)=>{if(index%stride!==0&&index!==route.points.length-1)return;const p=toScreen(point);const handle=document.createElement('div');handle.className='vertex';handle.style.left=`${p.x}px`;handle.style.top=`${p.y}px`;handle.dataset.route=route.id;handle.dataset.index=String(index);handle.title=`Вершина ${index+1}`;fragment.appendChild(handle);});}}
  markerLayer.replaceChildren(fragment);
}
function renderMap(){updateTiles();renderOverlay();renderMarkers();updateCoordinateChip();}
function updateCoordinateChip(){const el=$('#coordinateChip');if(currentPosition){el.textContent=`${currentPosition.lat.toFixed(5)}, ${currentPosition.lng.toFixed(5)} · ±${Math.round(currentPosition.accuracy||0)} М`; }else el.textContent='GPS НЕ ЗАПУЩЕН';}
function setCenter(latlng,keepZoom=true){center={lat:Math.max(-85,Math.min(85,latlng.lat)),lng:latlng.lng};renderMap();}
// Zoom around the map centre; keeping the geographic centre is enough for the first version.
function changeZoom(delta){zoom=Math.max(2,Math.min(19,zoom+delta));renderMap();}

function onMapPointerDown(e){
  if(e.button!==undefined&&e.button!==0)return;
  const vertex=e.target.closest('.vertex');
  if(vertex){const routeId=vertex.dataset.route;const index=Number(vertex.dataset.index);vertexDrag={routeId,index,element:vertex};mapEl.setPointerCapture?.(e.pointerId);e.preventDefault();return;}
  if(e.target.closest('.map-marker'))return;
  dragState={x:e.clientX,y:e.clientY,lastX:e.clientX,lastY:e.clientY,moved:false,pointerId:e.pointerId};mapEl.setPointerCapture?.(e.pointerId);e.preventDefault();
}
function onMapPointerMove(e){
  if(vertexDrag){const rect=mapEl.getBoundingClientRect();const latlng=fromScreen(e.clientX-rect.left,e.clientY-rect.top);const route=routes.find(r=>r.id===vertexDrag.routeId);if(route){route.points[vertexDrag.index]=latlng;const s=toScreen(latlng);vertexDrag.element.style.left=`${s.x}px`;vertexDrag.element.style.top=`${s.y}px`;renderOverlay();}return;}
  if(!dragState)return;
  const dx=e.clientX-dragState.lastX,dy=e.clientY-dragState.lastY;if(Math.abs(e.clientX-dragState.x)+Math.abs(e.clientY-dragState.y)>5)dragState.moved=true;
  if(dragState.moved){const c=project(center);center=unproject({x:c.x-dx,y:c.y-dy});dragState.lastX=e.clientX;dragState.lastY=e.clientY;renderMap();}
}
async function onMapPointerUp(e){
  if(vertexDrag){const route=routes.find(r=>r.id===vertexDrag.routeId);if(route)await dbPut('routes',route);vertexDrag=null;renderMap();toast('Вершина маршрута перемещена');return;}
  if(!dragState)return;const wasMoved=dragState.moved;dragState=null;
  if(!wasMoved){const rect=mapEl.getBoundingClientRect();const point=fromScreen(e.clientX-rect.left,e.clientY-rect.top);
    if(movePinId){const pin=pins.find(p=>p.id===movePinId);if(pin){pin.lat=point.lat;pin.lng=point.lng;pin.updatedAt=Date.now();await dbPut('pins',pin);movePinId=null;hideHint();renderMap();toast('Метка перенесена');openPinDetail(pin.id);}return;}
    if(currentMode==='pin')openPinForm(point);
    else if(currentMode==='draw'){draftRoute.push(point);$('#drawCount').textContent=`Точек линии: ${draftRoute.length}`;renderOverlay();}
  }
}
mapEl.addEventListener('pointerdown',onMapPointerDown);mapEl.addEventListener('pointermove',onMapPointerMove);mapEl.addEventListener('pointerup',onMapPointerUp);mapEl.addEventListener('pointercancel',()=>{dragState=null;vertexDrag=null;});
mapEl.addEventListener('wheel',e=>{e.preventDefault();changeZoom(e.deltaY<0?1:-1);},{passive:false});
mapEl.addEventListener('dblclick',e=>{e.preventDefault();changeZoom(1);});
window.addEventListener('resize',()=>renderMap());

async function startGPS(){
  if(!('geolocation' in navigator)){toast('Геолокация недоступна в этом браузере');return;}
  if(!window.isSecureContext){toast('Для GPS открой TRACE по HTTPS');return;}
  if(watchId!==null)return;
  if(!activeRouteId){const route={id:id(),name:`Прогулка ${new Date().toLocaleDateString('ru-RU')}`,type:'gps',status:'recording',createdAt:Date.now(),updatedAt:Date.now(),color:COLORS[0],points:[]};routes.unshift(route);activeRouteId=route.id;await dbPut('routes',route);}
  else{const route=routes.find(r=>r.id===activeRouteId);if(route){route.status='recording';route.updatedAt=Date.now();await dbPut('routes',route);}}
  $('#recordButton').classList.add('recording');$('#recordText').textContent='Остановить запись';setStatus('ЗАПИСЬ GPS',true);hideHint();requestScreenWakeLock();
  watchId=navigator.geolocation.watchPosition(async position=>{
    const p={lat:position.coords.latitude,lng:position.coords.longitude,accuracy:position.coords.accuracy||0,altitude:position.coords.altitude,timestamp:position.timestamp||Date.now()};
    currentPosition=p;updateCoordinateChip();renderOverlay();
    const route=routes.find(r=>r.id===activeRouteId);if(!route)return;
    const last=route.points[route.points.length-1];const now=Date.now();
    if(p.accuracy>100){setStatus(`ТОЧНОСТЬ ±${Math.round(p.accuracy)} М`,true);return;}
    if(!last||distance(last,p)>3||(now-lastSavedAt)>8000){route.points.push(p);route.updatedAt=now;lastSavedAt=now;await dbPut('routes',route);renderOverlay();}
    if(route.points.length===1){center={lat:p.lat,lng:p.lng};zoom=Math.max(zoom,16);renderMap();}
    setStatus(`GPS ±${Math.round(p.accuracy)} М`,true);
  },error=>{
    const messages={1:'Разреши доступ к геолокации в настройках Safari',2:'iPhone пока не определил местоположение',3:'Не удалось получить координаты вовремя'};
    toast(messages[error.code]||'Ошибка геолокации');setStatus('НЕТ СИГНАЛА',false);
  },{enableHighAccuracy:true,maximumAge:1000,timeout:25000});
}
async function stopGPS(){
  if(watchId!==null){navigator.geolocation.clearWatch(watchId);watchId=null;}
  const route=routes.find(r=>r.id===activeRouteId);if(route){route.status='saved';route.updatedAt=Date.now();await dbPut('routes',route);}
  activeRouteId=null;await releaseScreenWakeLock();$('#recordButton').classList.remove('recording');$('#recordText').textContent='Начать GPS-запись';setStatus('ЗАПИСЬ СОХРАНЕНА',false);renderMap();toast('Маршрут сохранён на этом устройстве');
}
$('#recordButton').addEventListener('click',()=>watchId===null?startGPS():stopGPS());
$('#locateButton').addEventListener('click',()=>{
  if(currentPosition){center={lat:currentPosition.lat,lng:currentPosition.lng};zoom=Math.max(zoom,16);renderMap();return;}
  if(!navigator.geolocation){toast('Геолокация недоступна');return;}
  if(!window.isSecureContext){toast('Открой сайт по HTTPS, чтобы включить GPS');return;}
  navigator.geolocation.getCurrentPosition(position=>{currentPosition={lat:position.coords.latitude,lng:position.coords.longitude,accuracy:position.coords.accuracy};center={lat:currentPosition.lat,lng:currentPosition.lng};zoom=Math.max(zoom,16);renderMap();toast(`Местоположение найдено · ±${Math.round(currentPosition.accuracy)} м`);},()=>toast('Не удалось определить местоположение. Проверь разрешение Safari.'),{enableHighAccuracy:true,timeout:25000,maximumAge:5000});
});
$('#zoomIn').addEventListener('click',()=>changeZoom(1));$('#zoomOut').addEventListener('click',()=>changeZoom(-1));
$('#expandButton').addEventListener('click',()=>{document.body.classList.toggle('expanded-map');setTimeout(renderMap,100);});
$$('[data-mode]').forEach(button=>button.addEventListener('click',()=>setMode(button.dataset.mode)));
$('#undoDraw').addEventListener('click',()=>{draftRoute.pop();$('#drawCount').textContent=`Точек линии: ${draftRoute.length}`;renderOverlay();});
$('#cancelDraw').addEventListener('click',()=>{draftRoute=[];setMode('move');toast('Черновик линии удалён');});
$('#finishDraw').addEventListener('click',async()=>{if(draftRoute.length<2){toast('Для маршрута нужно хотя бы две точки');return;}const route={id:id(),name:`Линия ${new Date().toLocaleDateString('ru-RU')}`,type:'manual',status:'saved',createdAt:Date.now(),updatedAt:Date.now(),color:'#9c84e8',points:[...draftRoute]};routes.unshift(route);await dbPut('routes',route);draftRoute=[];setMode('move');toast('Линия сохранена');openRouteDetail(route.id);});

function showPanel(html){panelContent.innerHTML=html;panel.classList.remove('hidden');}
function closePanel(){panel.classList.add('hidden');}
$('#panelScrim').addEventListener('click',closePanel);
function openLibrary(tab='routes'){
  const routeCards=routes.map(route=>`<button class="list-item" data-open-route="${route.id}"><span class="list-icon">⌁</span><span class="list-copy"><strong>${escapeHTML(route.name)}</strong><span>${fmtDate(route.createdAt)} · ${route.points.length} точек · ${fmtDistance(routeDistance(route))}</span></span><span class="list-arrow">›</span></button>`).join('');
  const pinCards=pins.map(pin=>`<button class="list-item" data-open-pin="${pin.id}"><span class="list-icon" style="background:${pin.color}22">${pin.emoji||'📍'}</span><span class="list-copy"><strong>${escapeHTML(pin.name)}</strong><span>${pin.photos.length} фото · ${pin.lat.toFixed(4)}, ${pin.lng.toFixed(4)}</span></span><span class="list-arrow">›</span></button>`).join('');
  showPanel(`<div class="panel-title-row"><div><div class="eyebrow">ЛОКАЛЬНЫЙ АРХИВ</div><h2>Мои данные</h2></div><button class="icon-button" data-close-panel>×</button></div><div class="mode-row"><button class="mode-button ${tab==='routes'?'active':''}" data-library-tab="routes">Маршруты · ${routes.length}</button><button class="mode-button ${tab==='pins'?'active':''}" data-library-tab="pins">Точки · ${pins.length}</button></div><div class="item-list">${tab==='routes'?(routeCards||'<p class="muted">Пока нет маршрутов. Запиши GPS-трек или нарисуй линию на карте.</p>'):(pinCards||'<p class="muted">Пока нет точек. Выбери «Точка» и коснись нужного места на карте.</p>')}</div><div class="panel-actions"><button class="action-button" id="backupButton">Экспорт архива JSON</button><button class="action-button" id="importBackupButton">Импорт архива</button><input id="backupFile" type="file" accept="application/json,.json" hidden></div><p class="muted">Все данные хранятся в памяти сайта на этом устройстве. Регулярно экспортируй архив, чтобы сохранить копию.</p>`);
  $$('[data-close-panel]').forEach(b=>b.addEventListener('click',closePanel));
  $$('[data-library-tab]').forEach(b=>b.addEventListener('click',()=>openLibrary(b.dataset.libraryTab)));
  $$('[data-open-route]').forEach(b=>b.addEventListener('click',()=>openRouteDetail(b.dataset.openRoute)));
  $$('[data-open-pin]').forEach(b=>b.addEventListener('click',()=>openPinDetail(b.dataset.openPin)));
  $('#backupButton').addEventListener('click',exportBackup);$('#importBackupButton').addEventListener('click',()=>$('#backupFile').click());$('#backupFile').addEventListener('change',importBackup);
}
$('#libraryButton').addEventListener('click',()=>openLibrary('routes'));$('#menuButton').addEventListener('click',()=>openLibrary('routes'));

function openRouteDetail(routeId){
  const route=routes.find(r=>r.id===routeId);if(!route)return;
  const distanceText=fmtDistance(routeDistance(route));
  showPanel(`<div class="panel-title-row"><div><div class="eyebrow">${route.type==='gps'?'GPS-ТРЕК':'РУЧНАЯ ЛИНИЯ'}</div><h2>${escapeHTML(route.name)}</h2></div><button class="icon-button" data-close-panel>×</button></div><div class="meta-grid"><div class="meta-box"><span>ДЛИНА</span><strong>${distanceText}</strong></div><div class="meta-box"><span>ВЕРШИНЫ</span><strong>${route.points.length}</strong></div><div class="meta-box"><span>СОЗДАН</span><strong>${fmtDate(route.createdAt)}</strong></div><div class="meta-box"><span>ТИП</span><strong>${route.type==='gps'?'GPS-запись':'Нарисован вручную'}</strong></div></div><div class="panel-actions"><button class="action-button primary" id="showRoute">Показать на карте</button>${route.status==='paused'&&route.type==='gps'?'<button class="action-button primary" id="resumeRoute">Продолжить запись</button>':''}<button class="action-button" id="editRoute">${editRouteId===route.id?'Завершить редактирование':'Редактировать линию'}</button><button class="action-button" id="renameRoute">Изменить название</button><button class="action-button" id="exportGPX">Экспорт GPX</button>${route.status==='recording'?'':'<button class="action-button danger" id="deleteRoute">Удалить маршрут</button>'}</div><p class="muted">Чтобы редактировать геометрию, включи режим редактирования и перетаскивай круглые вершины на карте.</p>`);
  $('[data-close-panel]')?.addEventListener('click',closePanel);
  $('#showRoute').addEventListener('click',()=>{fitRoute(route);closePanel();});
  $('#editRoute').addEventListener('click',()=>{editRouteId=editRouteId===route.id?null:route.id;closePanel();renderMap();toast(editRouteId?'Перетаскивай круглые вершины линии':'Редактирование завершено');});
  if($('#resumeRoute'))$('#resumeRoute').addEventListener('click',()=>{activeRouteId=route.id;closePanel();startGPS();});
  $('#renameRoute').addEventListener('click',()=>openRouteNameForm(route));
  $('#exportGPX').addEventListener('click',()=>exportGPX(route));
  if($('#deleteRoute'))$('#deleteRoute').addEventListener('click',async()=>{if(!confirm('Удалить этот маршрут?'))return;await dbDelete('routes',route.id);routes=routes.filter(r=>r.id!==route.id);if(activeRouteId===route.id)activeRouteId=null;if(editRouteId===route.id)editRouteId=null;closePanel();renderMap();toast('Маршрут удалён');});
}
function fitRoute(route){if(!route.points.length)return;const lats=route.points.map(p=>p.lat),lngs=route.points.map(p=>p.lng);center={lat:(Math.min(...lats)+Math.max(...lats))/2,lng:(Math.min(...lngs)+Math.max(...lngs))/2};zoom=Math.min(17,Math.max(13,zoom));renderMap();}
function openRouteNameForm(route){openModal('РЕДАКТИРОВАНИЕ ЛИНИИ','Название маршрута',`<div class="field"><label>Название</label><input id="routeName" maxlength="70" value="${escapeAttr(route.name)}"></div><div class="field"><label>Цвет линии</label><div class="color-row" id="routeColors"></div></div><div class="form-footer"><button data-close-modal>Отмена</button><button class="save" id="saveRouteName">Сохранить</button></div>`);
  let color=route.color||COLORS[0];$('#routeColors').innerHTML=COLORS.map(c=>`<button type="button" class="color-choice ${c===color?'selected':''}" data-color="${c}"><span style="background:${c}"></span></button>`).join('');$$('[data-color]').forEach(b=>b.addEventListener('click',()=>{color=b.dataset.color;$$('[data-color]').forEach(x=>x.classList.toggle('selected',x===b));}));$('#saveRouteName').addEventListener('click',async()=>{route.name=$('#routeName').value.trim()||'Без названия';route.color=color;route.updatedAt=Date.now();await dbPut('routes',route);closeModal();openRouteDetail(route.id);renderMap();});}
function exportGPX(route){
  const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));
  const points=route.points.map(p=>`<trkpt lat="${p.lat}" lon="${p.lng}">${p.altitude!==null&&p.altitude!==undefined?`<ele>${p.altitude}</ele>`:''}<time>${new Date(p.timestamp||route.createdAt).toISOString()}</time></trkpt>`).join('');
  const xml=`<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="TRACE" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${esc(route.name)}</name><trkseg>${points}</trkseg></trk></gpx>`;
  downloadBlob(new Blob([xml],{type:'application/gpx+xml'}),`${safeName(route.name)}.gpx`);toast('GPX-файл подготовлен');
}

function openPinForm(latlng, existingId=null){
  const existing=existingId?pins.find(p=>p.id===existingId):null;
  let selectedColor=existing?.color||COLORS[0],selectedEmoji=existing?.emoji||'📍';
  openModal(existing?'РЕДАКТИРОВАНИЕ ТОЧКИ':'НОВОЕ МЕСТО',existing?.name||'Добавить точку',`
    <div class="form-grid">
      <div class="field full"><label>Название места</label><input id="pinName" maxlength="70" placeholder="Например, старый мост" value="${escapeAttr(existing?.name||'')}"></div>
      <div class="field full"><label>Заметка о месте</label><textarea id="pinNote" maxlength="1400" placeholder="Что важно запомнить? Как выглядит это место?">${escapeHTML(existing?.note||'')}</textarea></div>
      <div class="field full"><label>Значок</label><div class="emoji-row" id="emojiChoices"></div></div>
      <div class="field full"><label>Цвет метки</label><div class="color-row" id="pinColors"></div></div>
      <div class="field full"><label>Фотографии места</label><input type="file" id="pinPhotos" accept="image/*" capture="environment" multiple><div class="field-help">Можно снять новые фотографии или выбрать несколько из галереи. Они сохраняются внутри TRACE на этом устройстве.</div>${existing?.photos?.length?`<div class="field-help">Уже сохранено фотографий: ${existing.photos.length}. Новые добавятся к существующим.</div>`:''}</div>
      <div class="field"><label>Широта</label><input id="pinLat" inputmode="decimal" value="${latlng.lat.toFixed(6)}"></div>
      <div class="field"><label>Долгота</label><input id="pinLng" inputmode="decimal" value="${latlng.lng.toFixed(6)}"></div>
    </div><div class="form-footer"><button data-close-modal>Отмена</button><button class="save" id="savePin">${existing?'Сохранить изменения':'Создать точку'}</button></div>`);
  $('#emojiChoices').innerHTML=EMOJIS.map(emoji=>`<button type="button" class="emoji-choice ${emoji===selectedEmoji?'selected':''}" data-emoji="${emoji}">${emoji}</button>`).join('');
  $$('[data-emoji]').forEach(b=>b.addEventListener('click',()=>{selectedEmoji=b.dataset.emoji;$$('[data-emoji]').forEach(x=>x.classList.toggle('selected',x===b));}));
  $('#pinColors').innerHTML=COLORS.map(c=>`<button type="button" class="color-choice ${c===selectedColor?'selected':''}" data-color="${c}"><span style="background:${c}"></span></button>`).join('');
  $$('[data-color]').forEach(b=>b.addEventListener('click',()=>{selectedColor=b.dataset.color;$$('[data-color]').forEach(x=>x.classList.toggle('selected',x===b));}));
  $('#savePin').addEventListener('click',async()=>{
    const lat=Number($('#pinLat').value.replace(',','.')),lng=Number($('#pinLng').value.replace(',','.'));
    if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180){toast('Проверь координаты');return;}
    const files=[...($('#pinPhotos').files||[])];const photoBlobs=[];
    for(const file of files){try{photoBlobs.push({id:id(),blob:await compressImage(file),name:file.name,createdAt:Date.now()});}catch{photoBlobs.push({id:id(),blob:file,name:file.name,createdAt:Date.now()});}}
    const pin=existing||{id:id(),createdAt:Date.now(),photos:[]};
    pin.name=$('#pinName').value.trim()||'Без названия';pin.note=$('#pinNote').value.trim();pin.emoji=selectedEmoji;pin.color=selectedColor;pin.lat=lat;pin.lng=lng;pin.photos=[...(pin.photos||[]),...photoBlobs];pin.updatedAt=Date.now();
    if(existing){pins=pins.map(p=>p.id===existing.id?pin:p);}else pins.unshift(pin);
    await dbPut('pins',pin);closeModal();renderMap();toast(existing?'Точка обновлена':'Точка сохранена');openPinDetail(pin.id);
  });
}
function openPinDetail(pinId){
  const pin=pins.find(p=>p.id===pinId);if(!pin)return;
  const photos=pin.photos?.length?`<div class="photo-strip">${pin.photos.map((photo,index)=>`<div class="photo-item"><img class="photo-thumb" data-photo="${index}" src="${URL.createObjectURL(photo.blob)}" alt="Фото места ${index+1}"><span>${fmtDate(photo.createdAt)}</span></div>`).join('')}</div>`:'<div class="empty-photos">Фотографий пока нет</div>'; 
  showPanel(`<div class="panel-title-row"><div><div class="eyebrow">СОХРАНЁННОЕ МЕСТО</div><h2>${pin.emoji||'📍'} ${escapeHTML(pin.name)}</h2></div><button class="icon-button" data-close-panel>×</button></div>${photos}<div class="detail-description">${pin.note?escapeHTML(pin.note):'<span class="muted">Пока нет заметки об этом месте.</span>'}</div><div class="meta-grid"><div class="meta-box"><span>ШИРОТА</span><strong>${pin.lat.toFixed(6)}</strong></div><div class="meta-box"><span>ДОЛГОТА</span><strong>${pin.lng.toFixed(6)}</strong></div><div class="meta-box"><span>ДОБАВЛЕНО</span><strong>${fmtDate(pin.createdAt)}</strong></div><div class="meta-box"><span>ФОТОГРАФИИ</span><strong>${pin.photos.length}</strong></div></div><div class="panel-actions"><button class="action-button primary" id="centerPin">Показать на карте</button><button class="action-button" id="editPin">Изменить точку</button><button class="action-button" id="movePin">Переместить на карте</button><button class="action-button" id="addPinPhoto">Добавить фото</button><button class="action-button" id="copyCoords">Копировать координаты</button><button class="action-button danger" id="deletePin">Удалить точку</button><input type="file" id="quickPhoto" accept="image/*" capture="environment" multiple hidden></div><p class="muted">Фотографии и заметки привязаны к координатам этой точки. При следующем посещении открой её, чтобы сравнить снимки с текущим видом.</p>`);
  $('[data-close-panel]')?.addEventListener('click',closePanel);
  $$('.photo-thumb').forEach(img=>img.addEventListener('click',()=>showPhoto(pin.photos[Number(img.dataset.photo)])));
  $('#centerPin').addEventListener('click',()=>{center={lat:pin.lat,lng:pin.lng};zoom=Math.max(zoom,16);renderMap();closePanel();});
  $('#editPin').addEventListener('click',()=>openPinForm({lat:pin.lat,lng:pin.lng},pin.id));
  $('#movePin').addEventListener('click',()=>{movePinId=pin.id;setMode('move');closePanel();setHint('<b>Перемещение точки</b><br>Коснись нового места на карте, чтобы перенести сюда выбранную метку.');toast('Теперь коснись карты в новом месте');});
  $('#addPinPhoto').addEventListener('click',()=>$('#quickPhoto').click());
  $('#quickPhoto').addEventListener('change',async e=>{for(const file of [...e.target.files]){let blob=file;try{blob=await compressImage(file);}catch{}pin.photos.push({id:id(),blob,name:file.name,createdAt:Date.now()});}pin.updatedAt=Date.now();await dbPut('pins',pin);openPinDetail(pin.id);toast('Фотографии добавлены');});
  $('#copyCoords').addEventListener('click',()=>navigator.clipboard?.writeText(`${pin.lat}, ${pin.lng}`).then(()=>toast('Координаты скопированы')).catch(()=>toast('Не удалось скопировать координаты')));
  $('#deletePin').addEventListener('click',async()=>{if(!confirm('Удалить точку и её фотографии?'))return;await dbDelete('pins',pin.id);pins=pins.filter(p=>p.id!==pin.id);closePanel();renderMap();toast('Точка удалена');});
}
function showPhoto(photo){const viewer=document.createElement('div');viewer.className='photo-viewer';const image=document.createElement('img');image.src=URL.createObjectURL(photo.blob);const close=document.createElement('button');close.textContent='×';close.addEventListener('click',()=>{URL.revokeObjectURL(image.src);viewer.remove();});viewer.addEventListener('click',e=>{if(e.target===viewer)close.click();});viewer.append(image,close);document.body.appendChild(viewer);}
async function compressImage(file){
  if(!file.type.startsWith('image/'))return file;
  const image=await new Promise((resolve,reject)=>{const url=URL.createObjectURL(file);const img=new Image();img.onload=()=>{URL.revokeObjectURL(url);resolve(img);};img.onerror=reject;img.src=url;});
  const max=1800,scale=Math.min(1,max/Math.max(image.width,image.height));const canvas=document.createElement('canvas');canvas.width=Math.round(image.width*scale);canvas.height=Math.round(image.height*scale);canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
  return new Promise(resolve=>canvas.toBlob(blob=>resolve(blob||file),'image/jpeg',.84));
}

function openModal(eyebrow,title,body){$('#modalEyebrow').textContent=eyebrow;$('#modalTitle').textContent=title;$('#modalBody').innerHTML=body;modal.classList.remove('hidden');$$('[data-close-modal]').forEach(b=>b.addEventListener('click',closeModal));}
function closeModal(){modal.classList.add('hidden');}
modal.addEventListener('click',e=>{if(e.target.dataset.closeModal!==undefined)closeModal();});
function escapeHTML(value){return String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function escapeAttr(value){return escapeHTML(value).replace(/`/g,'&#96;');}
function safeName(value){return String(value||'trace').replace(/[^a-z0-9а-яё_-]+/gi,'_').slice(0,50)||'trace';}
function downloadBlob(blob,filename){const url=URL.createObjectURL(blob);const a=document.createElement('a');a.href=url;a.download=filename;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1500);}

async function blobToDataURL(blob){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.readAsDataURL(blob);});}
async function dataURLToBlob(data){const response=await fetch(data);return response.blob();}
async function exportBackup(){
  try{const serialPins=[];for(const pin of pins){const photos=[];for(const photo of pin.photos||[])photos.push({...photo,blob:await blobToDataURL(photo.blob)});serialPins.push({...pin,photos});}
    const data={format:'TRACE_BACKUP',version:1,exportedAt:Date.now(),routes,pins:serialPins};downloadBlob(new Blob([JSON.stringify(data)],{type:'application/json'}),`TRACE-backup-${new Date().toISOString().slice(0,10)}.json`);toast('Архив подготовлен');
  }catch(error){console.error(error);toast('Не удалось создать архив');}
}
async function importBackup(event){
  const file=event.target.files?.[0];if(!file)return;
  try{const data=JSON.parse(await file.text());if(data.format!=='TRACE_BACKUP'||!Array.isArray(data.routes)||!Array.isArray(data.pins))throw new Error('Формат файла не распознан');
    for(const route of data.routes){if(route.status==='recording')route.status='saved';await dbPut('routes',route);}
    for(const item of data.pins){const photos=[];for(const photo of item.photos||[])photos.push({...photo,blob:typeof photo.blob==='string'?await dataURLToBlob(photo.blob):photo.blob});await dbPut('pins',{...item,photos});}
    routes=await dbAll('routes');pins=await dbAll('pins');closePanel();renderMap();toast('Архив импортирован');
  }catch(error){console.error(error);toast('Не удалось импортировать этот архив');}event.target.value='';
}

// If the tab is reloaded during recording, preserve saved points and mark the last track paused.
async function init(){
  try{db=await openDB();routes=await dbAll('routes');pins=await dbAll('pins');
    for(const route of routes){if(route.status==='recording'){route.status='paused';await dbPut('routes',route);}}
  }catch(error){console.error(error);toast('Не удалось открыть локальное хранилище');}
  renderMap();
  if('serviceWorker' in navigator&&location.protocol.startsWith('http'))navigator.serviceWorker.register('./sw.js').catch(error=>console.warn('Service worker:',error));
  if(location.protocol!=='https:'&&location.hostname!=='localhost')setHint('<b>Режим предпросмотра</b><br>Для разрешения GPS сайт нужно открыть по HTTPS.');
}
init();
