/* My World · city administrative areas, local-first */
const $ = s => document.querySelector(s);
const STORAGE_KEY = 'my-world.city-areas.v2';
const LEGACY_KEY = 'my-world.v1';
const MAX_SCALE = 140;
let records = {}, archivedRecords = {}, customs = [], attachedBoundaries = {};
let countries = [], provinces = [], cities = [], places = [], cityAreas = [], aliases = {};
const extraCountries = new Map();
let labelCities = [], searchIndex = [];
let boundaryConfig={enabled:false},boundaryQueue=Promise.resolve();
const boundaryRequests=new Map();
let selected = null, tab = 'saved', focus = null, scale = 1, rotation = [-105, -20, 0];
let pendingPhotos = [], photoBusy = false, photoGeneration = 0;
let width = 1, height = 1, base = 1, legacyData = null, readError = false;
const typeNames = { country: '国家 / 地区', province: '省 / 州', city: '城市' };
const continents = [['世界',105,20,1],['亚洲',100,28,1.8],['欧洲',16,50,3.4],['非洲',20,0,1.9],['北美洲',-105,40,1.8],['南美洲',-60,-20,2],['大洋洲',140,-25,2.2]];
try {
  const stored = localStorage.getItem(STORAGE_KEY);
  if (stored) {
    const data = JSON.parse(stored);
    records = data.records || {}; archivedRecords = data.archivedRecords || {};
    customs = data.customs || []; attachedBoundaries = data.boundaries || {};
  } else {
    legacyData = { records: JSON.parse(localStorage.getItem(LEGACY_KEY) || '{}'), customs: JSON.parse(localStorage.getItem(LEGACY_KEY + '.custom') || '[]') };
  }
} catch { readError = true; $('#saveState').textContent = '存储读取失败，请导入备份'; }

const svg = d3.select('svg'), projection = d3.geoOrthographic().clipAngle(90), path = d3.geoPath(projection);
svg.html('<defs><radialGradient id="ocean" cx="35%" cy="27%" r="75%"><stop stop-color="#3a2d4d"/><stop offset=".7" stop-color="#241b36"/><stop offset="1" stop-color="#19182e"/></radialGradient><filter id="halo" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="10"/></filter></defs>');
const scene = svg.append('g').attr('class','globe-scene');
const halo = scene.append('circle').attr('fill','#f25bd0').attr('opacity',.15).attr('filter','url(#halo)');
scene.append('path').datum({type:'Sphere'}).attr('class','sphere');
scene.append('path').datum({type:'Sphere'}).attr('class','globe-rim');
scene.append('path').datum(d3.geoGraticule10()).attr('class','graticule');
const countryG = scene.append('g'), provinceG = scene.append('g'), areaG = scene.append('g'), cityG = scene.append('g');
let renderedScale = 1, zoomTarget = 1, zoomFrame = 0, zoomLastTime = 0, zoomInputTime = 0, renderFrame = 0;
function toast(message) {
  $('#toast').textContent = message; $('#toast').style.display = 'block';
  clearTimeout(toast.timer); toast.timer = setTimeout(() => $('#toast').style.display = 'none', 3200);
}
function persist() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version:2, records, customs, boundaries:attachedBoundaries, archivedRecords }));
    $('#saveState').textContent = '✓ 已保存在此浏览器'; return true;
  } catch {
    toast('浏览器未能保存，请立即导出备份'); $('#saveState').textContent = '保存失败 · 请导出备份'; return false;
  }
}
function countryOf(code) { return countries.find(c => c.code === code) || extraCountries.get(code); }
function safePhoto(url) { return !url || /^https?:\/\//i.test(url) || (url.length<=500000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(url)); }
function validDateRange(start,end) {return (!start||validDate(start))&&(!end||validDate(end))&&(!start||!end||start<=end);}
function validDate(value) {
  if(!/^\d{4}-\d{2}-\d{2}$/.test(value))return false;
  const d=new Date(value+'T00:00:00Z');return Number.isFinite(d.getTime())&&d.toISOString().slice(0,10)===value;
}
function escapeGeometryWinding(feature) {
  const f = JSON.parse(JSON.stringify(feature));
  if (d3.geoArea(f) > 2 * Math.PI) {
    const polygons = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates;
    for (const polygon of polygons) for (const ring of polygon) ring.reverse();
  }
  return f;
}
function normalise(data,type) {
  return data.features.map((f,i) => {
    const p = f.properties, code = type === 'country' ? p.ADM0_A3 : type === 'province' ? p.adm0_a3 : p.ADM0_A3;
    return { id:type+':'+(type==='country'?code:type==='province'?p.adm1_code:(p.NE_ID||i)), name:type==='province'?(p.name_zh||p.name):(p.NAME_ZH||p.NAME), en:type==='province'?p.name:p.NAME, code, type, point:type==='city'?f.geometry.coordinates:d3.geoCentroid(f), feature:f, continent:p.CONTINENT||'', parent:type==='province'?p.admin:type==='city'?p.ADM1NAME:'' };
  });
}
function canonicalCity(id) { return cities.find(c => c.id === (aliases[id] || id)); }
function recordValues() { return Object.values(records).filter(r => r.type === 'city' && canonicalCity(r.id)); }
function boundaryOf(city) { return attachedBoundaries[city.id] || city.area; }
function cityScale(city) {
  const area = boundaryOf(city);
  if (!area) return 15;
  const bounds = d3.geoBounds(area), lat = city.point[1] * Math.PI / 180;
  const span = Math.max((bounds[1][0]-bounds[0][0])*Math.cos(lat), bounds[1][1]-bounds[0][1], .2);
  return Math.max(5, Math.min(MAX_SCALE, 25/span));
}
function positionTooltip(e,text) {
  const rect = $('#map').getBoundingClientRect(); $('#tooltip').textContent = text;
  Object.assign($('#tooltip').style, {display:'block',left:Math.min(width-140,e.clientX-rect.left+12)+'px',top:e.clientY-rect.top+12+'px'});
}
function bindGeography(selection) {
  selection.on('click',(e,d) => { e.stopPropagation(); openPlace(d); })
    .on('mousemove',(e,d) => positionTooltip(e,d.name + (d.type === 'city' ? ' · 点击记录' : ' · 点击放大')))
    .on('mouseleave',() => $('#tooltip').style.display='none');
}
function refreshAreas() {
  cityAreas = cities.filter(c => boundaryOf(c));
  const nodes = areaG.selectAll('path').data(cityAreas,d=>d.id).join('path')
    .attr('class','city-area').attr('data-place-id',d=>d.id).attr('data-name',d=>d.name)
    .attr('role','button').attr('aria-label',d=>'记录'+d.name+'足迹')
    .on('keydown',(e,d) => {if (e.key==='Enter'||e.key===' ') { e.preventDefault();openPlace(d); }});
  bindGeography(nodes);
}
function render() {
  scene.attr('transform',null);renderedScale=scale;
  projection.rotate(rotation).scale(base*scale).translate([width*.54,height*.55]);
  svg.selectAll('.sphere,.globe-rim,.graticule').attr('d',path);
  halo.attr('cx',width*.54).attr('cy',height*.55).attr('r',base*scale+3);
  // Country and province layers never inherit city visit state.
  countryG.selectAll('path').attr('d',d=>path(d.feature));
  const center = projection.invert([width*.54,height*.55]);
  provinceG.selectAll('path').attr('display',d=>scale>=3&&d3.geoDistance(d.point,center)<1?'':'none').attr('d',d=>scale>=3?path(d.feature):null);
  areaG.selectAll('path').each(function(d) {
    const visible = (scale>=4.5 || !!records[d.id]) && d3.geoDistance(d.point,center)<1.48;
    d3.select(this).attr('display',visible?'':'none').attr('tabindex',visible?'0':null)
      .attr('d',visible?path(boundaryOf(d)):null).classed('visited',!!records[d.id]);
  });
  let visibleCities = labelCities.filter(d => {
    if (d3.geoDistance(d.point,center)>=1.48) return false;
    const visible = boundaryOf(d) ? scale>=5.5 : scale>=5 && (scale>=10 || d.feature?.properties?.SCALERANK<=3 || records[d.id]);
    if (!visible) return false;
    const p=projection(d.point); return p && p[0]>10 && p[0]<width-10 && p[1]>10 && p[1]<height-10;
  });
  // Keep labels sparse; all region polygons remain available for clicking.
  const occupied=[];
  visibleCities=visibleCities.sort((a,b)=>Number(!!records[b.id])-Number(!!records[a.id])).filter(d=>{
    const p=projection(d.point), box=[p[0],p[1],Math.max(42,d.name.length*10)];
    if(occupied.some(v=>Math.abs(v[1]-box[1])<17 && Math.abs(v[0]-box[0])<(v[2]+box[2])/2))return false;
    occupied.push(box);return true;
  });
  const labels=cityG.selectAll('g').data(visibleCities,d=>d.id).join(enter=>{
    const group=enter.append('g').attr('class','city-marker-group').on('click',(e,d)=>{e.stopPropagation();openPlace(d)});
    group.append('circle').attr('class','city-dot');group.append('text').attr('class','city-label').attr('x',7).attr('y',4);return group;
  });
  labels.attr('transform',d=>'translate('+projection(d.point)+')');
  labels.select('circle').attr('r',2.2); // Neutral locator, never a substitute for area highlighting.
  labels.select('text').text(d=>d.name);
  updateLevel();
}
function updateLevel() {
  $('.map-area').classList.toggle('zoomed',scale>2.5);
  $('#level').textContent=(scale<1.6?'世界':scale<3?'大洲':scale<4.5?'国家 / 省州':'市级区域')+' · 拖动旋转 / 滚轮缩放';
}
function resize() {
  const rect=$('#map').getBoundingClientRect();width=rect.width;height=rect.height;base=Math.min(width*.39,height*.37);
  svg.attr('viewBox',`0 0 ${width} ${height}`);render();
}
let dragStart, cameraAnimation;
function scheduleRender() {if(!renderFrame)renderFrame=requestAnimationFrame(()=>{renderFrame=0;render()});}
function stopZoom() {
  if(zoomFrame)cancelAnimationFrame(zoomFrame);
  zoomFrame=0;zoomTarget=scale;scene.attr('transform',null);
}
function wheelPixels(e) {return e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?height:1);}
function animateZoom(now) {
  const dt=Math.min(40,now-zoomLastTime||16);zoomLastTime=now;
  const gap=Math.log(zoomTarget/scale);
  scale*=Math.exp(gap*(1-Math.exp(-dt/65)));
  const ratio=scale/renderedScale,cx=width*.54,cy=height*.55;
  // Reuse projected paths while scrolling; rebuild precise geometry only at rest.
  scene.attr('transform',`translate(${cx},${cy}) scale(${ratio}) translate(${-cx},${-cy})`);
  updateLevel();
  if(Math.abs(gap)<.0007&&now-zoomInputTime>100){scale=zoomTarget;zoomFrame=0;render();return;}
  zoomFrame=requestAnimationFrame(animateZoom);
}
function zoomTo(target) {
  if(cameraAnimation)cameraAnimation.interrupt();
  zoomTarget=Math.max(.8,Math.min(MAX_SCALE,target));zoomInputTime=performance.now();
  $('#tooltip').style.display='none';
  if(matchMedia('(prefers-reduced-motion: reduce)').matches){const next=zoomTarget;stopZoom();scale=next;render();return;}
  if(!zoomFrame){zoomLastTime=0;zoomFrame=requestAnimationFrame(animateZoom);}
}
svg.call(d3.drag().filter(e=>!e.touches&&!e.button).on('start',e=>{ if(cameraAnimation)cameraAnimation.interrupt();stopZoom();dragStart={x:e.x,y:e.y,r:[...rotation]};$('#tooltip').style.display='none'; })
  .on('drag',e=>{rotation=[dragStart.r[0]+(e.x-dragStart.x)*.22/Math.sqrt(scale),Math.max(-85,Math.min(85,dragStart.r[1]-(e.y-dragStart.y)*.22/Math.sqrt(scale))),0];scheduleRender()})
  .on('end',scheduleRender));
svg.on('wheel',e=>{e.preventDefault();const delta=Math.max(-500,Math.min(500,wheelPixels(e)));zoomTo((zoomFrame?zoomTarget:scale)*Math.exp(-delta*(e.ctrlKey ? .006 : .0015)))},{passive:false});
let touchGesture=null;
function beginTouch(touches) {
  if(!touches.length){touchGesture=null;return;}
  if(cameraAnimation)cameraAnimation.interrupt();stopZoom();
  touchGesture=touches.length>=2?{mode:'pinch',distance:Math.hypot(touches[0].clientX-touches[1].clientX,touches[0].clientY-touches[1].clientY),scale}
    :{mode:'rotate',x:touches[0].clientX,y:touches[0].clientY,r:[...rotation]};
}
svg.on('touchstart.map',e=>beginTouch(e.touches),{passive:true})
  .on('touchmove.map',e=>{
    e.preventDefault();if(!touchGesture)return;
    if(e.touches.length>=2){
      if(touchGesture.mode!=='pinch')beginTouch(e.touches);
      const distance=Math.hypot(e.touches[0].clientX-e.touches[1].clientX,e.touches[0].clientY-e.touches[1].clientY);
      if(touchGesture.distance>0)zoomTo(touchGesture.scale*distance/touchGesture.distance);
    } else if(e.touches.length===1){
      if(touchGesture.mode!=='rotate')beginTouch(e.touches);
      rotation=[touchGesture.r[0]+(e.touches[0].clientX-touchGesture.x)*.22/Math.sqrt(scale),Math.max(-85,Math.min(85,touchGesture.r[1]-(e.touches[0].clientY-touchGesture.y)*.22/Math.sqrt(scale))),0];scheduleRender();
    }
  },{passive:false})
  .on('touchend.map touchcancel.map',e=>{if(!e.touches.length){touchGesture=null;scheduleRender();}else beginTouch(e.touches);});
function fly(point,k) {
  stopZoom();
  if(cameraAnimation)cameraAnimation.interrupt();
  const start=[...rotation],s=scale,target=[-point[0],-point[1],0];target[0]=start[0]+((target[0]-start[0]+540)%360-180);
  cameraAnimation=d3.select({});cameraAnimation.transition().duration(matchMedia('(prefers-reduced-motion: reduce)').matches?0:750)
    .tween('camera',()=>t=>{const u=d3.easeCubicInOut(t);rotation=start.map((v,i)=>v+(target[i]-v)*u);scale=s+(k-s)*u;render()});
}
function navigateTo(d) {
  focus=d;tab='explore';$('#search').value='';syncTabs();renderList();
  $('#mapBreadcrumb').textContent='世界 › '+(d.type==='country'?d.name:(countryOf(d.code)?.name||d.code)+' › '+d.name)+' · 选择一座城市';
  fly(d.point,d.type==='province'?5.5:Math.min(6,Math.max(2.8,40/Math.sqrt(d3.geoArea(d.feature)*3282))));
}
function openPlace(d) {
  if(d.type!=='city'){navigateTo(d);return;}
  selected=d;const r=records[d.id]||{};
  if(!labelCities.includes(d))labelCities.push(d);
  $('#detailName').textContent=d.name;$('#detailType').textContent=(d.areaType||'城市')+' / '+d.en;
  $('#detailParent').textContent=(countryOf(d.code)?.name||d.code)+(d.parent?' · '+d.parent:'');
  $('#mapBreadcrumb').textContent='世界 › '+(countryOf(d.code)?.name||d.code)+(d.parent?' › '+d.parent:'')+' › '+d.name;
  $('#startDate').value=r.startDate||r.date||'';$('#endDate').value=r.endDate||'';$('#note').value=r.note||'';
  $('#startDate').oninput=()=>$('#endDate').min=$('#startDate').value;$('#endDate').min=$('#startDate').value;
  photoGeneration++;photoBusy=false;pendingPhotos=WorldPhotos.read(r,safePhoto);$('#photoFile').value='';closePhotoViewer();refreshPhoto();
  $('#remove').hidden=!records[d.id];$('#save').disabled=false;$('#save').textContent=records[d.id]?'保存回忆 ✧':'点亮并保存 ✧';$('#detail').showModal();fly(d.point,cityScale(d));
  if(!boundaryOf(d))ensureCityBoundary(d);
}
function osmNameKey(name) {return searchKey(name).replace(/^(cityof|municipalityof)/,'').replace(/(citymunicipality|municipality|metropolitancity|city)$/,'').replace(/市$/,'');}
function verifiedOsmArea(city,result) {
  const iso=extraCountries.get(city.code)?.iso2?.toLowerCase();
  if(!iso||result.address?.country_code!==iso||!['city','town','municipality'].includes(result.addresstype)
    ||result.category!=='boundary'||result.type!=='administrative'||!['relation','way'].includes(result.osm_type))return null;
  const expected=[city.name,city.en,...(city.aliases||[])].map(osmNameKey).filter(Boolean);
  const actual=[result.name,...Object.values(result.namedetails||{})].filter(v=>typeof v==='string').map(osmNameKey);
  if(!actual.some(name=>expected.includes(name)))return null;
  try {
    const area=validateArea(result.geojson);
    if(!d3.geoContains(area,city.point))return null;
    area.properties={source:'OpenStreetMap',license:'ODbL-1.0',osmType:result.osm_type,osmId:result.osm_id,name:result.name,adminLevel:result.extratags?.admin_level||'',retrievedAt:new Date().toISOString().slice(0,10)};
    return area;
  }catch{return null;}
}
function applyBundledBoundaries(data) {
  let count=0;
  for(const item of data.items||[]){
    const country=[...extraCountries.values()].find(c=>c.iso2.toLowerCase()===item.iso2);
    if(!country)continue;
    const key=osmNameKey(item.query);
    const matches=cities.filter(c=>c.code===country.code&&[c.name,c.en,...(c.aliases||[])].some(n=>osmNameKey(n)===key));
    for(const city of matches){const area=verifiedOsmArea(city,item.result);if(area&&!boundaryOf(city)){city.area=area;count++;}}
  }
  return count;
}
function ensureCityBoundary(city) {
  if(boundaryOf(city)||!boundaryConfig.enabled)return Promise.resolve(boundaryOf(city));
  if(boundaryRequests.has(city.id))return boundaryRequests.get(city.id);
  const run=async()=>{
    const iso=extraCountries.get(city.code)?.iso2;if(!iso)return null;
    const task=async()=>{
      let last=0;try{last=Number(localStorage.getItem('my-world.boundary-last-request'))||0;}catch{}
      const delay=Math.max(0,last+1200-Date.now());if(delay)await new Promise(r=>setTimeout(r,delay));
      try{localStorage.setItem('my-world.boundary-last-request',String(Date.now()));}catch{}
      const url=new URL(boundaryConfig.searchUrl);
      Object.entries({city:city.en,countrycodes:iso.toLowerCase(),format:'jsonv2',polygon_geojson:1,polygon_threshold:.002,addressdetails:1,extratags:1,namedetails:1,limit:4,'accept-language':'en'}).forEach(([k,v])=>url.searchParams.set(k,v));
      const controller=new AbortController(),timeout=setTimeout(()=>controller.abort(),20000);
      try{
        const response=await fetch(url,{signal:controller.signal,referrerPolicy:'strict-origin-when-cross-origin'});if(!response.ok)return null;
        const results=await response.json();if(!Array.isArray(results))return null;
        for(const result of results){const area=verifiedOsmArea(city,result);if(area)return area;}
        return null;
      }finally{clearTimeout(timeout);}
    };
    try{
      const area=await (navigator.locks?navigator.locks.request('my-world-boundary-lookup',task):task());
      if(area){attachedBoundaries[city.id]=area;persist();refreshAreas();render();if(selected===city&&$('#detail').open)fly(city.point,cityScale(city));}
      return area;
    }catch{return null;}
  };
  const request=boundaryQueue.then(run,run);boundaryQueue=request.catch(()=>null);boundaryRequests.set(city.id,request);return request;
}
let viewingPhoto=0,photoReturnFocus=null;
function closePhotoViewer(){
  $('#photoViewer').hidden=true;
  if(photoReturnFocus&&photoReturnFocus.isConnected)photoReturnFocus.focus();photoReturnFocus=null;
}
function showPhotoViewer(index){
  if(!pendingPhotos.length)return;
  viewingPhoto=(index+pendingPhotos.length)%pendingPhotos.length;
  if($('#photoViewer').hidden)photoReturnFocus=document.activeElement;
  $('#photoViewer').hidden=false;$('#viewerImage').src=pendingPhotos[viewingPhoto];
  $('#viewerCount').textContent=(viewingPhoto+1)+' / '+pendingPhotos.length;
  $('#viewerPrev').hidden=$('#viewerNext').hidden=pendingPhotos.length<2;
  $('#viewerClose').focus();
}
$('#viewerClose').onclick=closePhotoViewer;
$('#viewerPrev').onclick=()=>showPhotoViewer(viewingPhoto-1);
$('#viewerNext').onclick=()=>showPhotoViewer(viewingPhoto+1);
$('#photoViewer').addEventListener('keydown',e=>{
 if(e.key==='Escape'){e.preventDefault();e.stopPropagation();closePhotoViewer();}
 if(e.key==='ArrowLeft'){e.preventDefault();showPhotoViewer(viewingPhoto-1);}
 if(e.key==='ArrowRight'){e.preventDefault();showPhotoViewer(viewingPhoto+1);}
 if(e.key==='Tab'){
  const buttons=Array.from($('#photoViewer').querySelectorAll('button')).filter(b=>!b.hidden);
  const first=buttons[0],last=buttons[buttons.length-1];
  if(e.shiftKey&&document.activeElement===first){e.preventDefault();last.focus();}
  else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
 }
});
function refreshPhoto() {
  const grid=$('#photoGrid');while(grid.firstChild)grid.removeChild(grid.firstChild);
  pendingPhotos.forEach((photo,index)=>{
    const item=document.createElement('div');item.className='photo-item';
    const preview=document.createElement('button');preview.type='button';preview.className='photo-thumb';preview.setAttribute('aria-label','预览第'+(index+1)+'张照片');
    const image=document.createElement('img');image.src=photo;image.alt='旅行照片 '+(index+1);preview.appendChild(image);preview.onclick=()=>showPhotoViewer(index);
    const remove=document.createElement('button');remove.type='button';remove.className='photo-delete';remove.textContent='×';remove.disabled=photoBusy;remove.setAttribute('aria-label','删除第'+(index+1)+'张照片');
    remove.onclick=()=>{if(photoBusy)return;pendingPhotos=WorldPhotos.remove(pendingPhotos,index);closePhotoViewer();refreshPhoto();};
    item.append(preview,remove);grid.appendChild(item);
  });
  const full=pendingPhotos.length>=WorldPhotos.MAX;
  $('#photoFile').disabled=photoBusy||full;$('#photoUploadLabel').classList.toggle('is-disabled',photoBusy||full);
  $('#photoUploadText').textContent=full?'已添加 10 张':'添加旅行照片（最多 10 张）';
  $('#photoStatus').textContent=photoBusy?'正在整理照片…':pendingPhotos.length+' / 10 张 · 可分批添加，点击照片预览';
}
async function compressPhoto(file) {
  if(file.size>25e6)throw Error('请选一张 25 MB 以内的照片');
  if(!WorldPhotos.isImageFile(file))throw Error('请选择 JPG、PNG、WebP 或手机照片文件');
  const url=URL.createObjectURL(file),image=new Image();
  try {
    await new Promise((resolve,reject)=>{const timer=setTimeout(()=>{image.onload=null;image.onerror=null;reject(Error('照片读取超时，请换一张 JPG 或 PNG 后重试'));},15000);image.onload=()=>{clearTimeout(timer);resolve();};image.onerror=()=>{clearTimeout(timer);reject(Error('无法读取这张照片，请转换为 JPG 或 PNG 后重试'));};image.src=url;});
    const ratio=Math.min(1,1400/Math.max(image.naturalWidth,image.naturalHeight));
    const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(image.naturalWidth*ratio));canvas.height=Math.max(1,Math.round(image.naturalHeight*ratio));
    const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
    let result;for(const quality of [.82,.7,.55,.4]){result=canvas.toDataURL('image/jpeg',quality);if(result.length<=320000)break;}
    if(result.length>320000)throw Error('这张照片细节较多，请裁剪或换一张照片');
    return result;
  } finally {URL.revokeObjectURL(url);}
}
$('#photoFile').onchange=async e=>{
  const files=Array.from(e.target.files||[]);if(!files.length)return;
  const remaining=WorldPhotos.MAX-pendingPhotos.length;
  if(remaining<=0){toast('每座城市最多添加 10 张照片');e.target.value='';return;}
  const generation=++photoGeneration,chosen=files.slice(0,remaining);let added=0,failed=0,lastError='';
  photoBusy=true;$('#save').disabled=true;refreshPhoto();
  try {
    for(const file of chosen){
      if(generation!==photoGeneration)return;
      try{const photo=await compressPhoto(file);if(generation!==photoGeneration)return;pendingPhotos=WorldPhotos.add(pendingPhotos,[photo]);added++;refreshPhoto();}
      catch(error){failed++;lastError=error.message;}
    }
    if(generation===photoGeneration){
      const messages=[];
      if(files.length>remaining)messages.push('每座城市最多 10 张，本次只处理前 '+remaining+' 张');
      if(failed)messages.push(failed+' 张未能添加：'+lastError);
      if(messages.length)toast(messages.join('；'));
    }
  } finally {
    if(generation===photoGeneration){photoBusy=false;$('#save').disabled=false;refreshPhoto();e.target.value='';}
  }
};
$('#detailForm').onsubmit=e=>{
  e.preventDefault();if(!selected||selected.type!=='city')return;
  if(photoBusy)return;
  const startDate=$('#startDate').value,endDate=$('#endDate').value;
  if(!validDateRange(startDate,endDate)){toast('结束日期不能早于开始日期');return;}
  const old=records[selected.id];
  records[selected.id]={id:selected.id,code:selected.code,type:'city',name:selected.name,date:startDate,startDate,endDate,note:$('#note').value,photo:'',photos:pendingPhotos.slice()};
  if(!persist()){if(old)records[selected.id]=old;else delete records[selected.id];return;}
  $('#detail').close();update();toast('已保存 '+selected.name+' 的旅行回忆 ✧');
};
$('#remove').onclick=()=>{const old=records[selected.id];delete records[selected.id];if(!persist()){records[selected.id]=old;return;}$('#detail').close();update();toast('已取消这座城市的点亮')};
$('.close').onclick=()=>{photoGeneration++;photoBusy=false;closePhotoViewer();$('#detail').close();};
function update() {
  labelCities=cities.filter(d=>!d.searchOnly||records[d.id]||d===selected||d.population>=500000);
  const values=recordValues(), codes=new Set(values.map(r=>r.code));
  $('#countriesCount').textContent=codes.size;$('#citiesCount').textContent=values.length;
  $('#continentsCount').textContent=new Set([...codes].map(c=>countryOf(c)?.continent).filter(c=>c&&c!=='Antarctica')).size;
  $('#total').textContent=values.length;renderList();render();
}
function matchesFocus(city) {
  if(!focus)return true;if(focus.type==='country')return city.code===focus.code;
  if(focus.provinceCode)return city.provinceCode===focus.provinceCode;
  return city.code===focus.code && (city.parent===focus.en || city.parent===focus.name || d3.geoContains(focus.feature,city.point));
}
function searchKey(text) {
  return String(text||'').normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[đĐ]/g,'d').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu,'');
}
function mergeWorldCities(world) {
  const countryNames=new Intl.DisplayNames(['zh-Hans'],{type:'region'});
  for(const c of world.countries)extraCountries.set(c.code,{...c,name:countryNames.of(c.iso2)});
  for(const city of cities)city.aliases=[...(city.aliases||[]),...(world.aliases[city.id]||[])];
  for(const [id,name,en,cityAliases,code,lon,lat,population] of world.cities){
    cities.push({id:'city:GN:'+id,name:cityAliases.find(n=>/[\u3400-\u9fff]/.test(n))||name,en:name,aliases:[en,...cityAliases],code,type:'city',point:[lon,lat],parent:'',population,searchOnly:true});
  }
}
function rebuildSearchIndex() {
  searchIndex=places.map(d=>({place:d,names:[d.name,d.en,...(d.aliases||[])].map(searchKey).filter(Boolean),
    context:searchKey([countryOf(d.code)?.name,countryOf(d.code)?.en,d.parent,d.code==='CHN'?'中国 China':''].join(' '))}));
}
function searchPlaces(input) {
  const tokens=input.trim().split(/\s+/).map(searchKey).filter(Boolean),query=searchKey(input);
  if(!query)return [];
  return searchIndex.filter(r=>tokens.every(t=>r.names.some(n=>n.includes(t))||r.context.includes(t)))
    .map(r=>({d:r.place,rank:(r.names.includes(query)?100:r.names.some(n=>n.startsWith(query))?80:r.names.some(n=>n.includes(query))?60:0)+(r.place.type==='city'?5:0)}))
    .sort((a,b)=>b.rank-a.rank||(b.d.population||0)-(a.d.population||0)).map(r=>r.d);
}
function renderList() {
  const query=$('#search').value.trim().toLowerCase(), list=$('#list');list.replaceChildren();
  let rows;
  if(query) {
    rows=searchPlaces(query);
  } else if(tab==='saved') rows=cities.filter(d=>records[d.id]);
  else rows=cities.filter(matchesFocus);
  if(focus && tab==='explore' && !query){
    const clear=document.createElement('button');clear.className='place';clear.textContent='← 全部城市 · 当前：'+focus.name;
    clear.onclick=()=>{focus=null;renderList()};list.append(clear);
  }
  if(!rows.length) {
    const empty=document.createElement('div');empty.className='empty';empty.innerHTML=query?'没有找到城市<br>试试英文名称，或添加自定义城市':'<b>✧</b>第一枚足迹，留给难忘的城市。<br>搜索城市，只点亮它的行政区域。';list.append(empty);
  }
  if(rows.length>80){const hint=document.createElement('div');hint.className='navigation-hint';hint.textContent='共 '+rows.length+' 个结果，先展示 80 个。输入城市名可快速找到。';list.append(hint);}
  rows.slice(0,80).forEach(d=>{
    const button=document.createElement('button');button.className='place';
    const icon=document.createElement('span');icon.className='icon'+(d.type!=='city'?' navigate':'');icon.textContent=d.type!=='city'?'↗':records[d.id]?'✧':'＋';
    const body=document.createElement('div'),title=document.createElement('strong'),sub=document.createElement('small');title.textContent=d.name;
    sub.textContent=d.type==='city'?[...new Set([countryOf(d.code)?.name||d.code,d.en!==d.name?d.en:'',d.parent].filter(Boolean))].join(' · '):(typeNames[d.type]+' · 点击探索');
    if(records[d.id]?.date){const r=records[d.id];sub.textContent+=' · '+r.date+(r.endDate?' — '+r.endDate:'');}
    body.append(title,sub);const arrow=document.createElement('span');arrow.className='arrow';arrow.textContent='↗';button.append(icon,body,arrow);button.onclick=()=>openPlace(d);list.append(button);
  });
  if(query){const add=document.createElement('button');add.className='place';add.textContent='＋ 找不到？添加自定义城市';add.onclick=customCity;list.append(add);}
}
function syncTabs(){document.querySelectorAll('[data-tab]').forEach(b=>b.classList.toggle('active',b.dataset.tab===tab));}
function customCity() {
  const name=prompt('城市名称',$('#search').value.trim());if(!name)return;
  const country=prompt('所属国家 / 地区（中文或英文名称）');
  const c=countries.find(d=>d.name===country||d.en.toLowerCase()===(country||'').toLowerCase()||(country==='中国'&&d.code==='CHN'));
  if(!c){toast('未匹配到国家，请输入地图中的中文或英文名称');return;}
  const input=prompt('城市经纬度：经度,纬度（例如大理：100.27,25.61）');if(!input)return;
  const pair=input.split(/[,，]/).map(Number);
  if(pair.length!==2||!pair.every(Number.isFinite)||Math.abs(pair[0])>180||Math.abs(pair[1])>90){toast('请输入有效经度和纬度');return;}
  const existing=cities.find(d=>d.code===c.code&&d.name===name.trim());if(existing){openPlace(existing);return;}
  const d={id:'city:custom:'+Date.now(),name:name.trim().slice(0,100),en:name.trim(),code:c.code,type:'city',point:pair,parent:'自定义城市',custom:true};
  customs.push(d);cities.push(d);places.push(d);rebuildSearchIndex();persist();openPlace(d);
}
function validateArea(value) {
  let feature=value;
  if(value?.type==='FeatureCollection'){if(value.features.length!==1)throw Error('请提供只包含该市的一个 Feature');feature=value.features[0];}
  if(feature?.type==='Polygon'||feature?.type==='MultiPolygon')feature={type:'Feature',properties:{},geometry:feature};
  if(feature?.type!=='Feature'||!['Polygon','MultiPolygon'].includes(feature.geometry?.type))throw Error('需要 Polygon 或 MultiPolygon 行政区边界');
  const polys=feature.geometry.type==='Polygon'?[feature.geometry.coordinates]:feature.geometry.coordinates;
  if(!Array.isArray(polys)||!polys.length)throw Error('边界为空');
  let count=0;
  for(const poly of polys){if(!Array.isArray(poly)||!poly.length)throw Error('多边形无效');for(const ring of poly){
    if(!Array.isArray(ring)||ring.length<4)throw Error('边界环无效');
    if(ring[0][0]!==ring.at(-1)[0]||ring[0][1]!==ring.at(-1)[1])throw Error('边界环必须闭合');
    for(const p of ring){if(!Array.isArray(p)||p.length<2||!p.slice(0,2).every(Number.isFinite)||Math.abs(p[0])>180||Math.abs(p[1])>90)throw Error('请提供经纬度坐标 GeoJSON');if(++count>100000)throw Error('边界过大，请简化后再导入');}
  }}
  const provenance={};
  if(feature.properties?.source==='OpenStreetMap'){
    for(const key of ['source','license','osmType','name','adminLevel','retrievedAt'])if(typeof feature.properties[key]==='string')provenance[key]=feature.properties[key].slice(0,160);
    if(Number.isSafeInteger(feature.properties.osmId)&&feature.properties.osmId>0)provenance.osmId=feature.properties.osmId;
  }
  feature=escapeGeometryWinding({type:'Feature',properties:provenance,geometry:feature.geometry});
  if(d3.geoArea(feature)<=0||d3.geoArea(feature)>.15)throw Error('区域过大，可能是省或国家，请使用市级边界');
  return feature;
}
$('#search').oninput=renderList;
document.querySelectorAll('[data-tab]').forEach(b=>b.onclick=()=>{tab=b.dataset.tab;$('#search').value='';syncTabs();renderList()});
$('#add').onclick=()=>{$('#search').focus();$('#search').scrollIntoView({behavior:'smooth',block:'center'});tab='explore';focus=null;syncTabs();renderList()};
$('#plus').onclick=()=>zoomTo((zoomFrame?zoomTarget:scale)*1.5);
$('#minus').onclick=()=>zoomTo((zoomFrame?zoomTarget:scale)/1.5);
$('#reset').onclick=()=>{focus=null;$('#mapBreadcrumb').textContent='世界 · 只点亮市级区域';fly([105,20],1)};
$('#export').onclick=()=>{
  const blob=new Blob([JSON.stringify({version:2,records,customs,boundaries:attachedBoundaries,archivedRecords},null,2)],{type:'application/json'}),a=document.createElement('a');
  a.href=URL.createObjectURL(blob);a.download='my-world-city-footprints.json';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),1000);
};
function validateCustom(d) {
  if(typeof d.id!=='string'||!d.id.startsWith('city:custom:')||d.type!=='city'||typeof d.name!=='string'||!Array.isArray(d.point)||d.point.length!==2||!d.point.every(Number.isFinite)||Math.abs(d.point[0])>180||Math.abs(d.point[1])>90||!countryOf(d.code))throw Error('自定义城市格式无效');
  // Construct a known shape instead of trusting geometry from a backup.
  return {id:d.id,name:d.name.slice(0,100),en:typeof d.en==='string'?d.en:d.name,code:d.code,type:'city',point:d.point,parent:'自定义城市',custom:true};
}
function migrateRecords(source, cityCollection=cities) {
  const active={},archived={};
  for(const [id,r] of Object.entries(source)) {
    if(!r||r.id!==id||!['country','province','city'].includes(r.type)||typeof r.note!=='string'||typeof r.date!=='string'||!WorldPhotos.valid(r,safePhoto))throw Error('旅行记录格式无效');
    const city=cityCollection.find(d=>d.id===(aliases[id]||id));
    if(r.type!=='city'||!city){archived[id]=r;continue;}
    if(city.code!==r.code && !(r.code==='TWN'&&city.code==='CHN'))throw Error('城市归属不匹配');
    if(active[city.id]){archived[id]=r;continue;}
    const startDate=r.startDate??r.date,endDate=r.endDate??'';
    if(typeof startDate!=='string'||typeof endDate!=='string'||!validDateRange(startDate,endDate))throw Error('旅行起止日期无效');
    active[city.id]={id:city.id,type:'city',code:city.code,name:city.name,date:startDate,startDate,endDate,note:r.note,photo:'',photos:WorldPhotos.read(r,safePhoto)};
  }
  return {active,archived};
}
$('#import').onclick=()=>$('#importFile').click();
$('#importFile').onchange=async e=>{
  const file=e.target.files[0];if(!file)return;
  try {
    if(file.size>12e6)throw Error('备份文件过大');const data=JSON.parse(await file.text());
    if(![1,2].includes(data.version)||!data.records||typeof data.records!=='object'||Array.isArray(data.records))throw Error('备份格式无效');
    const incomingCustoms=(data.customs||[]).map(validateCustom), allCities=[...cities,...incomingCustoms];
    const incomingAreas={};for(const [id,value] of Object.entries(data.boundaries||{})){
      const city=allCities.find(d=>d.id===id);if(!city)throw Error('找不到边界对应的城市');
      const area=validateArea(value);if(!d3.geoContains(area,city.point))throw Error('边界与城市坐标不匹配');incomingAreas[id]=area;
    }
    const migrated=migrateRecords(data.records,allCities);
    // Validate all contents before changing the current collection.
    for(const d of incomingCustoms)if(!cities.some(c=>c.id===d.id)){customs.push(d);cities.push(d);places.push(d);}
    records={...records,...migrated.active};archivedRecords={...archivedRecords,...(data.archivedRecords||{}),...migrated.archived};
    attachedBoundaries={...attachedBoundaries,...incomingAreas};rebuildSearchIndex();persist();refreshAreas();update();
    toast('城市足迹已合并导入'+(Object.keys(migrated.archived).length?'；旧省、国家记录已归档':''));
  } catch(error){toast('无法导入：'+error.message);}e.target.value='';
};
continents.forEach(([name,x,y,k])=>{
  const button=document.createElement('button');button.textContent=name;
  button.onclick=()=>{focus=null;fly([x,y],k);$('#regions').querySelectorAll('button').forEach(b=>b.classList.toggle('active',b===button));};$('#regions').append(button);
});
async function initialise() {
  const [countryData,provinceData,cityData,chinaAreas,chinaProvinces]=await Promise.all(['countries','provinces','cities','china-city-areas','china-provinces'].map(n=>d3.json('data/'+n+'.json')));
  countries=normalise(countryData,'country');
  provinces=normalise(provinceData,'province').filter(d=>d.code!=='CHN');
  const cnProvinces=chinaProvinces.features.filter(f=>f.properties.name).map(f=>({id:'province:CN:'+f.properties.adcode,name:f.properties.name,en:f.properties.name_en||'',type:'province',code:'CHN',provinceCode:f.properties.adcode,point:d3.geoCentroid(f),feature:f}));
  provinces.push(...cnProvinces);
  const oldCities=normalise(cityData,'city');
  const cnCities=chinaAreas.features.filter(f=>f.properties.name&&f.properties.name!=='台湾省').map(f=>{
    const p=f.properties;return {id:'city:CN:'+p.adcode,name:p.name,en:p.name_en||p.name,type:'city',code:'CHN',provinceCode:p.province_adcode,parent:p.province,point:d3.geoCentroid(f),area:f,areaType:p.city_type==='不统计'?'城市 / 市级区域':p.city_type,aliases:[],feature:{properties:{SCALERANK:0}}};
  });
  cities=[...cnCities];
  for(const city of oldCities){
    let canonical;
    if(city.code==='CHN')canonical=cnCities.find(d=>d.en.toLowerCase()===city.en.toLowerCase())||cnCities.find(d=>d3.geoContains(d.area,city.point));
    if(canonical){aliases[city.id]=canonical.id;canonical.aliases.push(city.name,city.en);}
    else cities.push(city);
  }
  // Keep all existing IDs, so adding a larger catalog cannot strand saved trips.
  const world=await d3.json('data/world-cities.json');
  mergeWorldCities(world);
  const [bundled,config]=await Promise.all([d3.json('data/overseas-city-areas.json').catch(()=>({items:[]})),d3.json('data/boundary-config.json').catch(()=>({enabled:false}))]);
  boundaryConfig=config;applyBundledBoundaries(bundled);
  customs=(legacyData?.customs||customs).map(validateCustom);
  for(const custom of customs)if(!cities.some(c=>c.id===custom.id))cities.push(custom);
  if(legacyData){const migrated=migrateRecords(legacyData.records);records=migrated.active;archivedRecords={...archivedRecords,...legacyData.records};if(Object.keys(legacyData.records).length)persist();}
  else {const migrated=migrateRecords(records);records=migrated.active;archivedRecords={...archivedRecords,...migrated.archived};}
  const checkedAreas={};for(const [id,value]of Object.entries(attachedBoundaries)){const city=canonicalCity(id);if(city){try{const area=validateArea(value);if(d3.geoContains(area,city.point))checkedAreas[city.id]=area;}catch{}}}attachedBoundaries=checkedAreas;
  places=[...cities,...countries,...provinces];
  rebuildSearchIndex();labelCities=cities.filter(d=>!d.searchOnly||records[d.id]||d.population>=500000);
  bindGeography(countryG.selectAll('path').data(countries).join('path').attr('class','country').attr('data-place-id',d=>d.id).attr('data-name',d=>d.name));
  bindGeography(provinceG.selectAll('path').data(provinces).join('path').attr('class','province').attr('data-place-id',d=>d.id).attr('data-name',d=>d.name));
  refreshAreas();$('#loading').remove();resize();update();window.addEventListener('resize',resize);
  if(legacyData&&Object.keys(legacyData.records).length)toast('旧城市足迹已保留；省、国家记录仅归档，不再染色');
  if(readError)toast('未能读取本地足迹，请导入备份');
}
initialise().catch(error=>{$('#loading').textContent='地图加载失败，请刷新或导入备份后重试';console.error(error)});
