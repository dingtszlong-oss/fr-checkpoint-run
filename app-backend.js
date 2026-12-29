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
    msg('joinMsg','申請已送到後台，等待主辦者批准。');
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
    }else{
      const end=new Date(e.actual_end_at||e.scheduled_end_at); end.setMinutes(end.getMinutes()+15);
      patch={actual_end_at:end.toISOString()};
    }
    const {data,error}=await window.frSupabase.from('events').update(patch).eq('id',e.id).select().single();
    if(!error) window.frCurrentEvent=data;
    msg('hostMsg',error?error.message:(action==='start'?'比賽已正式開始，結束時間已按延遲順延。':'比賽已延長 15 分鐘。'));
  };
})();
