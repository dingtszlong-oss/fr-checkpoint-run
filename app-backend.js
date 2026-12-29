// FR Checkpoint Run website backend integration.
// Uses Supabase publishable/anon key only. Never put service_role or DB password here.
(function(){
  const cfg = window.FR_CONFIG || {};
  window.frSupabase = (cfg.supabaseUrl && cfg.supabasePublishableKey && window.supabase)
    ? window.supabase.createClient(cfg.supabaseUrl, cfg.supabasePublishableKey)
    : null;
  window.frCurrentEvent = null;

  const phoneEmail = phone => String(phone||'').replace(/\D/g,'') + '@fr-checkpoint.local';
  const msg = (id,text)=>{ const el=document.getElementById(id); if(el) el.textContent=text; };
  const withTimeout=(promise,label)=>Promise.race([promise,new Promise((_,reject)=>setTimeout(()=>reject(new Error(label+'逾時，請檢查網絡後再試。')),20000))]);

  window.frSignInOrRegister = async function(){
    if(!window.frSupabase) return {demo:true};
    const phone=document.getElementById('phone').value.trim();
    const password=document.getElementById('password').value;
    if(!phone || password.length<6) throw new Error('請填電話號碼和最少 6 個字元密碼。');
    let {data,error}=await window.frSupabase.auth.signInWithPassword({email:phoneEmail(phone),password});
    if(error){
      const signUp=await window.frSupabase.auth.signUp({email:phoneEmail(phone),password});
      if(signUp.error) throw signUp.error;
      data=signUp.data;
      if(!data.session) throw new Error('帳戶已建立，但 Supabase 仍要求電郵確認；請主辦者在後台關閉 Confirm email 後再登入。');
    }
    const user=data.user || (await window.frSupabase.auth.getUser()).data.user;
    const profile={
      id:user.id,
      display_name:document.getElementById('name').value.trim()||'參加者',
      phone,
      emergency_name:document.getElementById('emName').value.trim()||'未填',
      emergency_phone:document.getElementById('emPhone').value.trim()||'未填'
    };
    const up=await window.frSupabase.from('profiles').upsert(profile);
    if(up.error) throw up.error;
    return {user};
  };

  window.frJoinEventBackend = async function(){
    if(!window.frSupabase) return false;
    const auth=await window.frSignInOrRegister();
    const code=document.getElementById('invite').value.trim();
    const {data:event,error}=await window.frSupabase.from('events').select('*').eq('invite_code',code).single();
    if(error) throw new Error('找不到這個邀請碼，或活動尚未開放申請。');
    window.frCurrentEvent=event;
    const {error:joinError}=await window.frSupabase.from('event_members').upsert({
      event_id:event.id,user_id:auth.user.id,role:'participant',approval_status:'pending'
    },{onConflict:'event_id,user_id',ignoreDuplicates:true});
    if(joinError) throw joinError;
    const {data:member}=await window.frSupabase.from('event_members').select('*').eq('event_id',event.id).eq('user_id',auth.user.id).single();
    if(member?.approval_status==='approved'){msg('joinMsg','已獲批准，正在載入檢查點。');await loadRaceData();showPage('race');}
    else msg('joinMsg','申請已送到後台，等待主辦者批准。批准後用同一邀請碼再次加入便可進入比賽。');
    return true;
  };

  window.loadHostReview = async function(){
    const pm=document.getElementById('pendingMembers'), pr=document.getElementById('pendingReviews');
    if(!window.frSupabase){ msg('hostMsg','後台尚未接上：缺少 Supabase publishable key。'); return; }
    const {data:{user}}=await window.frSupabase.auth.getUser();
    if(!user){ msg('hostMsg','請先用主辦者帳戶登入。'); return; }
    const {data:events,error}=await window.frSupabase.from('events').select('*').eq('host_id',user.id).order('created_at',{ascending:false}).limit(1);
    if(error || !events?.length){ msg('hostMsg','找不到主辦者活動。'); return; }
    const event=events[0]; window.frCurrentEvent=event;
    const {data:members}=await window.frSupabase.from('event_members').select('*,profiles(display_name,phone,emergency_name,emergency_phone)').eq('event_id',event.id).eq('approval_status','pending');
    pm.innerHTML=(members||[]).length ? members.map(m=>`<div class="cp"><div><strong>${m.profiles?.display_name||m.user_id}</strong><div class="muted">${m.profiles?.phone||''} · 緊急：${m.profiles?.emergency_name||''} ${m.profiles?.emergency_phone||''}</div></div><span><button onclick="reviewMember('${m.user_id}','approved')">批准</button> <button onclick="reviewMember('${m.user_id}','rejected')">拒絕</button></span></div>`).join('') : '<p class="muted">沒有待批准申請。</p>';
    const {data:reviews}=await window.frSupabase.from('checkpoint_completions').select('*,profiles(display_name),checkpoints(name)').eq('event_id',event.id).eq('review_status','pending_review');
    pr.innerHTML=(reviews||[]).length ? reviews.map(r=>`<div class="cp"><div><strong>${r.profiles?.display_name||r.user_id}</strong><div class="muted">${r.checkpoints?.name||''} · 距離 ${r.distance_meters==null?'沒有 GPS':Math.round(r.distance_meters)+' 米'}</div></div><span><button onclick="reviewCompletion('${r.id}','accepted')">接受</button> <button onclick="reviewCompletion('${r.id}','rejected')">拒絕</button></span></div>`).join('') : '<p class="muted">沒有待審核掃碼。</p>';
  };

  window.reviewMember=async function(userId,status){
    const {error}=await window.frSupabase.from('event_members').update({approval_status:status}).eq('event_id',window.frCurrentEvent.id).eq('user_id',userId);
    msg('hostMsg',error?error.message:'申請已'+(status==='approved'?'批准':'拒絕')+'。'); loadHostReview();
  };
  window.reviewCompletion=async function(id,status){
    const {error}=await window.frSupabase.from('checkpoint_completions').update({review_status:status}).eq('id',id);
    msg('hostMsg',error?error.message:'掃碼紀錄已'+(status==='accepted'?'接受':'拒絕')+'。'); loadHostReview();
  };
  window.hostAction=async function(action){
    if(!window.frSupabase || !window.frCurrentEvent){ msg('hostMsg','請先載入主辦者活動。'); return; }
    const e=window.frCurrentEvent; let patch={};
    if(action==='start'){
      const now=new Date(); const delay=now-new Date(e.scheduled_start_at);
      patch={status:'running',actual_start_at:now.toISOString(),actual_end_at:new Date(new Date(e.scheduled_end_at).getTime()+Math.max(0,delay)).toISOString()};
    }else if(action==='finish'){patch={status:'finished',actual_end_at:e.actual_end_at||new Date().toISOString()};}else{
      const end=new Date(e.actual_end_at||e.scheduled_end_at); end.setMinutes(end.getMinutes()+15);
      patch={actual_end_at:end.toISOString()};
    }
    const {data,error}=await window.frSupabase.from('events').update(patch).eq('id',e.id).select().single();
    if(!error) window.frCurrentEvent=data;
    msg('hostMsg',error?error.message:(action==='start'?'比賽已正式開始，結束時間已按延遲順延。':action==='finish'?'比賽已結束，正式排名已公布。':'比賽已延長 15 分鐘。'));
  };
  const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const rand=(n=6)=>Array.from(crypto.getRandomValues(new Uint8Array(n)),b=>String(b%10)).join('');
  const token=()=>crypto.randomUUID().replaceAll('-','');
  let raceMap=null,hostMap=null,hostMarker=null,myMarker=null;

  async function ensureProfile(name,phone,password,emName='未填',emPhone='未填'){
    if(!window.frSupabase) throw new Error('後台未連接。');
    if(!phone||password.length<6) throw new Error('請填電話號碼和最少 6 個字元密碼。');
    msg('createMsg','正在登入或建立主辦者帳戶…');let {data,error}=await withTimeout(window.frSupabase.auth.signInWithPassword({email:phoneEmail(phone),password}),'登入');
    if(error){const r=await withTimeout(window.frSupabase.auth.signUp({email:phoneEmail(phone),password}),'建立帳戶');if(r.error)throw r.error;data=r.data;if(!data.session)throw new Error('帳戶已建立但未能登入，請再試。')}
    const user=data.user||(await window.frSupabase.auth.getUser()).data.user;
    msg('createMsg','帳戶已登入，正在儲存主辦者資料…');const {error:pe}=await withTimeout(window.frSupabase.from('profiles').upsert({id:user.id,display_name:name||'參加者',phone,emergency_name:emName||'未填',emergency_phone:emPhone||'未填'}),'儲存資料');
    if(pe)throw pe;msg('accountMsg','已登入：'+phone+'。需要切換帳戶時可登出。');return user;
  }

  window.frCreateEventBackend=async function(){
    const user=await ensureProfile(document.getElementById('hostName').value.trim(),document.getElementById('hostPhone').value.trim(),document.getElementById('hostPassword').value);
    const start=document.getElementById('eventStart').value,end=document.getElementById('eventEnd').value;
    if(!start||!end||new Date(end)<=new Date(start))throw new Error('請填正確開始和結束時間。');
    const invite='FR-'+rand(6);
    msg('createMsg','正在建立活動…');const {data,error}=await withTimeout(window.frSupabase.from('events').insert({host_id:user.id,name:document.getElementById('eventName').value.trim(),meeting_place:document.getElementById('eventPlace').value.trim()||'待確認',scheduled_start_at:new Date(start).toISOString(),scheduled_end_at:new Date(end).toISOString(),status:'open',invite_code:invite,first_place_points:Math.max(0,parseInt(document.getElementById('firstPlacePoints').value)||0),points_decrement:Math.max(0,parseInt(document.getElementById('pointsDecrement').value)||0)}).select().single(),'建立活動');
    if(error)throw error;window.frCurrentEvent=data;
    await window.frSupabase.from('event_members').insert({event_id:data.id,user_id:user.id,role:'host',approval_status:'approved'});
    msg('createMsg',`活動已建立並開放申請。邀請碼：${invite}。請在下方加入檢查點。`);
    document.getElementById('nextEvent').innerHTML=esc(data.name)+'<br>'+esc(data.meeting_place);
    msg('cpMsg','活動已建立，現在可以加入檢查點。');initHostMap();await loadHostCheckpoints();document.getElementById('cpName').scrollIntoView({behavior:'smooth',block:'center'});
  };

  window.initHostMap=function(){
    const el=document.getElementById('hostMap');if(!el||!window.L)return;
    if(!hostMap){hostMap=L.map(el).setView([22.328,114.188],15);L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'© OpenStreetMap contributors'}).addTo(hostMap);
      hostMap.on('click',e=>setHostPoint(e.latlng.lat,e.latlng.lng));}
    setTimeout(()=>hostMap.invalidateSize(),80);
  };
  function setHostPoint(lat,lon){document.getElementById('cpLat').value=lat.toFixed(6);document.getElementById('cpLon').value=lon.toFixed(6);
    if(hostMarker)hostMarker.setLatLng([lat,lon]);else{hostMarker=L.marker([lat,lon],{draggable:true}).addTo(hostMap);hostMarker.on('dragend',()=>{const p=hostMarker.getLatLng();setHostPoint(p.lat,p.lng)})}}

  window.addCheckpoint=async function(){
    if(!window.frCurrentEvent)throw new Error('請先建立活動。');
    const lat=parseFloat(document.getElementById('cpLat').value),lon=parseFloat(document.getElementById('cpLon').value);
    if(!document.getElementById('cpName').value.trim()||Number.isNaN(lat)||Number.isNaN(lon))throw new Error('請填檢查點名稱，並點按地圖選擇位置。');
    const {error}=await window.frSupabase.from('checkpoints').insert({event_id:window.frCurrentEvent.id,name:document.getElementById('cpName').value.trim(),latitude:lat,longitude:lon,location_note:document.getElementById('cpNote').value.trim(),photo_url:document.getElementById('cpPhoto').value.trim()||null,qr_token:token(),backup_code:rand(6)});
    if(error)throw error;msg('cpMsg','檢查點已加入：'+document.getElementById('cpName').value.trim());await new Promise(r=>setTimeout(r,500));await loadHostCheckpoints();await loadRaceData();
  };
  // Wrap addCheckpoint errors into UI
  const rawAdd=window.addCheckpoint;window.addCheckpoint=async()=>{try{await rawAdd()}catch(e){msg('cpMsg',e.message)}};

  window.loadHostCheckpoints=async function(){
    const box=document.getElementById('hostCheckpoints');if(!window.frCurrentEvent){box.innerHTML='<p class="muted">建立活動後顯示檢查點。</p>';return}
    const {data,error}=await window.frSupabase.from('checkpoints').select('*').eq('event_id',window.frCurrentEvent.id).order('created_at');
    if(error){box.innerHTML='<p class="muted">'+esc(error.message)+'</p>';return}
    window.frHostCheckpoints=data||[];msg('cpMsg','目前活動檢查點已載入，可繼續加入或下載 QR PDF。');
    box.innerHTML=window.frHostCheckpoints.length?window.frHostCheckpoints.map((cp,i)=>`<div class="cp"><div><strong>${esc(cp.name)}</strong><div class="muted">${esc(cp.location_note||'')} · 備用碼 ${esc(cp.backup_code)}</div></div><span><button class="smallbtn" onclick="downloadQrPdf(${i})">QR PDF</button> <button class="smallbtn" onclick="deleteCheckpoint('${cp.id}')">刪除</button></span></div>`).join(''):'<p class="muted">尚未加入檢查點。</p>';
  };
  window.deleteCheckpoint=async function(id){if(!confirm('刪除這個檢查點？'))return;const {error}=await window.frSupabase.from('checkpoints').delete().eq('id',id);msg('cpMsg',error?error.message:'檢查點已刪除。');await loadHostCheckpoints();await loadRaceData()};

  async function qrPdf(list,filename){
    if(!list.length)throw new Error('尚未有檢查點。');
    const {jsPDF}=window.jspdf;const doc=new jsPDF({unit:'mm',format:'a4'});
    for(let i=0;i<list.length;i++){const cp=list[i];if(i)doc.addPage();
      doc.setFontSize(24);doc.text('FR Checkpoint Run',105,25,{align:'center'});
      doc.setFontSize(20);doc.text(cp.name,105,42,{align:'center'});
      const qr=qrcode(0,'M');qr.addData(cp.qr_token);qr.make();const canvas=document.createElement('canvas');canvas.width=canvas.height=600;const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,600,600);ctx.fillStyle='#000';const n=qr.getModuleCount(),cell=600/(n+4);for(let r=0;r<n;r++)for(let c=0;c<n;c++)if(qr.isDark(r,c))ctx.fillRect((c+2)*cell,(r+2)*cell,Math.ceil(cell),Math.ceil(cell));const img=canvas.toDataURL('image/jpeg',0.9);doc.addImage(img,'JPEG',35,55,140,140);
      doc.setFontSize(18);doc.text('Backup code: '+cp.backup_code,105,215,{align:'center'});
      doc.setFontSize(12);doc.text(cp.location_note||'',105,230,{align:'center',maxWidth:170});
    }
    doc.save(filename);
  }
  window.downloadQrPdf=async i=>{try{await qrPdf([window.frHostCheckpoints[i]],'FR-checkpoint-'+(i+1)+'.pdf')}catch(e){msg('cpMsg',e.message)}};
  window.downloadAllQrPdf=async()=>{try{if(!window.frHostCheckpoints)await loadHostCheckpoints();await qrPdf(window.frHostCheckpoints||[],'FR-checkpoints-all.pdf')}catch(e){msg('cpMsg',e.message)}};

  window.loadRaceData=async function(){
    if(!window.frSupabase||!window.frCurrentEvent)return;
    const {data:cps,error}=await window.frSupabase.from('checkpoints').select('*').eq('event_id',window.frCurrentEvent.id).order('created_at');
    if(error||!cps?.length)return;
    checkpoints=cps.map(cp=>({id:cp.id,name:cp.name,code:cp.backup_code,qr:cp.qr_token,lat:cp.latitude,lon:cp.longitude,desc:cp.location_note||''}));
    const {data:{user}}=await window.frSupabase.auth.getUser();
    if(user){const {data:done}=await window.frSupabase.from('checkpoint_completions').select('checkpoint_id,completed_at,review_status').eq('event_id',window.frCurrentEvent.id).eq('user_id',user.id).neq('review_status','rejected');
      state.done={};(done||[]).forEach(d=>state.done[d.checkpoint_id]={at:d.completed_at});save();}
    if(window.frCurrentEvent.actual_start_at)state.startedAt=new Date(window.frCurrentEvent.actual_start_at).getTime();
    render();initRaceMap();
  };

  window.initRaceMap=function(){
    const el=document.getElementById('map');if(!el||!window.L)return;
    if(!raceMap){raceMap=L.map(el).setView([22.328,114.188],15);L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{attribution:'© OpenStreetMap contributors'}).addTo(raceMap);}
    raceMap.eachLayer(l=>{if(l instanceof L.Marker)raceMap.removeLayer(l)});
    const pts=checkpoints.map(cp=>[cp.lat,cp.lon]);checkpoints.forEach(cp=>L.marker([cp.lat,cp.lon]).addTo(raceMap).bindPopup(esc(cp.name)));
    if(pts.length)raceMap.fitBounds(pts,{padding:[30,30]});setTimeout(()=>raceMap.invalidateSize(),80);
  };
  window.toggleMapFull=function(){document.getElementById('map').classList.toggle('mapfull');setTimeout(()=>raceMap&&raceMap.invalidateSize(),80)};
  window.showMyLocation=function(){navigator.geolocation?.getCurrentPosition(p=>{initRaceMap();const ll=[p.coords.latitude,p.coords.longitude];if(myMarker)myMarker.setLatLng(ll);else myMarker=L.circleMarker(ll,{radius:9,color:'#159947'}).addTo(raceMap);raceMap.setView(ll,17)},()=>alert('未能取得位置，請允許定位權限。'),{enableHighAccuracy:true,timeout:10000})};

  window.frSubmitCompletionBackend=async function(cp,pos,raw){
    if(!window.frSupabase||!window.frCurrentEvent||!String(cp.id).includes('-'))return null;
    const {data:{user}}=await window.frSupabase.auth.getUser();if(!user)throw new Error('請先登入並獲主辦者批准。');
    const distance=pos?distanceM(pos.coords.latitude,pos.coords.longitude,cp.lat,cp.lon):null;
    const review=(!pos||distance>100)?'pending_review':'accepted';
    const {error}=await window.frSupabase.from('checkpoint_completions').upsert({event_id:window.frCurrentEvent.id,user_id:user.id,checkpoint_id:cp.id,method:String(raw).trim()===cp.code?'backup_code':'qr',latitude:pos?.coords.latitude||null,longitude:pos?.coords.longitude||null,distance_meters:distance,review_status:review},{onConflict:'event_id,user_id,checkpoint_id',ignoreDuplicates:true});
    if(error)throw error;
    const {data:done}=await window.frSupabase.from('checkpoint_completions').select('checkpoint_id').eq('event_id',window.frCurrentEvent.id).eq('user_id',user.id).neq('review_status','rejected');
    if((done||[]).length>=checkpoints.length){await window.frSupabase.from('event_members').update({race_status:'finished',finished_at:new Date().toISOString()}).eq('event_id',window.frCurrentEvent.id).eq('user_id',user.id);}
    const pts=await window.frSupabase.rpc('get_my_checkpoint_points',{p_event_id:window.frCurrentEvent.id,p_checkpoint_id:cp.id});return `已完成 ${cp.name}，得 ${pts.data??0} 分並寫入後台`+(distance==null?'，未能取得 GPS，待主辦者審核':`，距離約 ${Math.round(distance)} 米`+(distance>100?'，待主辦者審核':''));
  };

  window.loadRanking=async function(){
    const body=document.getElementById('ranking');if(!window.frSupabase||!window.frCurrentEvent){body.innerHTML='<tr><td colspan="5" class="muted">請先加入或建立活動。</td></tr>';return}
    const {data,error}=await window.frSupabase.rpc('get_event_ranking',{p_event_id:window.frCurrentEvent.id});
    if(error){body.innerHTML='<tr><td colspan="5" class="muted">'+esc(error.message)+'</td></tr>';return}
    body.innerHTML=(data||[]).length?data.map((r,i)=>`<tr><td>${i+1}</td><td>${esc(r.display_name)}</td><td>${r.total_points??0}</td><td>${esc(r.elapsed_text)}</td><td>${r.checkpoint_count}</td></tr>`).join(''):'<tr><td colspan="5" class="muted">排名尚未公布或尚未有完成者。</td></tr>';
  };

  window.frWithdrawBackend=async function(){
    if(!window.frCurrentEvent)throw new Error('尚未加入活動。');
    const {data:{user}}=await window.frSupabase.auth.getUser();if(!user)throw new Error('請先登入。');
    const {error}=await window.frSupabase.from('event_members').update({race_status:'withdrawn'}).eq('event_id',window.frCurrentEvent.id).eq('user_id',user.id);if(error)throw error;
  };
  window.frEmergencyBackend=async function(){
    if(!window.frCurrentEvent)throw new Error('尚未加入活動。');
    const {data:{user}}=await window.frSupabase.auth.getUser();if(!user)throw new Error('請先登入。');
    const pos=await new Promise(res=>navigator.geolocation?navigator.geolocation.getCurrentPosition(res,()=>res(null),{enableHighAccuracy:true,timeout:8000}):res(null));
    const {error}=await window.frSupabase.from('alerts').insert({event_id:window.frCurrentEvent.id,user_id:user.id,alert_type:'emergency',latitude:pos?.coords.latitude||null,longitude:pos?.coords.longitude||null});
    if(error)throw error;
  };

  window.frRestoreSession=async function(){
    if(!window.frSupabase)return;
    const {data:{user}}=await window.frSupabase.auth.getUser();if(!user)return;msg('accountMsg','已登入。需要切換主辦者／參加者時可登出。');
    const {data:members}=await window.frSupabase.from('event_members').select('*,events(*)').eq('user_id',user.id).order('event_id',{ascending:false}).limit(1);
    if(members?.[0]?.events){window.frCurrentEvent=members[0].events;await loadRaceData();await loadHostCheckpoints();}
  };

  window.frLogout=async function(){if(window.frSupabase)await window.frSupabase.auth.signOut();window.frCurrentEvent=null;msg('accountMsg','已登出，可以用另一個電話號碼登入或建立活動。')};
})();

