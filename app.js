/* TRACE PWA 0.6 — refined iPhone UI, calmer map gestures, explicit GPS stop, responsive Photon suggestions. */
const $ = (s, root=document) => root.querySelector(s);
const $$ = (s, root=document) => [...root.querySelectorAll(s)];
const DB_NAME='trace-local-db', DB_VERSION=1;
const STREET_URL='https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const SATELLITE_URL='https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const HYBRID_LABELS_URL='https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}';
const SEARCH_URL='https://photon.komoot.io/api/';
const COLORS=['#9c84e8','#5f9fe6','#58b99b','#d19a58','#d66e85','#8c9aaa','#c3b66b'];
const EMOJIS=['📍','⭐','🏚️','🌳','🪦','🏛️','🌉','🚪','🧭','📷','❗','❤️'];
let db, map, streetLayer, satelliteLayer, hybridLabelsLayer, activeBaseLayer='streets';
let routes=[], pins=[], mode='move', activeRouteId=null, currentPosition=null;
let routeLayers, pinLayers, editHandleLayers, currentLocationLayer, draftLine, draftVertexLayer, searchResultLayer, measureLayer, measureLine;
let editHandlesRouteId=null, currentPositionCircle=null, currentPositionMarker=null;
let routeLineLayers=new Map();
let pendingResumeId=null;
let draftPoints=[], editingRouteId=null, movingPinId=null, wakeLock=null, lastSavedAt=0;
let measurePoints=[], savedViews=[], searchCache={}, searchController=null, searchTimer=null, searchResults=[], activeSuggestion=-1;
let gpsState='idle', gpsWatchId=null, gpsQueue=Promise.resolve(), gpsSession=0, gpsStarting=false, gpsStopping=false, locateInFlight=false;
let snapshotBlob=null, snapshotObjectUrl=null;
let toastTimer, bearingSaveTimer=null, mapHelpTimer=null;

function uid(){return crypto.randomUUID?crypto.randomUUID():`${Date.now()}-${Math.random().toString(16).slice(2)}`;}
function escapeHTML(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function escapeAttr(v){return escapeHTML(v).replace(/`/g,'&#96;');}
function formatDate(v){return new Date(v).toLocaleString('ru-RU',{day:'2-digit',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit'});}
function formatDuration(start,end=Date.now()){let n=Math.max(0,Math.floor(((end||start)-start)/1000));const h=Math.floor(n/3600),m=Math.floor(n%3600/60),s=n%60;return h?`${String(h).padStart(2,'0')}:${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`:`${String(m).padStart(2,'0')}:${String(s).padStart(2,'0')}`;}
function metersBetween(a,b){const r=6371000,rad=v=>v*Math.PI/180,dl=rad(b.lat-a.lat),dn=rad(b.lng-a.lng),x=Math.sin(dl/2)**2+Math.cos(rad(a.lat))*Math.cos(rad(b.lat))*Math.sin(dn/2)**2;return 2*r*Math.asin(Math.sqrt(x));}
function distanceOf(route){let d=0;for(let i=1;i<(route.points||[]).length;i++)d+=metersBetween(route.points[i-1],route.points[i]);return d;}
function formatDistance(m){return m<1000?`${Math.round(m)} м`:`${(m/1000).toFixed(2).replace('.',',')} км`;}
function toast(msg){const el=$('#toast');el.textContent=msg;el.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.remove('show'),2700);}
function status(msg,live=false){$('#statusText').textContent=String(msg);$('#statusDot').classList.toggle('live',live);}
function dbOpen(){return new Promise((resolve,reject)=>{const req=indexedDB.open(DB_NAME,DB_VERSION);req.onupgradeneeded=()=>{const d=req.result;if(!d.objectStoreNames.contains('routes'))d.createObjectStore('routes',{keyPath:'id'});if(!d.objectStoreNames.contains('pins'))d.createObjectStore('pins',{keyPath:'id'});};req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);});}
function dbPut(store,item){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).put(item);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});}
function dbDelete(store,key){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readwrite');tx.objectStore(store).delete(key);tx.oncomplete=resolve;tx.onerror=()=>reject(tx.error);});}
function dbAll(store){return new Promise((resolve,reject)=>{const tx=db.transaction(store,'readonly');const rq=tx.objectStore(store).getAll();rq.onsuccess=()=>resolve(rq.result||[]);rq.onerror=()=>reject(rq.error);});}
function saveCamera(){try{const c=map.getCenter();localStorage.setItem('trace-map-view-v6',JSON.stringify({lat:c.lat,lng:c.lng,zoom:map.getZoom(),layer:activeBaseLayer,bearing:map.getBearing?.()||0}));}catch{} }
function restoreViews(){try{savedViews=JSON.parse(localStorage.getItem('trace-saved-views-v1')||'[]');if(!Array.isArray(savedViews))savedViews=[];}catch{savedViews=[];}}
function persistViews(){try{localStorage.setItem('trace-saved-views-v1',JSON.stringify(savedViews));}catch{toast('Не удалось сохранить вид карты');}}
function setupMap(){
  let saved=null;try{saved=JSON.parse(localStorage.getItem('trace-map-view-v6')||localStorage.getItem('trace-map-view-v5')||localStorage.getItem('trace-map-view-v4')||localStorage.getItem('trace-map-view-v3')||localStorage.getItem('trace-map-view-v2')||'null');}catch{}
  const start=[saved?.lat??55.75,saved?.lng??37.61],startZoom=saved?.zoom??5;
  map=L.map('map',{center:start,zoom:startZoom,minZoom:2,maxZoom:23,zoomControl:false,attributionControl:true,
    dragging:true,touchZoom:true,doubleClickZoom:true,scrollWheelZoom:true,boxZoom:false,keyboard:true,tap:true,tapHold:true,tapTolerance:16,
    zoomSnap:0,zoomDelta:0.5,wheelDebounceTime:55,wheelPxPerZoomLevel:75,
    inertia:true,inertiaDeceleration:3400,inertiaMaxSpeed:500,easeLinearity:0.2,bounceAtZoomLimits:false,
    zoomAnimation:true,fadeAnimation:false,markerZoomAnimation:true,preferCanvas:true,
    rotate:true,bearing:saved?.bearing??0,touchRotate:true,shiftKeyRotate:false,dragRotate:false,rotateClockwise:true,preventPageGestures:true,rotateControl:false});
  streetLayer=L.tileLayer(STREET_URL,{minZoom:2,maxZoom:22,maxNativeZoom:19,crossOrigin:'anonymous',attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a>',updateWhenIdle:true,updateWhenZooming:false,keepBuffer:4,detectRetina:false});
  // Use native zoom 19 as a safe imagery ceiling; above it Leaflet smoothly enlarges the last available image instead of requesting blank over-zoom tiles.
  satelliteLayer=L.tileLayer(SATELLITE_URL,{minZoom:2,maxZoom:22,maxNativeZoom:19,crossOrigin:'anonymous',attribution:'Imagery &copy; Esri, Vantor, Earthstar Geographics, and the GIS User Community',updateWhenIdle:true,updateWhenZooming:false,keepBuffer:4,detectRetina:false});
  hybridLabelsLayer=L.tileLayer(HYBRID_LABELS_URL,{minZoom:2,maxZoom:22,maxNativeZoom:19,crossOrigin:'anonymous',opacity:1,attribution:'Labels &copy; Esri, Garmin, HERE, MapmyIndia, OpenStreetMap contributors, and the GIS user community',updateWhenIdle:true,updateWhenZooming:false,keepBuffer:4,detectRetina:false});
  activeBaseLayer=['satellite','hybrid'].includes(saved?.layer)?saved.layer:'streets';
  applyBaseLayer();updateLayerButtons();
  routeLayers=L.featureGroup().addTo(map);pinLayers=L.layerGroup().addTo(map);editHandleLayers=L.layerGroup().addTo(map);draftVertexLayer=L.layerGroup().addTo(map);
  currentLocationLayer=L.layerGroup().addTo(map);searchResultLayer=L.layerGroup().addTo(map);measureLayer=L.layerGroup().addTo(map);
  map.on('click',onMapClick);map.on('moveend zoomend',()=>{saveCamera();updateCoordinates();});
  map.on('rotate',()=>{updateRotationControls();clearTimeout(bearingSaveTimer);bearingSaveTimer=setTimeout(saveCamera,300);});
  map.on('tileerror',()=>{if(!window._traceTileErrorShown){window._traceTileErrorShown=true;toast('Не удалось загрузить часть карты. Проверь соединение.');}});
  L.control.scale({position:'bottomleft',metric:true,imperial:false,maxWidth:105}).addTo(map);
  updateCoordinates();updateRotationControls();
}
function applyBaseLayer(){
  if(!map)return;
  [streetLayer,satelliteLayer,hybridLabelsLayer].forEach(layer=>{if(layer&&map.hasLayer(layer))map.removeLayer(layer);});
  if(activeBaseLayer==='streets')streetLayer.addTo(map);
  else if(activeBaseLayer==='satellite')satelliteLayer.addTo(map);
  else {satelliteLayer.addTo(map);hybridLabelsLayer.addTo(map);}
}
function updateLayerButtons(){$$('[data-layer]').forEach(b=>b.classList.toggle('active',b.dataset.layer===activeBaseLayer));}
function changeLayer(name){if(!['streets','satellite','hybrid'].includes(name)||name===activeBaseLayer)return;activeBaseLayer=name;applyBaseLayer();updateLayerButtons();saveCamera();toast(name==='hybrid'?'Спутник с названиями мест и границами':name==='satellite'?'Спутниковые снимки Esri':'Обычная карта OpenStreetMap');}
$$('[data-layer]').forEach(b=>b.addEventListener('click',()=>changeLayer(b.dataset.layer)));
function normalizeBearing(value){let n=((Number(value)||0)%360+360)%360;if(n>180)n-=360;return n;}
function updateRotationControls(){const b=map?.getBearing?.()||0;$('#northButton')?.classList.toggle('hidden',Math.abs(normalizeBearing(b))<1);}

function updateCoordinates(){const el=$('#coordinateChip');if(currentPosition)el.textContent=`${currentPosition.lat.toFixed(5)}, ${currentPosition.lng.toFixed(5)} · ±${Math.round(currentPosition.accuracy||0)} м`;else el.textContent='Местоположение не определено';$('#locationPulse')?.classList.toggle('located',!!currentPosition);}
function showMapHelp(title,message){if(localStorage.getItem('trace-map-help-dismissed-v1')==='1')return;$('#mapHelp b').textContent=title;$('#mapHelp small').textContent=message;$('#mapHelp').classList.remove('hidden');clearTimeout(mapHelpTimer);mapHelpTimer=setTimeout(()=>$('#mapHelp').classList.add('hidden'),4200);}
function saveCurrentView(){const c=map.getCenter();openModal('ЗАКЛАДКА КАРТЫ','Сохранить этот вид',`<p class=\"muted\">Сохранятся координаты центра, масштаб, поворот и выбранная подложка.</p><div class=\"field\"><label>Название</label><input id=\"savedViewName\" maxlength=\"60\" value=\"${escapeAttr('Место '+new Date().toLocaleDateString('ru-RU'))}\" /></div><div class=\"form-footer\"><button data-close-modal>Отмена</button><button class=\"save\" id=\"confirmSaveView\">Сохранить вид</button></div>`);$('#confirmSaveView').addEventListener('click',()=>{const item={id:uid(),name:$('#savedViewName').value.trim()||'Вид карты',lat:c.lat,lng:c.lng,zoom:map.getZoom(),bearing:map.getBearing?.()||0,layer:activeBaseLayer,createdAt:Date.now()};savedViews.unshift(item);persistViews();closeModal();toast('Вид карты сохранён');});}
function openSavedView(viewId){const v=savedViews.find(x=>x.id===viewId);if(!v)return;changeLayer(v.layer||'streets');map.setView([v.lat,v.lng],v.zoom||15,{animate:true});if(typeof map.setBearing==='function')map.setBearing(v.bearing||0);closePanel();}
function photonName(feature){const p=feature?.properties||{};return p.name||p.street||p.locality||p.district||p.city||p.county||'Место';}
function photonSubtitle(feature){const p=feature?.properties||{};return [p.housenumber&&p.street?`${p.housenumber} ${p.street}`:p.street,p.city||p.locality,p.district,p.state,p.country].filter(Boolean).filter((v,i,a)=>a.indexOf(v)===i).join(', ')||p.osm_value||p.type||'Объект OpenStreetMap';}
function closeSuggestions(){const el=$('#searchSuggestions');el.classList.add('hidden');el.innerHTML='';$('#placeSearchInput').setAttribute('aria-expanded','false');activeSuggestion=-1;}
function showSuggestionMessage(message){const el=$('#searchSuggestions');el.innerHTML=`<div class="suggestion-status">${escapeHTML(message)}</div>`;el.classList.remove('hidden');$('#placeSearchInput').setAttribute('aria-expanded','true');}
function localPinSuggestions(query){const q=query.toLocaleLowerCase();return pins.filter(p=>`${p.name||''} ${p.note||''}`.toLocaleLowerCase().includes(q)).slice(0,3);}
function renderSuggestions(features,query,loading=false){
  searchResults=features;activeSuggestion=-1;const local=localPinSuggestions(query);const html=[];
  local.forEach(pin=>html.push(`<div class="suggestion-row"><button type="button" class="suggestion-item" data-local-pin="${escapeAttr(pin.id)}" role="option"><span class="suggestion-symbol">${escapeHTML(pin.emoji||'📍')}</span><span class="suggestion-copy"><strong>${escapeHTML(pin.name)}</strong><small>Моя точка · ${pin.lat.toFixed(4)}, ${pin.lng.toFixed(4)}</small></span></button></div>`));
  features.forEach((feature,i)=>html.push(`<div class="suggestion-row"><button type="button" class="suggestion-item" data-photon-index="${i}" role="option"><span class="suggestion-symbol">⌖</span><span class="suggestion-copy"><strong>${escapeHTML(photonName(feature))}</strong><small>${escapeHTML(photonSubtitle(feature))}</small></span></button><button type="button" class="suggestion-add" data-add-photon="${i}" aria-label="Добавить найденное место в мои точки">＋</button></div>`));
  if(loading)html.push('<div class="suggestion-status">Ищем адреса и места…</div>');
  const el=$('#searchSuggestions');
  if(!html.length){closeSuggestions();return;}
  el.innerHTML=html.join('');el.classList.remove('hidden');$('#placeSearchInput').setAttribute('aria-expanded','true');
  $$('[data-local-pin]',el).forEach(btn=>btn.addEventListener('click',()=>{const p=pins.find(x=>x.id===btn.dataset.localPin);if(!p)return;closeSuggestions();map.flyTo([p.lat,p.lng],Math.max(map.getZoom(),17),{duration:.42});openPinDetail(p.id);}));
  $$('[data-photon-index]',el).forEach(btn=>btn.addEventListener('click',()=>selectPhotonResult(Number(btn.dataset.photonIndex))));
  $$('[data-add-photon]',el).forEach(btn=>btn.addEventListener('click',()=>addPhotonAsPin(Number(btn.dataset.addPhoton))));
}
function featureCoordinates(feature){const c=feature?.geometry?.coordinates;if(!Array.isArray(c)||c.length<2)return null;const lng=Number(c[0]),lat=Number(c[1]);return Number.isFinite(lat)&&Number.isFinite(lng)?{lat,lng}:null;}
function selectPhotonResult(index){const feature=searchResults[index],pos=featureCoordinates(feature);if(!pos)return;closeSuggestions();searchResultLayer.clearLayers();L.circleMarker([pos.lat,pos.lng],{radius:8,color:'#fff',weight:2,fillColor:'#8c75cb',fillOpacity:1}).addTo(searchResultLayer).bindPopup(escapeHTML(photonName(feature))).openPopup();map.flyTo([pos.lat,pos.lng],Math.max(map.getZoom(),17),{duration:.42});$('#placeSearchInput').value=photonName(feature);$('#searchClearButton').classList.remove('hidden');}
function addPhotonAsPin(index){const feature=searchResults[index],pos=featureCoordinates(feature);if(!pos)return;const name=photonName(feature);closeSuggestions();openPinForm(pos,null,null);setTimeout(()=>{const input=$('#pinName');if(input)input.value=name.slice(0,70);},40);}
async function fetchPlaceSuggestions(query){
  const q=String(query||'').trim();if(q.length<2){closeSuggestions();return;}
  const key=q.toLocaleLowerCase();if(searchCache[key]){renderSuggestions(searchCache[key],q,false);return;}
  if(searchController)searchController.abort();
  const controller=new AbortController();searchController=controller;let timedOut=false;
  renderSuggestions([],q,true);
  const timeoutId=setTimeout(()=>{timedOut=true;controller.abort();},7000);
  try{
    const c=map.getCenter();
    const params=new URLSearchParams({q,limit:'8',lang:'ru',lat:String(c.lat),lon:String(c.lng),zoom:String(Math.round(map.getZoom()))});
    const response=await fetch(`${SEARCH_URL}?${params.toString()}`,{headers:{'Accept':'application/json'},signal:controller.signal,cache:'no-store'});
    if(!response.ok)throw new Error(`Поиск недоступен (${response.status})`);
    const data=await response.json();const features=Array.isArray(data.features)?data.features:[];searchCache[key]=features;
    const keys=Object.keys(searchCache);if(keys.length>100)keys.slice(0,keys.length-100).forEach(k=>delete searchCache[k]);
    try{localStorage.setItem('trace-photon-cache-v1',JSON.stringify(searchCache));}catch{}
    if($('#placeSearchInput').value.trim().toLocaleLowerCase()===key){if(!features.length&&!localPinSuggestions(q).length)showSuggestionMessage('Ничего не найдено');else renderSuggestions(features,q,false);}
  }catch(error){
    if(error.name==='AbortError'&&!timedOut)return;
    console.warn('TRACE Photon search:',error);
    if($('#placeSearchInput').value.trim().toLocaleLowerCase()===key){renderSuggestions([],q,false);if(!localPinSuggestions(q).length)showSuggestionMessage(timedOut?'Поиск отвечает слишком долго. Попробуй ещё раз.':'Поиск временно недоступен. Попробуй ещё раз.');}
  }finally{
    clearTimeout(timeoutId);
    if(searchController===controller)searchController=null;
  }
}

function schedulePlaceSearch(query){
  clearTimeout(searchTimer);if(searchController)searchController.abort();
  const q=String(query||'').trim();if(q.length<2){closeSuggestions();return;}
  const key=q.toLocaleLowerCase();if(searchCache[key]){renderSuggestions(searchCache[key],q,false);return;}
  renderSuggestions([],q,true);
  searchTimer=setTimeout(()=>fetchPlaceSuggestions(q),220);
}
$('#placeSearchInput').addEventListener('input',e=>{const value=e.target.value;$('#searchClearButton').classList.toggle('hidden',!value);schedulePlaceSearch(value);});
$('#placeSearchForm').addEventListener('submit',e=>{e.preventDefault();clearTimeout(searchTimer);const first=$('.suggestion-item',$('#searchSuggestions'));if(first){first.click();return;}fetchPlaceSuggestions($('#placeSearchInput').value);});
$('#placeSearchInput').addEventListener('keydown',e=>{
  const el=$('#searchSuggestions');const options=$$('.suggestion-item',el);if(e.key==='Escape'){closeSuggestions();return;}
  if(e.key==='ArrowDown'||e.key==='ArrowUp'){if(el.classList.contains('hidden')||!options.length)return;e.preventDefault();activeSuggestion=(activeSuggestion+(e.key==='ArrowDown'?1:-1)+options.length)%options.length;options.forEach((b,i)=>b.classList.toggle('active',i===activeSuggestion));options[activeSuggestion].scrollIntoView({block:'nearest'});}
  if(e.key==='Enter'&&options.length){e.preventDefault();options[activeSuggestion>=0?activeSuggestion:0]?.click();}
});
$('#searchClearButton').addEventListener('click',()=>{$('#placeSearchInput').value='';$('#searchClearButton').classList.add('hidden');if(searchController)searchController.abort();closeSuggestions();$('#placeSearchInput').focus();});
document.addEventListener('pointerdown',e=>{if(!e.target.closest('.search-wrap'))closeSuggestions();});

async function waitForVisibleTiles(timeout=3500){const layers=activeBaseLayer==='streets'?[streetLayer]:activeBaseLayer==='satellite'?[satelliteLayer]:[satelliteLayer,hybridLabelsLayer];const pending=layers.filter(layer=>typeof layer.isLoading==='function'&&layer.isLoading());if(!pending.length){await new Promise(resolve=>setTimeout(resolve,250));return;}await Promise.race([Promise.all(pending.map(layer=>new Promise(resolve=>layer.once('load',resolve)))),new Promise(resolve=>setTimeout(resolve,timeout))]);}
async function captureMapImage(){
  if(typeof window.html2canvas!=='function'){toast('Не загрузился модуль создания изображения. Проверь интернет.');return;}
  toast('Загружаю фрагменты карты…');
  try{
    map.invalidateSize({animate:false});await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));await waitForVisibleTiles();
    const target=map.getContainer(),rect=target.getBoundingClientRect();const scale=Math.min(2,1800/Math.max(rect.width,rect.height));
    const canvas=await html2canvas(target,{useCORS:true,allowTaint:false,backgroundColor:'#e4e9e5',scale,logging:false,removeContainer:true});
    const blob=await new Promise((resolve,reject)=>canvas.toBlob(value=>value?resolve(value):reject(new Error('Браузер не смог создать PNG')),'image/png'));
    if(snapshotObjectUrl)URL.revokeObjectURL(snapshotObjectUrl);snapshotBlob=blob;snapshotObjectUrl=URL.createObjectURL(blob);$('#snapshotImage').src=snapshotObjectUrl;$('#snapshotPreview').classList.remove('hidden');
  }catch(error){console.error('TRACE map snapshot:',error);toast('Снимок заблокирован политикой CORS у картографического сервера. Попробуй системный скриншот iPhone.');}
}
async function shareSnapshot(){if(!snapshotBlob)return;const file=new File([snapshotBlob],`TRACE-map-${new Date().toISOString().slice(0,10)}.png`,{type:'image/png'});try{if(navigator.canShare?.({files:[file]})&&navigator.share){await navigator.share({files:[file],title:'TRACE — снимок карты',text:'Снимок карты из TRACE'});return;}}catch(error){if(error?.name==='AbortError')return;console.warn('Share failed:',error);}
  toast('На iPhone попробуй удержать изображение и выбрать «Сохранить в Фото»');
}
function closeSnapshot(){ $('#snapshotPreview').classList.add('hidden');if(snapshotObjectUrl){URL.revokeObjectURL(snapshotObjectUrl);snapshotObjectUrl=null;}snapshotBlob=null;}
$('#snapshotButton').addEventListener('click',captureMapImage);$('#saveViewButton').addEventListener('click',saveCurrentView);
$('#shareSnapshot').addEventListener('click',shareSnapshot);$('#downloadSnapshot').addEventListener('click',()=>{if(snapshotBlob)download(snapshotBlob,`TRACE-map-${new Date().toISOString().slice(0,10)}.png`);});
$('#closeSnapshot').addEventListener('click',closeSnapshot);$('#snapshotScrim').addEventListener('click',closeSnapshot);
$('#northButton').addEventListener('click',()=>{if(typeof map.setBearing==='function')map.setBearing(0);});
$('#copyCenterButton').addEventListener('click',async()=>{const c=map.getCenter();try{await navigator.clipboard.writeText(`${c.lat.toFixed(6)}, ${c.lng.toFixed(6)}`);toast('Координаты скопированы');}catch{toast(`${c.lat.toFixed(6)}, ${c.lng.toFixed(6)}`);}});

function pinIcon(pin){return L.divIcon({className:'trace-pin-icon',html:`<div class="trace-pin" style="--pin-color:${pin.color||COLORS[0]}"><span>${escapeHTML(pin.emoji||'📍')}</span></div>`,iconSize:[33,37],iconAnchor:[16,35],popupAnchor:[0,-32]});}
function vertexIcon(){return L.divIcon({className:'trace-vertex-icon',html:'<div class="trace-vertex"></div>',iconSize:[19,19],iconAnchor:[9,9]});}
function renderEditHandles(){
  editHandleLayers.clearLayers();editHandlesRouteId=editingRouteId;
  if(!editingRouteId)return;
  const route=routes.find(r=>r.id===editingRouteId);if(!route)return;
  const line=routeLineLayers.get(route.id);const stride=route.type==='manual'?1:Math.max(1,Math.ceil(route.points.length/80));
  route.points.forEach((point,index)=>{
    if(index%stride!==0&&index!==route.points.length-1)return;
    const handle=L.marker([point.lat,point.lng],{icon:vertexIcon(),draggable:true,autoPan:true,riseOnHover:true,zIndexOffset:1000,keyboard:false}).addTo(editHandleLayers);
    handle.on('drag',()=>{const ll=handle.getLatLng();route.points[index]={...route.points[index],lat:ll.lat,lng:ll.lng};line?.setLatLngs(route.points.map(p=>[p.lat,p.lng]));});
    handle.on('dragend',async()=>{const ll=handle.getLatLng();route.points[index]={...route.points[index],lat:ll.lat,lng:ll.lng};route.updatedAt=Date.now();if(line){line._traceUpdatedAt=route.updatedAt;line._tracePointCount=route.points.length;}await dbPut('routes',route);toast('Изменение сохранено');});
  });
}
function renderRoutes(){
  const keep=new Set();
  for(const route of routes){
    if(!route.points||route.points.length<2)continue;
    keep.add(route.id);
    let line=routeLineLayers.get(route.id);
    const latlngs=route.points.map(p=>[p.lat,p.lng]);
    const style={color:route.color||'#9c84e8',weight:route.id===activeRouteId?5:4,opacity:.94,lineCap:'round',lineJoin:'round',dashArray:route.status==='paused'?'7 7':null};
    if(!line){
      line=L.polyline(latlngs,style).addTo(routeLayers);routeLineLayers.set(route.id,line);
      line._traceUpdatedAt=route.updatedAt||route.createdAt;line._tracePointCount=route.points.length;
      line.on('click',e=>{
        L.DomEvent.stopPropagation(e);
        if(mode==='pin'||mode==='draw'||mode==='measure'||movingPinId){onMapClick(e);return;}
        openRouteDetail(route.id);
      });
    }else{
      const version=route.updatedAt||route.createdAt;
      if(line._traceUpdatedAt!==version||line._tracePointCount!==route.points.length){line.setLatLngs(latlngs);line._traceUpdatedAt=version;line._tracePointCount=route.points.length;}
      line.setStyle(style);
    }
  }
  for(const [routeId,line] of routeLineLayers){if(!keep.has(routeId)){routeLayers.removeLayer(line);routeLineLayers.delete(routeId);}}
  if(draftLine&&!routeLayers.hasLayer(draftLine))routeLayers.addLayer(draftLine);
  if(editHandlesRouteId!==editingRouteId||(!editingRouteId&&editHandleLayers.getLayers().length))renderEditHandles();
}
function renderPins(){pinLayers.clearLayers();for(const pin of pins){const marker=L.marker([pin.lat,pin.lng],{icon:pinIcon(pin),keyboard:false,riseOnHover:true}).addTo(pinLayers);marker.on('click',e=>{L.DomEvent.stopPropagation(e);openPinDetail(pin.id);});}}
function renderCurrentPosition(){
  if(!currentPosition){currentLocationLayer.clearLayers();currentPositionCircle=null;currentPositionMarker=null;updateCoordinates();return;}
  const latlng=[currentPosition.lat,currentPosition.lng],radius=Math.max(4,Math.min(25,currentPosition.accuracy||8));
  if(!currentPositionCircle){currentPositionCircle=L.circle(latlng,{radius,color:'#347fff',weight:1,fillColor:'#347fff',fillOpacity:.08,interactive:false}).addTo(currentLocationLayer);currentPositionMarker=L.circleMarker(latlng,{radius:6,color:'#fff',weight:2,fillColor:'#347fff',fillOpacity:1,interactive:false}).addTo(currentLocationLayer);}
  else{currentPositionCircle.setLatLng(latlng);currentPositionCircle.setRadius(radius);currentPositionMarker.setLatLng(latlng);}
  updateCoordinates();
}
function renderDraft(){draftVertexLayer.clearLayers();draftPoints.forEach((p,i)=>L.circleMarker([p.lat,p.lng],{radius:5,color:'#fff',weight:2,fillColor:'#8c75d5',fillOpacity:1,interactive:false}).addTo(draftVertexLayer));if(draftLine){draftLine.setLatLngs(draftPoints.map(p=>[p.lat,p.lng]));}else if(draftPoints.length>1){draftLine=L.polyline(draftPoints.map(p=>[p.lat,p.lng]),{color:'#b8a4ff',weight:4,dashArray:'8 7',lineCap:'round',lineJoin:'round'}).addTo(routeLayers);}renderRoutes();}
function refreshAll(){renderRoutes();renderPins();renderCurrentPosition();}

function nearestRoutePoint(position,maxScreenDistance=84){
  const target=map.latLngToContainerPoint([position.lat,position.lng]);let best=null;
  for(const route of routes){const pts=route.points||[];if(pts.length<2)continue;
    for(let i=0;i<pts.length-1;i++){
      const a=map.latLngToContainerPoint([pts[i].lat,pts[i].lng]);const b=map.latLngToContainerPoint([pts[i+1].lat,pts[i+1].lng]);
      const dx=b.x-a.x,dy=b.y-a.y,len=dx*dx+dy*dy;const t=len?Math.max(0,Math.min(1,((target.x-a.x)*dx+(target.y-a.y)*dy)/len)):0;
      const x=a.x+t*dx,y=a.y+t*dy,d=Math.hypot(target.x-x,target.y-y);
      if(!best||d<best.distance)best={distance:d,point:map.containerPointToLatLng(L.point(x,y)),route};
    }
  }
  return best&&best.distance<=maxScreenDistance?best:null;
}
function onMapClick(event){
  const pos={lat:event.latlng.lat,lng:event.latlng.lng};
  if(movingPinId){const pin=pins.find(p=>p.id===movingPinId);if(pin){pin.lat=pos.lat;pin.lng=pos.lng;pin.routeId=null;pin.updatedAt=Date.now();dbPut('pins',pin).then(()=>{movingPinId=null;setMode('move');renderPins();openPinDetail(pin.id);toast('Точка перемещена');});}return;}
  if(mode==='draw'){draftPoints.push(pos);$('#drawCount').textContent=`${draftPoints.length} вершин · ${formatDistance(distanceOf({points:draftPoints}))}`;if(!draftLine)draftLine=L.polyline([],{color:'#b8a4ff',weight:4,dashArray:'8 7',lineCap:'round',lineJoin:'round'}).addTo(routeLayers);draftLine.setLatLngs(draftPoints.map(p=>[p.lat,p.lng]));L.circleMarker([pos.lat,pos.lng],{radius:5,color:'#fff',weight:2,fillColor:'#8c75d5',fillOpacity:1,interactive:false}).addTo(draftVertexLayer);return;}
  if(mode==='pin'){
    const nearest=nearestRoutePoint(pos);
    if(nearest){const snapped={lat:nearest.point.lat,lng:nearest.point.lng};toast(`Точка привязана к маршруту «${nearest.route.name||'Без названия'}»`);openPinForm(snapped,null,nearest.route.id);}
    else openPinForm(pos,null,null);
    return;
  }
  if(mode==='measure'){measurePoints.push(pos);renderMeasure();return;}
}
function clearDraft(){draftPoints=[];if(draftLine){routeLayers?.removeLayer(draftLine);draftLine=null;}draftVertexLayer?.clearLayers();$('#drawCount').textContent='Касайся карты, чтобы ставить вершины';}
function currentMeasureDistance(){return distanceOf({points:measurePoints});}
function approximateArea(points){if(points.length<3)return 0;const r=6378137,lat0=points.reduce((s,p)=>s+p.lat,0)/points.length*Math.PI/180;const xy=points.map(p=>({x:r*p.lng*Math.PI/180*Math.cos(lat0),y:r*p.lat*Math.PI/180}));let a=0;for(let i=0;i<xy.length;i++){const j=(i+1)%xy.length;a+=xy[i].x*xy[j].y-xy[j].x*xy[i].y;}return Math.abs(a/2);}
function renderMeasure(){measureLayer.clearLayers();if(measurePoints.length){measureLine=L.polyline(measurePoints.map(p=>[p.lat,p.lng]),{color:'#f6c56f',weight:4,dashArray:'6 6',lineCap:'round',lineJoin:'round'}).addTo(measureLayer);measurePoints.forEach(p=>L.circleMarker([p.lat,p.lng],{radius:5,color:'#fff',weight:2,fillColor:'#e4a948',fillOpacity:1,interactive:false}).addTo(measureLayer));}const d=currentMeasureDistance(),area=approximateArea(measurePoints);$('#measureCount').textContent=`${measurePoints.length} точек · ${formatDistance(d)}${area?` · площадь ≈ ${area>=10000?(area/10000).toFixed(2)+' га':Math.round(area)+' м²'}`:''}`;}
function clearMeasure(){measurePoints=[];measureLayer?.clearLayers();measureLine=null;$('#measureCount').textContent='Касайся карты, чтобы измерять расстояние';}
function setMode(next){
  if(next!=='move'&&next!==mode)movingPinId=null;
  if(editingRouteId&&next!=='move'){editingRouteId=null;$('#editToolbar').classList.add('hidden');}
  mode=next;$$('[data-mode]').forEach(b=>b.classList.toggle('active',b.dataset.mode===next));
  $('#drawToolbar').classList.toggle('hidden',next!=='draw');$('#measureToolbar').classList.toggle('hidden',next!=='measure');
  if(next!=='draw')clearDraft();if(next!=='measure')clearMeasure();
  if(next==='draw'){$('#drawStatus').textContent='Рисование маршрута';$('#drawCount').textContent='Тап — вершина · двигай карту отдельно';showMapHelp('Рисование линии','Касайся карты, чтобы ставить вершины. Перетаскивай карту, чтобы перемещать её.');map.doubleClickZoom.disable();}
  else if(next==='measure'){showMapHelp('Измерение расстояния','Отмечай точки — TRACE посчитает длину и площадь.');map.doubleClickZoom.enable();}
  else if(next==='pin'){showMapHelp('Добавление метки','Коснись места на карте. Если рядом проходит маршрут, точка привяжется к нему.');map.doubleClickZoom.enable();}
  else{ $('#mapHelp').classList.add('hidden');map.doubleClickZoom.enable();}
}

$$('[data-mode]').forEach(b=>b.addEventListener('click',()=>setMode(b.dataset.mode)));
$('#dismissHelp').addEventListener('click',()=>{localStorage.setItem('trace-map-help-dismissed-v1','1');clearTimeout(mapHelpTimer);$('#mapHelp').classList.add('hidden');});
$('#undoDraw').addEventListener('click',()=>{if(!draftPoints.length)return;draftPoints.pop();if(draftLine)draftLine.setLatLngs(draftPoints.map(p=>[p.lat,p.lng]));draftVertexLayer.clearLayers();draftPoints.forEach(p=>L.circleMarker([p.lat,p.lng],{radius:5,color:'#fff',weight:2,fillColor:'#8c75d5',fillOpacity:1,interactive:false}).addTo(draftVertexLayer));$('#drawCount').textContent=`Вершин: ${draftPoints.length} · последнее действие отменено`;});
$('#cancelDraw').addEventListener('click',()=>{clearDraft();setMode('move');toast('Черновик линии отменён');});
$('#finishDraw').addEventListener('click',()=>{if(draftPoints.length<2){toast('Для маршрута нужны хотя бы две вершины');return;}openRouteForm();});
$('#undoMeasure').addEventListener('click',()=>{measurePoints.pop();renderMeasure();});
$('#clearMeasure').addEventListener('click',clearMeasure);
$('#finishMeasure').addEventListener('click',()=>{const d=currentMeasureDistance(),a=approximateArea(measurePoints);toast(`Измерено: ${formatDistance(d)}${a?` · площадь ≈ ${a>=10000?(a/10000).toFixed(2)+' га':Math.round(a)+' м²'}`:''}`);setMode('move');});
$('#finishEdit').addEventListener('click',()=>{editingRouteId=null;$('#editToolbar').classList.add('hidden');refreshAll();toast('Редактирование завершено');});

function showPanel(html){$('#panelContent').innerHTML=html;$('#panel').classList.remove('hidden');}
function closePanel(){$('#panel').classList.add('hidden');}
$('#panelScrim').addEventListener('click',closePanel);
function openLibrary(tab='routes'){
 const routeHtml=routes.slice().sort((a,b)=>(b.updatedAt||b.createdAt)-(a.updatedAt||a.createdAt)).map(r=>`<button class="list-item" data-route="${r.id}"><span class="list-icon">⌁</span><span class="list-copy"><strong>${escapeHTML(r.name)}</strong><span>${formatDate(r.createdAt)} · ${r.points?.length||0} точек · ${formatDistance(distanceOf(r))}</span></span><span class="list-arrow">›</span></button>`).join('');
 const pinHtml=pins.slice().sort((a,b)=>(b.updatedAt||b.createdAt)-(a.updatedAt||a.createdAt)).map(p=>`<button class="list-item" data-pin="${p.id}"><span class="list-icon">${escapeHTML(p.emoji||'📍')}</span><span class="list-copy"><strong>${escapeHTML(p.name)}</strong><span>${p.photos?.length||0} фото · ${p.lat.toFixed(4)}, ${p.lng.toFixed(4)}</span></span><span class="list-arrow">›</span></button>`).join('');
 const viewHtml=savedViews.map(v=>`<div class="saved-view-row"><button class="list-item" data-view="${v.id}"><span class="list-icon">⌖</span><span class="list-copy"><strong>${escapeHTML(v.name)}</strong><span>${formatDate(v.createdAt)} · масштаб ${Number(v.zoom).toFixed(1)}× · поворот ${Math.round(v.bearing||0)}° · ${v.layer==='hybrid'?'гибрид':v.layer==='satellite'?'спутник':'карта'}</span></span><span class="list-arrow">›</span></button><button class="remove-view" data-remove-view="${v.id}" title="Удалить вид">×</button></div>`).join('');
 showPanel(`<div class="panel-title-row"><div><div class="eyebrow">ЛОКАЛЬНЫЙ АРХИВ</div><h2>Мои данные</h2></div><button class="icon-button" data-close>×</button></div><div class="mode-tabs library-tabs"><button class="mode-tab ${tab==='routes'?'active':''}" data-tab="routes">Маршруты · ${routes.length}</button><button class="mode-tab ${tab==='pins'?'active':''}" data-tab="pins">Точки · ${pins.length}</button><button class="mode-tab ${tab==='views'?'active':''}" data-tab="views">Виды · ${savedViews.length}</button></div><div class="item-list">${tab==='routes'?(routeHtml||'<p class="muted">Маршрутов пока нет. Запиши GPS или нарисуй линию.</p>'):tab==='pins'?(pinHtml||'<p class="muted">Точек пока нет. Включи режим «Точка» и коснись карты.</p>'):(viewHtml||'<p class="muted">Сохрани текущий вид кнопкой ☆ над картой. Будут запомнены центр, масштаб, поворот и слой.</p>')}</div><div class="panel-actions"><button class="action-button" id="backupExport">Экспорт архива JSON</button><button class="action-button" id="backupImport">Импорт архива</button><input id="backupFile" type="file" accept="application/json,.json" hidden></div><p class="muted">Данные хранятся на этом устройстве. Периодически экспортируй резервную копию JSON с фотографиями.</p>`);
 $('[data-close]')?.addEventListener('click',closePanel);$$('[data-tab]').forEach(b=>b.addEventListener('click',()=>openLibrary(b.dataset.tab)));$$('[data-route]').forEach(b=>b.addEventListener('click',()=>openRouteDetail(b.dataset.route)));$$('[data-pin]').forEach(b=>b.addEventListener('click',()=>openPinDetail(b.dataset.pin)));
 $$('[data-view]').forEach(b=>b.addEventListener('click',()=>openSavedView(b.dataset.view)));
 $$('[data-remove-view]').forEach(b=>b.addEventListener('click',()=>{savedViews=savedViews.filter(v=>v.id!==b.dataset.removeView);persistViews();openLibrary('views');}));
 $('#backupExport').addEventListener('click',exportBackup);$('#backupImport').addEventListener('click',()=>$('#backupFile').click());$('#backupFile').addEventListener('change',importBackup);
}
$('#myDataButton')?.addEventListener('click',()=>openLibrary('pins'));
function openRouteDetail(routeId){const r=routes.find(x=>x.id===routeId);if(!r)return;const isActive=r.id===activeRouteId;showPanel(`<div class="panel-title-row"><div><div class="eyebrow">${r.type==='gps'?'GPS-ТРЕК':'РУЧНАЯ ЛИНИЯ'}</div><h2>${escapeHTML(r.name)}</h2></div><button class="icon-button" data-close>×</button></div><div class="meta-grid"><div class="meta-box"><span>ДЛИНА</span><strong>${formatDistance(distanceOf(r))}</strong></div><div class="meta-box"><span>ВЕРШИНЫ</span><strong>${r.points.length}</strong></div><div class="meta-box"><span>ДАТА</span><strong>${formatDate(r.createdAt)}</strong></div><div class="meta-box"><span>ВРЕМЯ</span><strong>${formatDuration(r.startedAt||r.createdAt,r.endedAt||r.updatedAt||r.createdAt)}</strong></div></div><div class="panel-actions"><button class="action-button primary" id="showRoute">На карте</button>${r.type==='gps'&&r.status==='paused'?'<button class="action-button primary" id="resumeRoute">Продолжить GPS</button>':''}<button class="action-button" id="editRoute">Редактировать вершины</button><button class="action-button" id="renameRoute">Название и цвет</button><button class="action-button" id="exportGPX">Экспорт GPX</button>${!isActive?'<button class="action-button danger" id="deleteRoute">Удалить маршрут</button>':''}</div><p class="muted">В режиме редактирования перетаскивай круглые маркеры вершин. Изменения автоматически сохраняются.</p>`);
 $('[data-close]')?.addEventListener('click',closePanel);$('#showRoute').addEventListener('click',()=>{fitRoute(r);closePanel();});$('#editRoute').addEventListener('click',()=>{editingRouteId=editingRouteId===r.id?null:r.id;$('#editToolbar').classList.toggle('hidden',!editingRouteId);closePanel();refreshAll();toast(editingRouteId?'Перетаскивай вершины маршрута':'Редактирование завершено');});if($('#resumeRoute'))$('#resumeRoute').addEventListener('click',()=>startGPS(r.id));$('#renameRoute').addEventListener('click',()=>openRouteForm(r));$('#exportGPX').addEventListener('click',()=>exportGPX(r));if($('#deleteRoute'))$('#deleteRoute').addEventListener('click',async()=>{if(!confirm('Удалить маршрут?'))return;await dbDelete('routes',r.id);routes=routes.filter(x=>x.id!==r.id);if(editingRouteId===r.id)editingRouteId=null;if(pendingResumeId===r.id)pendingResumeId=null;closePanel();refreshAll();toast('Маршрут удалён');});}
function fitRoute(r){if(!r.points?.length)return;const bounds=L.latLngBounds(r.points.map(p=>[p.lat,p.lng]));map.fitBounds(bounds,{padding:[42,42],maxZoom:17});}
function openRouteForm(existing=null){const color=existing?.color||COLORS[0];openModal(existing?'МАРШРУТ':'НОВАЯ ЛИНИЯ',existing?'Изменить маршрут':'Сохранить линию',`<div class="field"><label>Название маршрута</label><input id="routeName" maxlength="70" placeholder="Например, прогулка у реки" value="${escapeAttr(existing?.name||'')}" /></div><div class="field"><label>Цвет линии</label><div class="color-row" id="routeColors"></div></div><div class="form-footer"><button data-close-modal>Отмена</button><button class="save" id="saveRoute">Сохранить</button></div>`);
 let selected=color;$('#routeColors').innerHTML=COLORS.map(c=>`<button class="color-choice ${c===selected?'selected':''}" data-color="${c}"><span style="background:${c}"></span></button>`).join('');$$('[data-color]').forEach(b=>b.addEventListener('click',()=>{selected=b.dataset.color;$$('[data-color]').forEach(x=>x.classList.toggle('selected',x===b));}));$('#saveRoute').addEventListener('click',async()=>{const name=$('#routeName').value.trim()||'Без названия';if(existing){existing.name=name;existing.color=selected;existing.updatedAt=Date.now();await dbPut('routes',existing);closeModal();openRouteDetail(existing.id);refreshAll();}else{const r={id:uid(),name,type:'manual',status:'saved',color:selected,createdAt:Date.now(),updatedAt:Date.now(),points:draftPoints.map(p=>({...p,timestamp:Date.now()}))};routes.unshift(r);await dbPut('routes',r);clearDraft();setMode('move');closeModal();refreshAll();toast('Линия сохранена');openRouteDetail(r.id);}});}

function openPinForm(position,existing=null,attachedRouteId=existing?.routeId||null){let color=existing?.color||COLORS[0],emoji=existing?.emoji||'📍';openModal(existing?'РЕДАКТИРОВАНИЕ ТОЧКИ':'НОВОЕ МЕСТО',existing?.name||'Добавить точку',`<div class="form-grid"><div class="field full"><label>Название места</label><input id="pinName" maxlength="70" placeholder="Например, старый мост" value="${escapeAttr(existing?.name||'')}" /></div><div class="field full"><label>Описание / заметка</label><textarea id="pinNote" maxlength="1800" placeholder="Что здесь находится? Что важно запомнить?">${escapeHTML(existing?.note||'')}</textarea></div><div class="field full"><label>Значок</label><div class="emoji-row" id="pinEmojis"></div></div><div class="field full"><label>Цвет метки</label><div class="color-row" id="pinColors"></div></div><div class="field full"><label>Фотографии места</label><input id="pinFiles" type="file" accept="image/*" multiple /><div class="field-help">Добавляй снимки места из галереи. Фотографии сохраняются локально вместе с точкой, с датой добавления.</div>${existing?.photos?.length?`<div class="field-help">Уже прикреплено: ${existing.photos.length} фото.</div>`:''}</div><div class="field"><label>Широта</label><input id="pinLat" inputmode="decimal" value="${position.lat.toFixed(6)}" /></div><div class="field"><label>Долгота</label><input id="pinLng" inputmode="decimal" value="${position.lng.toFixed(6)}" /></div>${attachedRouteId?'<div class="field full"><div class="field-help">Точка будет привязана к ближайшей линии маршрута.</div></div>':''}</div><div class="form-footer"><button data-close-modal>Отмена</button><button class="save" id="savePin">${existing?'Сохранить':'Добавить точку'}</button></div>`);
 $('#pinEmojis').innerHTML=EMOJIS.map(e=>`<button class="emoji-choice ${e===emoji?'selected':''}" data-emoji="${e}">${e}</button>`).join('');$$('[data-emoji]').forEach(b=>b.addEventListener('click',()=>{emoji=b.dataset.emoji;$$('[data-emoji]').forEach(x=>x.classList.toggle('selected',x===b));}));
 $('#pinColors').innerHTML=COLORS.map(c=>`<button class="color-choice ${c===color?'selected':''}" data-color="${c}"><span style="background:${c}"></span></button>`).join('');$$('[data-color]').forEach(b=>b.addEventListener('click',()=>{color=b.dataset.color;$$('[data-color]').forEach(x=>x.classList.toggle('selected',x===b));}));
 $('#savePin').addEventListener('click',async()=>{const lat=Number($('#pinLat').value.replace(',','.')),lng=Number($('#pinLng').value.replace(',','.'));if(!Number.isFinite(lat)||!Number.isFinite(lng)||Math.abs(lat)>90||Math.abs(lng)>180){toast('Проверь координаты');return;}const photoFiles=[...($('#pinFiles').files||[])];const photoItems=[];for(const file of photoFiles){if(!file.type.startsWith('image/'))continue;try{photoItems.push({id:uid(),blob:await compressImage(file),name:file.name,createdAt:Date.now()});}catch{photoItems.push({id:uid(),blob:file,name:file.name,createdAt:Date.now()});}}
   const pin=existing||{id:uid(),createdAt:Date.now(),photos:[]};Object.assign(pin,{name:$('#pinName').value.trim()||'Без названия',note:$('#pinNote').value.trim(),emoji,color,lat,lng,routeId:attachedRouteId||existing?.routeId||null,photos:[...(pin.photos||[]),...photoItems],updatedAt:Date.now()});if(existing)pins=pins.map(x=>x.id===pin.id?pin:x);else pins.unshift(pin);await dbPut('pins',pin);closeModal();refreshAll();toast(existing?'Точка обновлена':'Точка добавлена');openPinDetail(pin.id);});}
function openPinDetail(pinId){const p=pins.find(x=>x.id===pinId);if(!p)return;const photos=p.photos?.length?`<div class="photo-strip">${p.photos.map((ph,i)=>`<div class="photo-item"><img class="photo-thumb" data-photo="${i}" src="${URL.createObjectURL(ph.blob)}" alt="Фото ${i+1}" /><span>${formatDate(ph.createdAt)}</span></div>`).join('')}</div>`:'<div class="empty-photos">Фотографии пока не добавлены</div>';
 showPanel(`<div class="panel-title-row"><div><div class="eyebrow">МЕТКА НА КАРТЕ</div><h2>${escapeHTML(p.emoji||'📍')} ${escapeHTML(p.name)}</h2></div><button class="icon-button" data-close>×</button></div>${photos}<div class="detail-description">${p.note?escapeHTML(p.note):'<span class="muted">Нет описания. Добавь заметку, чтобы запомнить это место.</span>'}</div><div class="meta-grid"><div class="meta-box"><span>ШИРОТА</span><strong>${p.lat.toFixed(6)}</strong></div><div class="meta-box"><span>ДОЛГОТА</span><strong>${p.lng.toFixed(6)}</strong></div><div class="meta-box"><span>ДОБАВЛЕНО</span><strong>${formatDate(p.createdAt)}</strong></div><div class="meta-box"><span>ФОТО</span><strong>${p.photos?.length||0}</strong></div></div><div class="panel-actions"><button class="action-button primary" id="focusPin">Показать на карте</button><button class="action-button" id="editPin">Изменить</button><button class="action-button" id="movePin">Переместить</button><button class="action-button" id="addPhoto">Добавить фото</button><button class="action-button" id="copyCoords">Копировать координаты</button><button class="action-button danger" id="deletePin">Удалить точку</button><input id="extraPhotos" type="file" accept="image/*" multiple hidden /></div><p class="muted">Сравнивай свои фотографии при повторном посещении: каждый снимок привязан к этой точке и хранит дату добавления.</p>`);
 $('[data-close]')?.addEventListener('click',closePanel);$$('[data-photo]').forEach(img=>img.addEventListener('click',()=>showPhoto(p.photos[Number(img.dataset.photo)])));$('#focusPin').addEventListener('click',()=>{map.flyTo([p.lat,p.lng],Math.max(map.getZoom(),17));closePanel();});$('#editPin').addEventListener('click',()=>openPinForm({lat:p.lat,lng:p.lng},p));$('#movePin').addEventListener('click',()=>{movingPinId=p.id;setMode('move');closePanel();showMapHelp('Перемещение точки','Коснись нового места на карте, чтобы перенести сюда метку.');toast('Коснись нового места на карте');});$('#addPhoto').addEventListener('click',()=>$('#extraPhotos').click());$('#extraPhotos').addEventListener('change',async e=>{for(const file of [...e.target.files]){let blob=file;try{blob=await compressImage(file);}catch{}p.photos.push({id:uid(),blob,name:file.name,createdAt:Date.now()});}p.updatedAt=Date.now();await dbPut('pins',p);openPinDetail(p.id);});$('#copyCoords').addEventListener('click',async()=>{try{await navigator.clipboard.writeText(`${p.lat}, ${p.lng}`);toast('Координаты скопированы');}catch{toast('Копирование недоступно в этом браузере');}});$('#deletePin').addEventListener('click',async()=>{if(!confirm('Удалить точку вместе с фотографиями?'))return;await dbDelete('pins',p.id);pins=pins.filter(x=>x.id!==p.id);closePanel();refreshAll();toast('Точка удалена');});}
function showPhoto(photo){const v=document.createElement('div');v.className='photo-viewer';const img=document.createElement('img');img.src=URL.createObjectURL(photo.blob);const close=document.createElement('button');close.textContent='×';close.onclick=()=>{URL.revokeObjectURL(img.src);v.remove();};v.onclick=e=>{if(e.target===v)close.click();};v.append(img,close);document.body.append(v);}
async function compressImage(file){if(!file.type.startsWith('image/'))return file;const source=URL.createObjectURL(file);try{const img=await new Promise((resolve,reject)=>{const el=new Image();el.onload=()=>resolve(el);el.onerror=reject;el.src=source;});const scale=Math.min(1,1600/Math.max(img.width,img.height));const canvas=document.createElement('canvas');canvas.width=Math.round(img.width*scale);canvas.height=Math.round(img.height*scale);canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);return await new Promise(resolve=>canvas.toBlob(b=>resolve(b||file),'image/jpeg',.84));}finally{URL.revokeObjectURL(source);}}

function openModal(eyebrow,title,html){$('#modalEyebrow').textContent=eyebrow;$('#modalTitle').textContent=title;$('#modalBody').innerHTML=html;$('#modal').classList.remove('hidden');$$('[data-close-modal]').forEach(b=>b.addEventListener('click',closeModal));}
function closeModal(){$('#modal').classList.add('hidden');}
$('#modal').addEventListener('click',e=>{if(e.target.dataset.closeModal!==undefined)closeModal();});
function download(blob,name){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),1200);}
function exportGPX(r){const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'}[c]));const points=(r.points||[]).map(p=>`<trkpt lat="${p.lat}" lon="${p.lng}">${p.altitude!=null?`<ele>${p.altitude}</ele>`:''}<time>${new Date(p.timestamp||r.createdAt).toISOString()}</time></trkpt>`).join('');const xml=`<?xml version="1.0" encoding="UTF-8"?><gpx version="1.1" creator="TRACE" xmlns="http://www.topografix.com/GPX/1/1"><trk><name>${esc(r.name)}</name><trkseg>${points}</trkseg></trk></gpx>`;download(new Blob([xml],{type:'application/gpx+xml'}),`${safeName(r.name)}.gpx`);toast('GPX подготовлен');}
function safeName(v){return String(v||'trace').replace(/[^a-z0-9а-яё_-]+/gi,'_').slice(0,45)||'trace';}
async function blobToDataURL(blob){return new Promise((resolve,reject)=>{const r=new FileReader();r.onload=()=>resolve(r.result);r.onerror=()=>reject(r.error);r.readAsDataURL(blob);});}
async function dataURLToBlob(data){return await (await fetch(data)).blob();}
async function exportBackup(){try{const out=[];for(const p of pins){const photos=[];for(const ph of p.photos||[])photos.push({...ph,blob:await blobToDataURL(ph.blob)});out.push({...p,photos});}const data={format:'TRACE_BACKUP',version:3,exportedAt:Date.now(),routes,pins:out,savedViews};download(new Blob([JSON.stringify(data)],{type:'application/json'}),`TRACE-backup-${new Date().toISOString().slice(0,10)}.json`);toast('Архив подготовлен');}catch(e){console.error(e);toast('Не удалось создать архив');}}
async function importBackup(e){const file=e.target.files?.[0];if(!file)return;try{const d=JSON.parse(await file.text());if(d.format!=='TRACE_BACKUP'||!Array.isArray(d.routes)||!Array.isArray(d.pins))throw new Error('Invalid format');for(const r of d.routes){if(r.status==='recording')r.status='paused';await dbPut('routes',r);}for(const p of d.pins){const photos=[];for(const ph of p.photos||[])photos.push({...ph,blob:typeof ph.blob==='string'?await dataURLToBlob(ph.blob):ph.blob});await dbPut('pins',{...p,photos});}if(Array.isArray(d.savedViews)){savedViews=d.savedViews;persistViews();}routes=await dbAll('routes');pins=await dbAll('pins');closePanel();refreshAll();toast('Архив импортирован');}catch(err){console.error(err);toast('Не удалось импортировать архив');}e.target.value='';}

async function requestWakeLock(){try{if('wakeLock'in navigator)wakeLock=await navigator.wakeLock.request('screen');}catch(e){console.warn('Wake lock:',e);}}
async function releaseWakeLock(){try{await wakeLock?.release();}catch{}wakeLock=null;}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&gpsWatchId!==null&&!wakeLock)requestWakeLock();});
function updateRecordUI(state=gpsState){
  const button=$('#recordButton');
  const label=$('#recordText');
  const icon=$('#recordIcon');
  const labels={idle:pendingResumeId?'Продолжить запись':'Начать запись',starting:'Подключаю GPS…',recording:'Остановить запись',stopping:'Сохраняю маршрут…'};
  button.dataset.state=state;
  button.classList.toggle('recording',state==='recording');
  button.classList.toggle('starting',state==='starting');
  button.classList.toggle('stopping',state==='stopping');
  button.disabled=state==='starting'||state==='stopping';
  button.setAttribute('aria-pressed',state==='recording'?'true':'false');
  button.setAttribute('aria-label',labels[state]||labels.idle);
  label.textContent=labels[state]||labels.idle;
  icon.classList.toggle('stop-icon',state==='recording'||state==='stopping');
}

function geolocationErrorText(error){
  if(error?.code===1)return 'Нет разрешения на геолокацию. В настройках iPhone разреши сайту dfvgbhjk.github.io доступ к местоположению.';
  if(error?.code===2)return 'iPhone пока не определил местоположение. Попробуй на открытом месте.';
  if(error?.code===3)return 'GPS отвечает слишком долго. Попробуй ещё раз.';
  return error?.message||'Не удалось получить геопозицию.';
}
async function pauseGpsAfterPermissionError(routeId,session){
  if(session!==gpsSession)return;
  gpsState='stopping';updateRecordUI();
  if(gpsWatchId!==null){navigator.geolocation.clearWatch(gpsWatchId);gpsWatchId=null;}
  await gpsQueue.catch(()=>{});
  const route=routes.find(x=>x.id===routeId);if(route){route.status='paused';route.updatedAt=Date.now();await dbPut('routes',route);}
  activeRouteId=null;pendingResumeId=routeId;gpsState='idle';await releaseWakeLock();status('Нужно разрешение GPS',false);updateRecordUI();refreshAll();
}
async function startGPS(resumeId=null){
  if(gpsStarting||gpsStopping||gpsState!=='idle')return;
  if(!navigator.geolocation){toast('Этот браузер не поддерживает геолокацию');return;}
  if(!window.isSecureContext){toast('Для GPS нужен защищённый адрес HTTPS');return;}
  gpsStarting=true;gpsState='starting';updateRecordUI();status('Подключение GPS…',false);
  let routeId=resumeId;
  try{
    if(routeId){
      const existing=routes.find(x=>x.id===routeId);
      if(!existing)routeId=null;
      else{existing.status='recording';existing.updatedAt=Date.now();await dbPut('routes',existing);}
    }
    if(!routeId){
      const route={id:uid(),name:`Прогулка ${new Date().toLocaleDateString('ru-RU')}`,type:'gps',status:'recording',color:'#9c84e8',createdAt:Date.now(),updatedAt:Date.now(),startedAt:Date.now(),points:[]};
      routes.unshift(route);routeId=route.id;await dbPut('routes',route);
    }
    activeRouteId=routeId;pendingResumeId=null;lastSavedAt=0;gpsQueue=Promise.resolve();const session=++gpsSession;
    await requestWakeLock();
    gpsWatchId=navigator.geolocation.watchPosition(position=>{
      gpsQueue=gpsQueue.then(async()=>{
        if(session!==gpsSession||gpsState!=='recording'||activeRouteId!==routeId)return;
        const c=position.coords;const point={lat:c.latitude,lng:c.longitude,accuracy:c.accuracy||0,altitude:c.altitude,timestamp:position.timestamp||Date.now()};
        currentPosition=point;renderCurrentPosition();
        const route=routes.find(x=>x.id===routeId);if(!route)return;
        if(point.accuracy>100){status(`GPS: точность ±${Math.round(point.accuracy)} м`,true);return;}
        const last=route.points[route.points.length-1];
        if(!last||metersBetween(last,point)>=3||Date.now()-lastSavedAt>=8000){route.points.push(point);route.updatedAt=Date.now();lastSavedAt=Date.now();await dbPut('routes',route);renderRoutes();}
        if(route.points.length===1){map.stop();map.setView([point.lat,point.lng],Math.max(map.getZoom(),16),{animate:false});}
        status(`Запись · ±${Math.round(point.accuracy)} м`,true);
      }).catch(error=>console.warn('TRACE GPS save:',error));
    },error=>{
      if(session!==gpsSession)return;
      toast(geolocationErrorText(error));
      if(error?.code===1)pauseGpsAfterPermissionError(routeId,session);
      else status(error?.code===2?'GPS пока не найден':'GPS ищет сигнал…',true);
    },{enableHighAccuracy:true,maximumAge:1500,timeout:30000});
    if(gpsWatchId===null||gpsWatchId===undefined)throw new Error('iPhone не запустил GPS-наблюдение');
    gpsState='recording';updateRecordUI();status('GPS: поиск спутников…',true);refreshAll();
  }catch(error){
    console.error('TRACE start GPS:',error);
    if(gpsWatchId!==null){navigator.geolocation.clearWatch(gpsWatchId);gpsWatchId=null;}
    const route=routes.find(x=>x.id===routeId);if(route){route.status='paused';route.updatedAt=Date.now();await dbPut('routes',route);pendingResumeId=route.id;}
    activeRouteId=null;gpsState='idle';await releaseWakeLock();updateRecordUI();status('GPS не запущен',false);toast(geolocationErrorText(error));refreshAll();
  }finally{gpsStarting=false;if(gpsState==='starting')gpsState='idle';updateRecordUI();}
}
async function stopGPS(){
  if(gpsStopping||gpsState!=='recording')return;
  gpsStopping=true;gpsState='stopping';updateRecordUI();status('Сохраняю маршрут…',false);
  if(gpsWatchId!==null){navigator.geolocation.clearWatch(gpsWatchId);gpsWatchId=null;}
  const routeId=activeRouteId;++gpsSession;
  try{await gpsQueue.catch(()=>{});const route=routes.find(x=>x.id===routeId);if(route){route.status=route.points?.length?'saved':'paused';route.endedAt=Date.now();route.updatedAt=Date.now();await dbPut('routes',route);if(!route.points?.length)pendingResumeId=route.id;}}
  catch(error){console.error('TRACE stop GPS:',error);toast('Не удалось записать последнее обновление. Проверь локальное хранилище.');}
  activeRouteId=null;gpsState='idle';gpsStopping=false;await releaseWakeLock();updateRecordUI();status('Маршрут сохранён',false);refreshAll();toast('Запись остановлена');
}
$('#recordButton').addEventListener('click',()=>{if(gpsState==='recording')stopGPS();else if(gpsState==='idle')startGPS(pendingResumeId);});
async function locateUser(){
  if(locateInFlight)return;
  if(!navigator.geolocation){toast('Геолокация недоступна в этом браузере');return;}
  if(!window.isSecureContext){toast('Открой TRACE по адресу HTTPS');return;}
  if(!map){toast('Карта ещё загружается. Попробуй через секунду.');return;}
  locateInFlight=true;const button=$('#locateButton');button.disabled=true;button.classList.add('busy');status('Определяю местоположение…',false);
  const finish=()=>{locateInFlight=false;button.disabled=false;button.classList.remove('busy');};
  const getPosition=options=>new Promise((resolve,reject)=>navigator.geolocation.getCurrentPosition(resolve,reject,options));
  try{
    let position;
    if(currentPosition&&currentPosition.timestamp&&Date.now()-currentPosition.timestamp<15000){position={coords:currentPosition};}
    else{
      try{position=await getPosition({enableHighAccuracy:true,maximumAge:15000,timeout:18000});}
      catch(error){if(error?.code===1)throw error;position=await getPosition({enableHighAccuracy:false,maximumAge:180000,timeout:15000});}
    }
    const c=position.coords;currentPosition={lat:c.latitude,lng:c.longitude,accuracy:c.accuracy||0,altitude:c.altitude,timestamp:position.timestamp||Date.now()};renderCurrentPosition();map.stop();map.setView([c.latitude,c.longitude],Math.max(map.getZoom(),16),{animate:true,duration:.5});status(`Местоположение · ±${Math.round(c.accuracy||0)} м`,false);
  }catch(error){status('Местоположение недоступно',false);toast(geolocationErrorText(error));}
  finally{finish();}
}
$('#locateButton').addEventListener('click',locateUser);
$('#fullMapButton').addEventListener('click',()=>{const app=$('#app');const expanded=app.classList.toggle('fullscreen-mode');$('#fullMapButton').innerHTML=expanded?'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6 18 18M18 6 6 18"/></svg>':'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 4H4v4M16 4h4v4M4 16v4h4M20 16v4h-4"/></svg>';$('#fullMapButton').setAttribute('aria-label',expanded?'Закрыть полноэкранный режим':'На весь экран');setTimeout(()=>map.invalidateSize({animate:false}),180);});


async function init(){
  restoreViews();try{searchCache=JSON.parse(localStorage.getItem('trace-photon-cache-v1')||'{}');}catch{searchCache={};}
  setupMap();status('TRACE готов',false);
  try{db=await dbOpen();routes=await dbAll('routes');pins=await dbAll('pins');for(const r of routes){if(r.status==='recording'){r.status='paused';r.updatedAt=Date.now();await dbPut('routes',r);}}refreshAll();const restored=routes.find(r=>r.status==='paused'&&r.type==='gps');if(restored)pendingResumeId=restored.id;}
  catch(e){console.error(e);toast('Не удалось открыть локальное хранилище браузера');}
  updateRecordUI();
  if('serviceWorker'in navigator&&location.protocol.startsWith('http'))navigator.serviceWorker.register('./sw.js?v=0.6').then(reg=>reg.update()).catch(e=>console.warn('SW registration:',e));
  if(!window.isSecureContext)toast('GPS доступен после публикации сайта по HTTPS');
}
init();
