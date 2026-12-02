(() => {
"use strict";
const $ = selector => document.querySelector(selector);
const main = $('#main');
const dialog = $('#dialog');
const panel = $('#dialog-content');
const storagePrefix='north-pole-hq-v1-';
const children = () => (app.data.family_tracking || []).map(row=>row.child);
const stages = {manufacturing:'Manufacturing',quality:'Quality assurance',wrapping:'Wrapping',loading:'Sleigh loading',readiness:'Delivery readiness'};
const kinds = {Santa:'Santa’s letters', Memo:'Corporate memos', Incident:'Incident reports', Mission:'Daily missions', Alert:'Security alerts', 'Elf note':'Handwritten elf notes'};
const pages = {hq:'Headquarters', dispatch:'Dispatch', mission:'Missions', workshop:'Workshop', personnel:'Elves', sleigh:'Sleigh', archive:'Archive', lodge:'Field post'};
const local = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(storagePrefix+key)) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(storagePrefix+key,JSON.stringify(value)); } catch { /* Keep the active session usable. */ } }
};
const initialOfficeFilters=()=>({date:'',kind:'',department:'',state:''});
const compactBriefing=matchMedia('(max-width:670px)');
let app = {db:null, session:null, role:null,
  data:{}, 
  read:local.get('read',{}),
  clock:'', officeFilters:initialOfficeFilters(), filter:'All', busy:true, error:null};
const dateFmt = new Intl.DateTimeFormat('en-US',{timeZone:'Etc/GMT+5',month:'short',day:'numeric'});
const dashboardDate = new Intl.DateTimeFormat('en-US',{timeZone:'Etc/GMT+5',weekday:'short',month:'short',day:'numeric',year:'numeric'});
const timeFmt = new Intl.DateTimeFormat('en-US',{timeZone:'Etc/GMT+5',hour:'numeric',minute:'2-digit'});
const easternParts = new Intl.DateTimeFormat('en-CA',{timeZone:'Etc/GMT+5',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const inputDate = date => {
  const p = Object.fromEntries(easternParts.formatToParts(new Date(date)).map(({type,value})=>[type,value]));
  return p.year+'-'+p.month+'-'+p.day+'T'+p.hour+':'+p.minute;
};
const toEastern = input => {
  const result = Date.parse(input+':00-05:00');
  if (!Number.isFinite(result) || inputDate(result)!==input) throw Error('Enter a valid Eastern time.');
  return new Date(result).toISOString();
};
const now = () => app.familyPreview ? new Date(toEastern(app.clock)) : new Date();
const safe = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const familyCanWrite=()=>!app.familyPreview;
const isParent = () => app.role === 'parent' && !app.familyPreview;
const all = () => [...(app.data.transmissions || [])].sort((a,b)=>new Date(b.publish_at)-new Date(a.publish_at)||b.id-a.id);
const due = () => {
  // Production family queries use the database clock and RLS.
  if (app.role!=='parent') return all();
  return all().filter(row => row.status==='scheduled' && new Date(row.publish_at)<=now() && (!row.lodge || (row.field_released_at && new Date(row.field_released_at)<=now())));
};
const lodgeOpen = () => due().some(row=>row.lodge);
const fieldName = () => safe(due().find(row=>row.lodge && row.field_name)?.field_name || 'Field Post');
const page = () => {
  const hash = location.hash.slice(1);
  return (Object.hasOwn(pages,hash) && (hash!=='lodge'||lodgeOpen())) || (hash==='office' && isParent()) ? hash : 'hq';
};
function tell(message) {
  $('#notice').textContent = message;
  clearTimeout(tell.timer);
  tell.timer = setTimeout(()=>$('#notice').textContent='',4500);
}
function checked(result) {
  if (result.error) throw result.error;
  return result.data;
}
async function connect() {
  const config = window.HQ_CONFIG;
  if (!config?.url || !config?.publishableKey) {
    app.busy=false; app.error='This deployment needs its Supabase project URL and publishable key.'; render(); return;
  }
  try {
    const sdk = await new Promise((resolve,reject)=>{
      const script=document.createElement('script');
      script.src='https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
      script.onload=()=>resolve(window.supabase);
      script.onerror=()=>reject(Error('Cannot load the sign-in service. Check your connection and reload.'));
      document.head.append(script);
    });
    app.sdk=sdk;
    app.familyDb=sdk.createClient(config.url,config.publishableKey,{auth:{persistSession:true,autoRefreshToken:true,detectSessionInUrl:false}});
    app.db=app.familyDb;
    app.familyDb.auth.onAuthStateChange((event,session)=>{
      if(app.adminClient){app.backgroundFamilySession=session;return;}
      if (event==='TOKEN_REFRESHED' || event==='USER_UPDATED') {app.session=session; return;}
      if (event==='SIGNED_IN' && session?.user.id===app.session?.user.id) return;
      app.session=session;
      app.role=null; app.familyPreview=false; app.data={}; app.error=null; app.busy=!!session;
      render();
      if (session) setTimeout(()=>load(true),0);
    });
  } catch (error) { app.busy=false; app.error=error.message; render(); }
}
let revision=0;
let nextFilter='All';
async function load(membership=false) {
  const sequence=++revision;
  const user=app.session?.user.id;
  if (!user) return;
  try {
    let role=app.role;
    if (membership) {
      const member=checked(await app.db.from('hq_members').select('role').eq('user_id',user).maybeSingle());
      role=member?.role?'family':null;
      if (!role) throw Error('This account has no family access. Ask a parent to check its membership.');
    }
    const result=await Promise.all([
      app.db.from('transmissions').select('*').order('publish_at',{ascending:false}),
      app.db.from('family_tracking').select('*').order('age',{ascending:false}).order('child'),
      app.db.from('operations').select('*').order('label'),
      app.db.from('elf_profiles').select('*').order('id',{ascending:false}),
      app.db.from('santa_mail').select('id,sender_id,child,recipient,body,sent_at').order('sent_at',{ascending:false}),
      app.db.from('postal_replies').select('*').order('publish_at',{ascending:true,nullsFirst:false})
    ]);
    const [transmissions,family_tracking,operations,elf_profiles,santa_mail,postal_replies]=result.map(checked);
    if (sequence!==revision || app.session?.user.id!==user) return;
    app.role=role;
    app.data={transmissions,family_tracking,operations,elf_profiles,santa_mail,postal_replies};
    app.error=null;
  } catch (error) {
    if (sequence===revision && app.session?.user.id===user) app.error=error.message;
  } finally {
    if (sequence===revision && app.session?.user.id===user) {
      app.busy=false;
      if (!dialog.open) render();
    }
  }
}
function heading(label,title,desc='') {
  return '<div class="page-head"><span class="eyebrow">'+label+'</span><h1>'+title+'</h1>'+ (desc ? '<p>'+desc+'</p>' : '')+'</div>';
}
function rowHtml(row,edit=false) {
  return '<article class="entry"><div class="date">'+dateFmt.format(new Date(row.publish_at))+'<br>'+timeFmt.format(new Date(row.publish_at))+' EST</div><div class="entry-body"><span class="tag">'+safe(row.kind)+(row.lodge?' · Lodge operations':'')+(edit?' · '+publishingState(row)+(row.archived?' · Archived':''):(!app.read[row.id]?' · Unread':''))+'</span><h3>'+safe(row.title)+'</h3><p>'+safe(row.kind==='Elf note'?mirror(row.body.slice(0,152))+(row.body.length>152?'…':''):row.body.length>155?row.body.slice(0,152)+'…':row.body)+'</p></div><button class="quiet" data-'+(edit?'edit':'read')+'="'+row.id+'" aria-label="'+(edit?'Edit ':'Read ')+safe(row.title)+'">'+(edit?'Edit':'Read')+'</button></article>';
}
function ledger(rows,empty='No transmissions have arrived yet.',edit=false) {
  return rows.length ? '<div class="ledger">'+rows.map(row=>rowHtml(row,edit)).join('')+'</div>' : '<p class="empty">'+empty+'</p>';
}
const elfFields = {
  employee:'Employee ID', title:'Official title', duty:'Duty status', assignment:'Current assignment',
  hours:'Hours worked', overtime:'Overtime hours', pay:'Candy cane pay', cocoa:'Cocoa consumption',
  pto:'PTO balance', approved:'Approved leave', denied:'Denied leave', investigations:'Open investigations',
  recognition:'Employee recognition', activity:'Latest activity'
};
const seasonDay = () => {
  const [year,month,day]=dateKey(now()).split('-').map(Number);
  return Math.min(21, Math.max(0, (Date.UTC(year,month-1,day)-Date.UTC(year,11,4))/86400000));
};
const dateKey = time => inputDate(time).slice(0,10);
const percent = value => Math.max(0,Math.min(100,Number(value)||0));
const productionPercent = child => child.production_percent ?? Math.round(Object.keys(stages).reduce((sum,key)=>sum+child[key],0)/5);
const profileName = id => id==='snowflake' ? 'Snowflake' : 'Dash';
const operationsData = () => app.data.operations || [];
const op = label => operationsData().find(row=>row.label===label)?.value;
const formatCount = value => Number(value).toLocaleString('en-US');
const isIncident = row => row.kind==='Incident'||row.kind==='Alert';
const isOpen = row => isIncident(row) && /^(open|active|monitoring|investigating)$/i.test(row.investigation);
const meterMarkup = (label,value) => '<progress aria-label="'+safe(label)+'" value="'+percent(value)+'" max="100"></progress>';
function metrics(area,rows=due()) {
  const day=seasonDay();
  const phase=Math.min(100,12+day*4.2);
  const metricsByArea={
    Workshop:[
      ['Toys manufactured',formatCount(8420+day*376)],['Toys awaiting QA',formatCount(Math.max(0,385-day*19))],
      ['Gifts wrapped',formatCount(3600+day*549)],['Gifts awaiting wrapping',formatCount(Math.max(0,2450-day*124))],
      ['Workshop productivity',(87+day%9)+'%'],['Cookie inventory',formatCount(280+(day*23)%180)+' tins'],
      ['Hot cocoa reserves',(57+(day*11)%37)+'%'],['Production disruptions',String(rows.filter(isOpen).filter(row=>!row.lodge).slice(0,4).length)]
    ],
    Sleigh:[
      ['Sleigh loading',Math.round(phase)+'%'],['Delivery readiness',Math.min(100,Math.round(phase+7))+'%'],
      ['Reindeer readiness',Math.min(100,79+day)+'%'],['Christmas magic reserves',Math.min(100,65+day*2)+'%']
    ]
  };
  return metricsByArea[area].map(([label,value])=>[label,op(label)?.trim()||value]);
}
function metricTable(area) {
  return '<div class="metric-grid">'+metrics(area).map(([label,value])=>'<div><span>'+safe(label)+'</span><strong>'+safe(value)+'</strong>'+
    (/^\d+%$/.test(value)?meterMarkup(label,parseInt(value,10)):'')+'</div>').join('')+'</div>';
}
function quickPost(row,excerpt=false) {
  if (!row) return '';
  const body=row.kind==='Elf note'?mirror(row.body):row.body;
  const time=timeFmt.format(new Date(row.publish_at))+' EST';
  return '<button class="wire" data-read="'+row.id+'"><span class="tag">'+safe(row.kind)+' · '+safe(row.lodge?'Restricted field dispatch':row.priority||'Routine')+
    (row.lodge?'':row.kind==='Santa'||row.kind==='Elf note'?' · Family correspondence':' · Internal')+(!app.read[row.id]?' · Unread':'')+'</span><strong>'+safe(row.title)+'</strong><span class="wire-time">'+dateFmt.format(new Date(row.publish_at))+' · '+time+
    (isIncident(row)&&row.investigation?' · '+safe(row.investigation):'')+'</span>'+
    (excerpt?'<span class="wire-body">'+safe(body.length>170?body.slice(0,167)+'…':body)+'</span>':'')+'</button>';
}
function elfProfiles(expanded=false) {
  return '<div class="elf-grid">'+(app.data.elf_profiles||[]).map(({id,stats})=>{
    const mentioned=due().find(row=>!row.archived && isIncident(row) && new RegExp('\\b'+profileName(id)+'\\b','i').test(row.title+' '+row.body));
    const featured=['hours','overtime','pay','cocoa','investigations','pto','approved','denied','recognition'];
    const value=key=>safe(stats[key]);
    return '<article class="elf-profile">'+
    '<div class="elf-portrait '+id+'" role="img" aria-label="Portrait of '+profileName(id)+'"></div><div class="elf-info">'+
    '<span class="tag">'+safe(stats.employee)+'</span><h3>'+profileName(id)+'</h3><p>'+safe(stats.title)+'</p><p class="duty">'+safe(stats.duty)+'</p>'+
    '<p>'+safe(stats.activity)+'</p><dl class="crew-stats">'+featured.map(key=>'<div><dt>'+elfFields[key]+'</dt><dd>'+value(key)+'</dd></div>').join('')+'</dl><details '+(expanded?'open':'')+'><summary>Personnel record</summary><dl>'+
    Object.entries(elfFields).filter(([key])=>!['employee','title','duty','activity',...featured].includes(key)).map(([key,label])=>'<div><dt>'+label+'</dt><dd>'+safe(stats[key])+'</dd></div>').join('')+
    '</dl></details>'+(mentioned?quickPost(mentioned):'')+'</div></article>';
  }).join('')+'</div>';
}
function missionButton(row) {
  if(row.completed || !familyCanWrite()) return '';
  return '<button class="button" data-mission-done="'+row.id+'">Mark complete</button>';
}
function currentMission(rows) {
  const today=dateKey(now());
  const mission=rows.find(row=>row.kind==='Mission' && dateKey(row.publish_at)<=today && today<=(row.mission_ends_on||dateKey(row.publish_at)));
  if (!mission) return '<p>No active assignment. Enjoy your authorized holiday downtime.</p>';
  return '<span class="tag">'+safe(mission.department)+' · '+(mission.completed?'Completed':'Optional assignment')+'</span><h3>'+safe(mission.title)+'</h3><p>'+safe(mission.body)+'</p>'+
    (mission.mission_recognition?'<p class="recognition">'+safe(mission.mission_recognition)+'</p>':'')+
    '<div class="toolbar">'+missionButton(mission)+'<button class="quiet" data-read="'+mission.id+'">Open mission briefing</button></div>';
}
function niceStatus(value) {
  return value==='In good standing' ? 'Confirmed' : value;
}
function familyRecord(row,index) {
  const progress=productionPercent(row);
  const reportDate=row.reported_on?dateFmt.format(new Date(row.reported_on+'T12:00:00-05:00')):'Awaiting first report';
  return '<article class="family-pass record-'+index+'"><div class="pass-name"><span class="tag">Age '+safe(row.age)+'</span><h3>'+safe(row.child)+'</h3></div>'+
    '<div class="pass-seal"><span class="tag">Nice List</span><strong>'+safe(niceStatus(row.nice))+'</strong></div>'+
    '<div class="pass-prep"><strong class="pass-gauge" style="--reading:'+percent(progress)+'%" aria-label="'+progress+' percent">'+progress+'%</strong>'+
    '<div><span class="tag">Gift Prep</span><span>'+safe(row.stage)+'</span></div></div>'+
    (badgeFor(row)?'<span class="pass-award">'+safe(badgeFor(row))+'</span>':'')+
    '<details class="pass-report"><summary>Elf Field Report <small>'+reportDate+'</small></summary>'+
    (row.observation?'<p>'+safe(row.observation)+'</p>':'<p>Snowflake and Dash’s first note will appear here.</p>')+(row.recognition?'<p class="recognition">'+safe(row.recognition)+'</p>':'')+'</details></article>';
}
function householdAssignment() {
  const fields=[['Household ID',op('Household ID')],['Assigned Field Agents',op('Assigned Field Agents')||'Snowflake & Dash'],
    ['Assignment Established',op('Assignment Established')]];
  return '<dl class="assignment-slip">'+fields.filter(([,value])=>value).map(([label,value])=>
    '<div><dt>'+label+'</dt><dd>'+safe(value)+'</dd></div>').join('')+'</dl>';
}
const badgeRotations={
  1:{dates:[1,4,8,11,15,18,22,25,29],titles:['Creative Spirit','Imagination Ambassador','North Pole Innovator','Artistic Excellence','Christmas Magic Maker','Master of Imagination']},
  2:{dates:[1,5,8,12,15,19,22,26,29],titles:['Merry & Bright','Christmas Cheer Champion','Sparkle Specialist','Holiday Spirit Star','North Pole Spirit Ambassador','Chief Cheer Officer']},
  3:{dates:[1,4,7,11,14,17,21,24,28,31],titles:['Junior Explorer','Official Toy Tester','Little Adventure Seeker','Junior Workshop Apprentice','Certified Dinosaur Specialist','Chief Mischief Officer']}
};
function badgeFor(row) {
  if(row.badge_override?.trim()) return row.badge_override.trim();
  const rotation=badgeRotations[row.badge_track];
  if(!rotation) return '';
  const date=dateKey(now());
  const day=date.slice(5,7)==='12'?Number(date.slice(8,10)):1;
  const index=rotation.dates.filter(start=>start<=day).length-1;
  return rotation.titles[index%rotation.titles.length];
}
const householdStatuses={
  'Cooperation':{label:'Household Teamwork',choices:{'Exceptional teamwork':'positive','Operating as a team':'positive','Cooperation encouraged':'routine','Team-building recommended':'warning'},initial:'Operating as a team'},
  'Sibling disputes':{label:'Sibling Relations',choices:{'Peace treaty upheld':'positive','Minor disputes detected':'warning','Negotiations underway':'routine','Elf mediation requested':'warning'},initial:'Peace treaty upheld'},
  'Bedroom cleanliness':{label:'Room Inspection',choices:{'Santa-approved':'positive','Passed inspection':'positive','Minor improvements needed':'warning','Reinspection scheduled':'warning','Dangerous conditions detected':'danger','Awaiting inspection':'routine'},initial:'Awaiting inspection'},
  'Kindness and helpfulness':{label:'Acts of Kindness',choices:{'Above and beyond':'positive','Positive activity reported':'positive','Kindness mission underway':'routine','Awaiting field report':'routine'},initial:'Awaiting field report'},
  'Christmas spirit':{label:'Christmas Spirit',choices:{'Off the charts':'positive','Merry & Bright':'positive','Festive':'positive','Warming up':'routine'},initial:'Festive'},
  'Overall household status':{label:'Household Standing',choices:{'Exemplary':'positive','In good standing':'positive','Under routine observation':'routine'},initial:'In good standing'}
};
function householdValue(key) {
  return op(key)||householdStatuses[key].initial;
}
function householdWatch() {
  return '<section class="house-watch"><h3>Household Monitoring</h3><dl>'+
    Object.entries(householdStatuses).map(([key,{label,choices}])=>{
      const value=householdValue(key);
      const tone=Object.hasOwn(choices,value)?choices[value]:'routine';
      return '<div class="status-'+tone+'"><dt>'+label+'</dt><dd>'+safe(value)+'</dd></div>';
    }).join('')+'</dl></section>';
}
function consoleSection(title,link,content,classes='') {
  return '<section class="console-section '+classes+'"><div class="console-heading"><h2>'+title+'</h2>'+link+'</div>'+content+'</section>';
}
function hero() {
  const rows=due().filter(row=>!row.archived);
  const records=app.data.family_tracking||[];
  const total=records.length?Math.round(records.reduce((sum,row)=>sum+productionPercent(row),0)/records.length):0;
  const niceStatuses=[...new Set(records.map(row=>niceStatus(row.nice)))];
  const nice=niceStatuses.length===1?niceStatuses[0]:niceStatuses.map(status=>records.filter(row=>niceStatus(row.nice)===status).length+' '+status).join(' · ')||'Awaiting records';
  const assignment=op('Household assignment')||'Household terminal';
  const latestCases=new Set();
  const open=rows.filter(row=>{
    if(!isIncident(row)) return false;
    if(row.case_no&&latestCases.has(row.case_no)) return false;
    if(row.case_no) latestCases.add(row.case_no);
    return isOpen(row);
  });
  const unread=rows.filter(row=>!app.read[row.id]).length;
  const sleigh=metrics('Sleigh',rows)[1][1];
  const dayTime=Number(inputDate(now()).slice(11,13));
  const shift=dayTime<6||dayTime>=18?'Night watch':'Day shift';
  const santa=rows.find(row=>row.kind==='Santa');
  const elfNote=rows.find(row=>row.kind==='Elf note');
  const activation=Date.parse('2026-12-04T06:00:00-05:00');
  const linked=now()>=activation;
  const brief=(label,value,progress)=>'<div'+(progress===undefined?'':' class="dial-metric"')+'><span>'+label+'</span><strong>'+safe(value)+'</strong>'+
    (progress===undefined?'':'<i class="brass-dial" style="--reading:'+percent(progress)+'%" aria-hidden="true"></i>')+'</div>';
  const family=records.map(familyRecord).join('');
  const timeline=rows.slice(0,4).map(row=>quickPost(row)).join('');
  const datedAlert=rows.find(row=>row.kind==='Alert'&&dateKey(row.publish_at)===dateKey(now()));
  const familyPanel=consoleSection('Family Watch','<a href="#workshop">View Gift Production Records</a>',householdAssignment()+'<div class="family-passes">'+family+'</div>'+householdWatch(),'family-watch');
  const elfPanel=consoleSection('Elf Watch','<a href="#personnel">Employee files →</a>','<p class="tag shift-label">'+shift+'</p>'+elfProfiles(),'elf-watch');
  const metricsPanel='<div class="operations-pair">'+consoleSection('Workshop floor','<a href="#workshop">Workshop →</a>',metricTable('Workshop'),'workshop-watch')+
    consoleSection('Sleigh operations','<a href="#sleigh">Flight board →</a>',metricTable('Sleigh'),'sleigh-watch')+'</div>';
  const missionPanel=consoleSection('Today’s mission','<a href="#mission">Mission desk →</a>',currentMission(rows),'mission-watch');
  const mailPanel=consoleSection('From the North Pole','<a href="#dispatch">All dispatches →</a>',quickPost(santa,true)+quickPost(elfNote,true)+
      (santa||elfNote?'':'<p>The post is quiet until activation.</p>')+(linked?'<div class="toolbar"><button class="quiet" data-mailbox>Mailbox · '+releasedReplies().filter(reply=>!app.read['reply-'+reply.id]).length+' new</button>'+
      (familyCanWrite()?'<button class="button" data-compose>Write a letter</button>':'')+'</div>':''),'mail-watch');
  const dispatchPanel=consoleSection('Incident desk','<a href="#dispatch" data-category="Incident">Reports →</a>',
      (open[0]?'<span class="tag">Open investigations</span>'+open.slice(0,3).map(row=>quickPost(row)).join(''):'<p>No open investigations.</p>')+
      rows.filter(isIncident).filter(row=>!isOpen(row)).slice(0,2).map(row=>quickPost(row)).join(''),'incident-watch')+
    consoleSection('Corporate wire','<a href="#dispatch" data-category="Memo">All memos →</a>',rows.filter(row=>row.kind==='Memo').slice(0,3).map(row=>quickPost(row)).join(''),'corporate-watch')+
    consoleSection('Activity log','<a href="#archive">Archive →</a>',timeline||'<p>Waiting for the first transmission.</p>','activity-watch')+
    (lodgeOpen()?consoleSection(fieldName(),'<a href="#lodge">Open field post →</a>',rows.filter(row=>row.lodge).slice(0,2).map(row=>quickPost(row)).join(''),'lodge-watch'):'');
  const panels=compactBriefing.matches
    ? familyPanel+missionPanel+mailPanel+elfPanel+metricsPanel+dispatchPanel
    : '<div class="briefing-main">'+familyPanel+elfPanel+metricsPanel+'</div><aside class="briefing-wire" aria-label="Daily briefing">'+missionPanel+mailPanel+dispatchPanel+'</aside>';
  return '<section class="hero command-hero"><div class="hero-copy"><span class="eyebrow">SANTA’S OPERATIONS NETWORK</span><h1>North Pole <em>Headquarters</em></h1><p>'+safe(assignment)+'</p></div>'+
    '<div class="station"><span class="signal">'+(app.error?'Connection interrupted':linked?(app.familyPreview?'Simulation linked':'North Pole connected'):'Activation pending')+'</span>'+
    '<time id="hq-time"></time><strong id="countdown" aria-label="Christmas countdown"></strong></div></section>'+
    '<div class="wrap command-wrap"><div class="command-summary">'+brief('Elf monitoring',linked?(op('Monitoring')||'Active'):'Awaiting activation')+
    brief('Nice List',nice)+brief('Gift production',total+'%',total)+brief('Open incidents',open.length)+brief('Unread dispatches',unread)+brief('Sleigh readiness',sleigh,parseInt(sleigh,10))+'</div>'+
    (datedAlert?'<div class="command-alert">'+quickPost(datedAlert)+'</div>':'')+
    '<div class="command-grid briefing-grid">'+panels+'</div></div>';
}
function operations(area,title) {
  const rows=(app.data.operations||[]).filter(row=>row.area===area&&row.value);
  return '<section class="ops"><h2>'+title+'</h2><dl>'+rows.map(row=>'<div><dt>'+safe(row.label)+'</dt><dd>'+safe(row.value)+'</dd></div>').join('')+'</dl></section>';
}
function pageBody(current) {
  const rows=due();
  if (current==='dispatch') {
    return heading('Incoming correspondence','Dispatch Room','Letters, workplace memos, and reports from the night shift.')+
    '<div class="hero-small panorama" role="img" aria-label="Lantern-lit North Pole mail and telegraph room" style="--picture:var(--dispatch)"></div><div class="toolbar" aria-label="Filter transmissions">'+['All',...Object.keys(kinds)].map(key=>'<button class="quiet '+(key===app.filter?'active':'')+'" aria-pressed="'+(key===app.filter)+'" data-filter="'+key+'">'+(kinds[key]||'All transmissions')+'</button>').join('')+'</div>'+
    ledger(rows.filter(row=>!row.archived&&(app.filter==='All'||row.kind===app.filter)));
  }
  if (current==='mission') {
    const missions=rows.filter(row=>row.kind==='Mission'&&!row.archived);
    return heading('Family assignments','Mission Desk','Assignments for the whole family. Missions are optional. They never affect the Nice List or gift production.')+
    (missions.length ? missions.map(row=>'<article class="mission"><span class="tag">'+dateFmt.format(new Date(row.publish_at))+(row.lodge?' · Lodge operations':'')+(row.completed?' · Completed':'')+'</span><h3>'+safe(row.title)+'</h3><p>'+safe(row.body)+'</p>'+missionButton(row)+'</article>').join('') : '<p>No missions have arrived yet.</p>');
  }
  if (current==='workshop') {
    const records=app.data.family_tracking || [];
    return heading('Toy production & family records','Workshop Ledger','Positive recognition, household observations, and the crew’s progress.')+
    '<div class="hero-small" role="img" aria-label="The North Pole toy workshop" style="--picture:var(--workshop)"></div>'+
    records.map(record=>'<section class="child-record"><div><span class="tag">Age '+record.age+'</span><h3>'+safe(record.child)+'</h3><p>'+safe(record.nice)+'</p><p>'+safe(record.recognition)+'</p><p>'+safe(record.observation)+'</p></div><div class="production">'+Object.entries(stages).map(([key,label])=>'<label><span>'+label+' · '+record[key]+'%</span><progress value="'+record[key]+'" max="100"></progress></label>').join('')+'</div></section>').join('')+
    metricTable('Workshop')+operations('Workshop','Production floor');
  }
  if (current==='personnel') return heading('Elf Resource Management','Elf Personnel','Timecards, payroll, PTO, and cocoa allocations.')+
    '<div class="elf-joint" role="img" aria-label="Elf siblings Dash and Snowflake" style="--picture:var(--elves)"></div>'+elfProfiles(true);
  if (current==='sleigh') return heading('Reindeer Logistics','Sleigh Operations','Flight, cargo, and delivery readiness.')+
    '<div class="hero-small panorama" role="img" aria-label="Santa’s sleigh and reindeer on a snowy runway" style="--picture:var(--sleigh)"></div>'+santaTracker()+metricTable('Sleigh')+operations('Sleigh','Flight board')+ledger(rows.filter(row=>!row.archived && /sleigh|reindeer|runway|harness/i.test(row.title)));
  if (current==='archive') return heading('Records office','Archive','Browse released correspondence and incident reports.')+ledger(rows.filter(row=>row.archived||inputDate(row.publish_at).slice(0,10)<inputDate(now()).slice(0,10)));
  if (current==='lodge') return heading('Field operations',fieldName(),'Your family’s North Pole mobile branch.')+
    '<div class="hero-small" role="img" aria-label="Snowy timber lodge lit for Christmas" style="--picture:var(--lodge)"></div>'+
    ledger(rows.filter(row=>row.lodge),'Field dispatches will appear as they are released.');
  return office();
}
function santaTracker() {
  const time=now();
  const unlocked=dateKey(time).slice(5)>='12-24';
  return '<section class="mission tracker"><span class="tag">Sleigh Operations · External tracking</span><h2>Santa Tracker</h2>'+
    (unlocked?'<p>Official Sleigh Operations announcement: Christmas Eve tracking links are open. Check the official trackers for current launch and flight updates.</p>'+
      '<div class="toolbar"><a class="button" href="https://www.noradsanta.org/" target="_blank" rel="noopener noreferrer">NORAD Tracks Santa</a>'+
      '<a class="quiet" href="https://santatracker.google.com/" target="_blank" rel="noopener noreferrer">Google Santa Tracker</a></div>':
      '<p>Awaiting departure. The tracking desk opens December 24.</p>')+'</section>';
}
const publishingState = row => row.status==='scheduled'
  ? (new Date(row.publish_at)<=now()?'Published':'Scheduled')
  : row.status==='hidden'?'Hidden':'Draft';
function office() {
  const filters=app.officeFilters;
  const rows=all();
  const grouped=rows.reduce((acc,row)=>{
    const date=dateKey(row.publish_at);
    acc[date]=(acc[date]||0)+1;
    return acc;
  },{});
  const month=(filters.date||dateKey(now())).slice(0,7);
  const first=new Date(month+'-01T12:00:00Z').getUTCDay();
  const count=new Date(Date.UTC(Number(month.slice(0,4)),Number(month.slice(5,7)),0)).getUTCDate();
  const calendar=Array.from({length:count},(_,index)=>{
    const date=month+'-'+String(index+1).padStart(2,'0');
    return '<button class="quiet '+(date===filters.date?'active':'')+'" data-office-date="'+date+'" aria-label="'+date+' · '+(grouped[date]||0)+' posts">'+(index+1)+'<small>'+(grouped[date]||0)+' posts</small></button>';
  }).join('');
  const options=(values,current)=>['',...values].map(value=>'<option value="'+safe(value)+'" '+(value===current?'selected':'')+'>'+safe(value||'All')+'</option>').join('');
  const displayed=rows.filter(row=>(!filters.date||filters.date===dateKey(row.publish_at)) &&
    (!filters.kind||filters.kind===row.kind) && (!filters.department||filters.department===row.department) &&
    (!filters.state||(filters.state==='Archived'?row.archived:filters.state===publishingState(row))));
  return heading('Restricted to parents','Operations Office','Manage releases and review what the family sees at any point in the season.')+
    '<div class="toolbar"><button class="quiet" data-leave-office>Return to North Pole HQ</button>'+
    '<button class="quiet" data-change-pin>Change clearance PIN</button>'+'</div><div class="toolbar"><button class="button" data-edit="new">Write transmission</button>'+
    ['Santa','Elf note','Incident'].map(kind=>'<button class="quiet" data-create-kind="'+kind+'">New '+kind.toLowerCase()+'</button>').join('')+
    '<button class="quiet" data-family-preview>Preview as family</button><button class="quiet" data-inbox>Postal inbox · '+(app.data.santa_mail||[]).length+'</button></div>'+
    '<div class="toolbar"><button class="button" data-nightly>Edit all three observations</button>'+children().map(child=>'<button class="quiet" data-track="'+safe(child)+'">Edit '+safe(child)+'’s record</button>').join('')+
    (app.data.elf_profiles||[]).map(({id})=>'<button class="quiet" data-elf="'+id+'">Edit '+profileName(id)+'</button>').join('')+'</div>'+
    (all().some(row=>row.lodge)?'<details class="ops"><summary>Private field release controls</summary><p>Release eligible field posts after you choose to reveal them. Future release dates still apply.</p><div class="toolbar"><button class="quiet" data-field-release="yes">Authorize field release</button><button class="quiet" data-field-release="no">Close field release</button></div></details>':'')+
    '<details class="ops"><summary>Household, workshop and sleigh controls</summary><div class="toolbar">'+operationsData().filter(row=>row.area!=='Personnel'&&row.label!=='Dangerous conditions').map(row=>'<button class="quiet" data-operation="'+safe(row.label)+'">'+safe(householdStatuses[row.label]?.label||row.label)+'</button>').join('')+'</div></details>'+
    '<div class="section-head"><h2>Release calendar</h2><span class="tag">'+safe(month)+'</span></div>'+
    '<div class="office-filters">'+field('Filter by date','<input data-office-filter="date" type="date" value="'+safe(filters.date)+'">')+
    field('Content type','<select data-office-filter="kind">'+options(Object.keys(kinds),filters.kind)+'</select>')+
    field('Department','<select data-office-filter="department">'+options([...new Set(rows.map(row=>row.department).filter(Boolean))].sort(),filters.department)+'</select>')+
    field('Publishing status','<select data-office-filter="state">'+options(['Draft','Scheduled','Published','Hidden','Archived'],filters.state)+'</select>')+'</div>'+
    '<div class="editor-calendar" aria-label="Release calendar">'+['Sun','Mon','Tue','Wed','Thu','Fri','Sat'].map(day=>'<span class="tag">'+day+'</span>').join('')+
    '<span aria-hidden="true"></span>'.repeat(first)+calendar+'</div>'+
    '<div class="toolbar"><button class="quiet" data-office-clear>Clear filters</button></div>'+
    ledger(displayed,'No transmissions match these filters.',true);
}
function editElf(id) {
  const profile=(app.data.elf_profiles||[]).find(row=>row.id===id);
  if (!isParent()||!profile) return;
  openPanel('<h2>'+profileName(id)+'’s personnel record</h2><form class="stack" id="elf-profile" data-elf-id="'+id+'">'+
    Object.entries(elfFields).map(([key,label])=>field(label,'<input name="'+key+'" maxlength="500" value="'+safe(profile.stats[key])+'">')).join('')+
    '<button class="button">Save personnel record</button><p class="error" data-error role="alert"></p></form>');
}
function render() {
  const current=page();
  const assignment=(app.data.operations||[]).find(row=>row.label==='Household assignment');
  $('.brand small').textContent=assignment ? assignment.value.split(' · ')[0].toUpperCase()+' POST' : 'PRIVATE FAMILY POST';
  const nav={...pages};
  if (!lodgeOpen()) delete nav.lodge;
  $('#nav').innerHTML=Object.entries(nav).map(([id,name])=>'<a href="#'+id+'"'+(id===current?' aria-current="page"':'')+'>'+name+(id==='dispatch'&&app.role&&due().some(row=>!row.archived&&!app.read[row.id])?' <span class="unread-dot" aria-label="Unread dispatches"></span>':'')+'</a>').join('');
  $('#account').textContent=app.session?'Account':'Family sign-in';
  if (app.busy) { main.innerHTML='<div class="wrap"><p role="status">Connecting to the North Pole post…</p></div>'; return; }
  if (!app.role) {
    main.innerHTML='<section class="hero"><div class="hero-copy"><span class="eyebrow">Private family correspondence</span><h1>North Pole<br><em>Headquarters</em></h1>'+
      (app.error?'<p class="error">'+safe(app.error)+'</p>':'<p>Sign in to your household terminal to open the post.</p>')+
      (app.db?'<button class="button" data-account>'+ (app.session?'Manage account':'Sign in')+'</button>':'')+'</div></section>';
    return;
  }
  const controls=(app.familyPreview)?'<div class="preview-controls"><span class="tag">'+'Viewing as family'+'</span><label>Story clock (EST) <input id="story-clock" type="datetime-local" value="'+safe(app.clock)+'" required></label>'+
    (app.familyPreview?'<button class="quiet" data-exit-preview>Return to parent office</button>':'')+'</div>':'';
  const error=app.error?'<p class="error" role="alert">'+safe(app.error)+'</p>':'';
  main.innerHTML=current==='hq'?(app.familyPreview?'<div class="wrap preview-top">'+controls+'</div>':'')+hero()+(error||controls&&!app.familyPreview?'<div class="wrap">'+(app.familyPreview?'':controls)+error+'</div>':''):'<div class="wrap">'+controls+error+pageBody(current)+'</div>';
  updateCountdown();
}
compactBriefing.addEventListener('change',()=>{if(page()==='hq'&&!dialog.open) render();});
function openPanel(html) {
  panel.innerHTML=html;
  if (!dialog.open) dialog.showModal();
}
function field(label,html) { return '<label class="field">'+label+html+'</label>'; }
const inactivityMs=15*60*1000;
const pinLength=6;
const pinInput=(name)=>'<input name="'+name+'" type="password" inputmode="numeric" autocomplete="off" pattern="[0-9]{'+pinLength+'}" maxlength="'+pinLength+'" required>';
function clearanceEntry() {
  if(isParent()) {location.hash='office';return;}
  if(!app.sdk) return;
  openPanel('<span class="tag">North Pole seal</span><h2>Security clearance</h2><form class="stack" id="clearance-auth">'+
    field('Credential email','<input name="email" type="email" autocomplete="username" required>')+
    field('Passphrase','<input name="password" type="password" autocomplete="current-password" required>')+
    '<button class="button">Continue</button><p class="error" data-error role="alert"></p></form>');
}
function clearancePin(mode) {
  openPanel('<span class="tag">North Pole seal</span><h2>Security clearance</h2><form class="stack" id="clearance-pin" data-mode="'+mode+'">'+
    field(mode==='setup'?'Establish a six-digit clearance PIN':mode==='change'?'Current clearance PIN':'Six-digit clearance PIN',pinInput('pin'))+
    (mode==='unlock'?'':field(mode==='setup'?'Confirm PIN':'New PIN',pinInput('confirm')))+
    '<button class="button">'+(mode==='change'?'Save PIN':'Continue')+'</button><p class="error" data-error role="alert"></p></form>');
}
async function submitClearance(form,data) {
  if(form.id==='clearance-auth') {
    const config=window.HQ_CONFIG;
    const client=app.sdk.createClient(config.url,config.publishableKey,{
      auth:{persistSession:false,autoRefreshToken:true,detectSessionInUrl:false,storageKey:'north-pole-clearance'}
    });
    try {
      const login=checked(await client.auth.signInWithPassword({email:data.email.trim(),password:data.password}));
      const status=checked(await client.rpc('hq_clearance_status'));
      if(status==='denied') throw Error('Clearance credentials were not accepted.');
      if(!dialog.open || !form.isConnected) {void client.auth.signOut({scope:'local'});return;}
      app.pendingAdmin=client;
      app.pendingSession=login.session;
      clearancePin(status==='setup'?'setup':'unlock');
    } catch(error) {
      void client.auth.signOut({scope:'local'}).catch(()=>{});
      throw Error('Clearance credentials were not accepted.');
    }
    return;
  }
  const mode=form.dataset.mode;
  if(mode==='setup'&&data.pin!==data.confirm) throw Error('The PINs do not match.');
  const client=mode==='change'?app.adminClient:app.pendingAdmin;
  const result=client?checked(await client.rpc(mode==='change'?'hq_change_pin':'hq_unlock',mode==='change'
      ?{current_pin:data.pin,new_pin:data.confirm}:{pin:data.pin,establish:mode==='setup'})):'denied';
  if(result==='locked') throw Error('Clearance locked for 15 minutes. Try again later.');
  if(result==='changed') {dialog.close();tell('Clearance PIN changed.');return;}
  if(result!=='unlocked') throw Error('Clearance PIN was not accepted.');
  if(!dialog.open || !form.isConnected) {
    if(client) void client.rpc('hq_lock_clearance');
    return;
  }
  {
    if(client!==app.pendingAdmin) return;
    app.backgroundFamilySession=app.session;
    app.adminClient=client;
    app.pendingAdmin=null;
    app.session=app.pendingSession;
    app.pendingSession=null;
    app.db=client;
    app.busy=true;
    ++revision;
    app.data={};
  }
  app.role='parent';
  app.clearanceAt=Date.now();
  touchAt=0;
  scheduleClearanceLock();
  dialog.close();
  location.hash='office';
  await load();
}
let lockTimer,touchAt=0;
function scheduleClearanceLock() {
  clearTimeout(lockTimer);
  lockTimer=setTimeout(()=>{
    if(Date.now()-app.clearanceAt>=inactivityMs) void leaveOffice();
    else scheduleClearanceLock();
  },Math.max(0,inactivityMs-(Date.now()-app.clearanceAt)));
}
function touchClearance(event) {
  if(!event.isTrusted || app.role!=='parent') return;
  const time=Date.now();
  if(time-app.clearanceAt>=inactivityMs){void leaveOffice();return;}
  app.clearanceAt=time;
  if(time-touchAt<15000 || !app.adminClient) return;
  const client=app.adminClient;
  touchAt=time;
  void client.rpc('hq_touch_clearance').then(result=>{
    if(app.adminClient===client && !result.error && !result.data) void leaveOffice();
  }).catch(()=>{});
}
async function leaveOffice() {
  clearTimeout(lockTimer);
  const client=app.adminClient;
  app.adminClient=null;
  if(app.familyPreview) app.clock=app.beforeFamilyPreview;
  app.familyPreview=false;
  app.clearanceAt=0;
  if(dialog.open) dialog.close();
  location.hash='hq';
  if(!client)return;
  ++revision;
  app.data={};
  app.db=app.familyDb;
  app.session=app.backgroundFamilySession;
  app.role=null;
  app.busy=!!app.session;
  render();
  if(app.session) void load(true);
  await client.rpc('hq_lock_clearance').catch(()=>{});
  await client.auth.signOut({scope:'local'}).catch(()=>{});
}
function account() {
  if (app.session) {
    openPanel('<h2>Post account</h2><p>'+safe(app.session.user.email)+'</p><button class="button" data-logout>Sign out</button><p class="error" data-error role="alert"></p>');
  } else if (app.db) {
    openPanel('<h2>Family sign-in</h2><form class="stack" id="signin">'+field('Email','<input name="email" type="email" autocomplete="username" required>')+field('Password','<input name="password" type="password" autocomplete="current-password" required>')+'<button class="button">Sign in and remember this browser</button><p class="error" data-error role="alert"></p></form>');
  }
}
const addressees=['Santa','Snowflake and Dash'];
const postalOptions = selected => addressees.map(name=>'<option'+(name===selected?' selected':'')+'>'+name+'</option>').join('');
function visibleLetters() {
  const letters=app.data.santa_mail||[];
  if(app.role==='parent') return letters.filter(letter=>letter.sender_id===app.backgroundFamilySession?.user.id);
  return letters;
}
const releasedReplies = () => (app.data.postal_replies||[]).filter(row=>row.publish_at&&
  (app.role!=='parent'||new Date(row.publish_at)<=now())&&
  visibleLetters().some(letter=>String(letter.id)===String(row.letter_id)));
const postalStamp = time => dateFmt.format(new Date(time))+' · '+timeFmt.format(new Date(time))+' EST';
function santaCompose() {
  if (!app.role||!familyCanWrite()||!children().length) return;
  openPanel('<span class="tag">North Pole Postal Service</span><h2>Write a letter</h2><form class="stack" id="santa-mail">'+
    field('To','<select name="recipient">'+postalOptions('Santa')+'</select>')+
    field('From','<select name="child">'+children().map(child=>'<option>'+safe(child)+'</option>').join('')+'</select>')+
    field('Your letter','<textarea name="body" maxlength="2000" required></textarea>')+
    '<button class="button">Send letter</button><p class="error" data-error role="alert"></p></form>');
}
function mailbox() {
  const replies=releasedReplies();
  const letters=visibleLetters().filter(letter=>!app.familyPreview||new Date(letter.sent_at)<=now());
  openPanel('<span class="tag">North Pole Postal Service</span><h2>Family mailbox</h2>'+
    (familyCanWrite()?'<button class="button" data-compose>Write another letter</button>':'')+
    (letters.length?letters.map(letter=>{
      const thread=replies.filter(row=>String(row.letter_id)===String(letter.id));
      return '<section class="letter postal-thread"><span class="tag">Sent · '+postalStamp(letter.sent_at)+'</span><h3>'+safe(letter.child)+' to '+safe(letter.recipient||'Santa')+'</h3><p>'+safe(letter.body)+'</p>'+
        (thread.length?thread.map(row=>'<div class="postal-reply"><span class="tag">'+postalStamp(row.publish_at)+'</span><h3>From '+safe(row.author)+'</h3><p class="'+(row.author==='Santa'?'':'handwritten')+'">'+safe(row.author==='Santa'?row.body:mirror(row.body))+'</p></div>').join(''):'<small>Awaiting a reply.</small>')+'</section>';
    }).join(''):'<p>Your mailbox is ready for its first letter.</p>'));
  if (!app.familyPreview) {
    replies.forEach(row=>app.read['reply-'+row.id]=true);
    local.set('read',app.read);
  }
}
function santaInbox() {
  if (!isParent()) return;
  const messages=app.data.santa_mail||[];
  openPanel('<span class="tag">North Pole Postal Service</span><h2>Parent inbox</h2>'+(messages.length?messages.map(letter=>{
    const id=safe(letter.id);
    const replies=(app.data.postal_replies||[]).filter(row=>String(row.letter_id)===String(letter.id));
    return '<section class="letter postal-thread"><span class="tag">'+postalStamp(letter.sent_at)+'</span><h3>'+safe(letter.child)+' to '+safe(letter.recipient||'Santa')+'</h3><p>'+safe(letter.body)+'</p>'+
      replies.map(row=>'<div class="postal-reply"><span class="tag">'+(row.publish_at?(new Date(row.publish_at)<=now()?'Delivered · ':'Scheduled · ')+postalStamp(row.publish_at):'Draft')+'</span><p>'+safe(row.body)+'</p><button class="quiet" data-reply-to="'+id+'" data-reply-id="'+safe(row.id)+'">Edit reply</button></div>').join('')+
      '<button class="quiet" data-reply-to="'+id+'">Write reply</button></section>';
  }).join(''):'<p>No letters have arrived from the family yet.</p>'));
}
function replyEditor(letterId,replyId) {
  if(!isParent()) return;
  const letter=(app.data.santa_mail||[]).find(row=>String(row.id)===letterId);
  if(!letter) return;
  const reply=(app.data.postal_replies||[]).find(row=>String(row.id)===replyId&&String(row.letter_id)===letterId);
  openPanel('<h2>Reply to '+safe(letter.child)+'</h2><section class="letter"><p>'+safe(letter.body)+'</p></section><form class="stack" id="postal-reply" data-letter-id="'+safe(letterId)+'" data-reply-id="'+safe(reply?.id)+'">'+
    field('From','<select name="author">'+postalOptions(reply?.author||letter.recipient||'Santa')+'</select>')+
    field('Reply','<textarea name="body" maxlength="4000" required>'+safe(reply?.body)+'</textarea>')+
    field('Release date and time (EST)','<input name="publish_at" type="datetime-local" value="'+inputDate(reply?.publish_at||now())+'" required>')+
    '<div class="toolbar"><button class="quiet" value="draft">Save draft</button><button class="quiet" value="schedule">Schedule reply</button><button class="button" value="release">Send now</button></div><p class="error" data-error role="alert"></p></form>');
}
function nightlyEditor() {
  if (!isParent()) return;
  openPanel('<h2>Nightly elf observations</h2><p>Only changed observations get a new report date.</p><form class="stack" id="nightly-observations">'+
    (app.data.family_tracking||[]).map((row,index)=>field(safe(row.child)+(row.reported_on?' · Last report '+dateFmt.format(new Date(row.reported_on+'T12:00:00-05:00')):''),
      '<textarea name="report-'+index+'" maxlength="2000">'+safe(row.observation)+'</textarea>')).join('')+
    '<button class="button">Save observations</button><p class="error" data-error role="alert"></p></form>');
}
function editor(id,initialKind='Santa') {
  if (!isParent()) return;
  const row=all().find(item=>item.id===id) || {title:'',body:'',kind:initialKind,status:'draft',publish_at:now(),lodge:false};
  openPanel('<h2>'+ (id?'Edit transmission':'Write transmission')+'</h2><form class="stack" id="transmission" data-id="'+(id||'')+'">'+
    field('Title','<input name="title" maxlength="160" value="'+safe(row.title)+'" required>')+
    field('Type','<select name="kind">'+Object.keys(kinds).map(kind=>'<option'+(kind===row.kind?' selected':'')+'>'+kind+'</option>').join('')+'</select>')+
    field('Message','<textarea name="body" maxlength="6000" required>'+safe(row.body)+'</textarea>')+
    field('Release date and time (EST)','<input name="publish_at" type="datetime-local" value="'+inputDate(row.publish_at)+'" required>')+
    field('Publishing state','<select name="status"><option value="draft">Draft · parent only</option><option value="hidden" '+(row.status==='hidden'?'selected':'')+'>Hidden · withdrawn from family</option><option value="scheduled" '+(row.status==='scheduled'?'selected':'')+'>Schedule · visible after release</option></select>')+
    ['department','priority','case_no','signature','investigation','action'].map(key=>field(({department:'Department',priority:'Priority',case_no:'Case number',signature:'Signature',investigation:'Investigation status',action:'Corrective action'})[key],'<input name="'+key+'" maxlength="500" value="'+safe(row[key])+'">')).join('')+
    field('Mission end date (optional)','<input type="date" name="mission_ends_on" value="'+safe(row.mission_ends_on)+'">')+
    field('Recognition from Santa (missions)','<input name="mission_recognition" maxlength="500" value="'+safe(row.mission_recognition)+'">')+
    '<label><input name="completed" type="checkbox" '+(row.completed?'checked':'')+'> Mark mission completed</label><label><input name="archived" type="checkbox" '+(row.archived?'checked':'')+'> File in archive</label><label><input name="lodge" type="checkbox" '+(row.lodge?'checked':'')+'> Field operations</label>'+field('Field branch name (optional)','<input name="field_name" maxlength="120" value="'+safe(row.field_name)+'">')+'<div class="toolbar"><button class="button">Save transmission</button><button class="quiet" name="release" value="now">Publish now</button><button class="quiet" name="release" value="schedule">Schedule for selected time</button></div>'+(id?'<button type="button" class="quiet" data-preview-post="'+id+'">Preview saved post</button><button type="button" class="quiet" data-delete-post="'+id+'">Delete transmission</button>':'')+'<p class="error" data-error role="alert"></p></form>');
}
function tracking(child) {
  if (!isParent()||!children().includes(child)) return;
  const row=(app.data.family_tracking||[]).find(record=>record.child===child)||{};
  openPanel('<h2>'+safe(child)+'’s record</h2><form class="stack" id="tracking" data-child="'+safe(child)+'">'+
    field('Nice List status','<input name="nice" maxlength="120" required value="'+safe(row.nice)+'">')+
    field('Gift production stage','<input name="stage" maxlength="120" required value="'+safe(row.stage)+'">')+
    field('Household observation · visible to family','<textarea name="observation" maxlength="2000">'+safe(row.observation)+'</textarea>')+
    field('Honorary badge override (blank to use rotation)','<input name="badge_override" maxlength="120" value="'+safe(row.badge_override)+'">')+
    field('Positive recognition','<textarea name="recognition" maxlength="2000">'+safe(row.recognition)+'</textarea>')+
    field('Overall gift percentage override (leave blank for stage average)','<input type="number" name="production_percent" min="0" max="100" value="'+safe(row.production_percent)+'">')+
    field('Age','<input name="age" type="number" min="0" max="120" required value="'+row.age+'">')+
    Object.entries(stages).map(([key,label])=>field(label+' (%)','<input type="number" name="'+key+'" min="0" max="100" required value="'+row[key]+'">')).join('')+
    '<button class="button">Save family record</button><p class="error" data-error role="alert"></p></form>');
}
function operation(label) {
  const row=(app.data.operations||[]).find(item=>item.label===label);
  if (!isParent()||!row) return;
  const preset=householdStatuses[label];
  const current=householdValue(label);
  const custom=!!preset&&!Object.hasOwn(preset.choices,current);
  const controls=preset
    ? field('Status','<select name="preset">'+Object.keys(preset.choices).map(value=>'<option '+(value===current?'selected':'')+'>'+safe(value)+'</option>').join('')+
      '<option value="custom" '+(custom?'selected':'')+'>Custom status</option></select>')+
      field('Custom status','<input name="value" maxlength="120" value="'+safe(custom?current:'')+'">')
    : field('Current value (leave blank to resume automatic metrics where available)','<textarea name="value" maxlength="1000">'+safe(row.value)+'</textarea>');
  openPanel('<h2>'+safe(preset?.label||label)+'</h2><form class="stack" id="operation" data-label="'+safe(label)+'">'+controls+
    '<button class="button">Save operational record</button><p class="error" data-error role="alert"></p></form>');
}
const mirror = text => text.replace(/E/g,'Ǝ').replace(/e/g,'ǝ');
function showPost(row) {
  const handwritten=row.kind==='Elf note';
  const picture=row.lodge?'lodge':row.kind==='Santa'?'santa':handwritten||row.kind==='Incident'?'elves':row.kind==='Alert'&&/sleigh/i.test(row.title)?'sleigh':'dispatch';
  const metadata=[['Classification',row.lodge?'Restricted field dispatch':row.kind==='Santa'?'Family correspondence':'Internal'],['Case',row.case_no],['Department',row.department],['Priority',row.priority],['Investigation',row.investigation],['Corrective action',row.action],['Recognition',row.mission_recognition],['Filed by',row.signature]];
  openPanel((picture?'<div class="letter-illustration" style="--picture:var(--'+picture+')"></div>':'')+'<section class="letter"><span class="tag">'+safe(row.kind)+' · '+dateFmt.format(new Date(row.publish_at))+'</span><h2>'+safe(row.title)+'</h2><p class="'+(handwritten?'handwritten':'')+'">'+safe(handwritten?mirror(row.body):row.body)+'</p>'+
    (handwritten?'':'<dl>'+metadata.filter(([,value])=>value).map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+safe(value)+'</dd></div>').join('')+'</dl>')+'</section>');
}
function saveClock(value) {
  app.clock=value; render();
}
document.addEventListener('click',async event=>{
  const category=event.target.closest('a[data-category]');
  if (category && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) nextFilter=category.dataset.category;
  const button=event.target.closest('button');
  if (!button) return;
  const {account:open,filter,read,edit,track,logout}=button.dataset;
  if (button.id==='account'||open!==undefined) account();
  if (button.hasAttribute('data-clearance')) clearanceEntry();
  if (button.hasAttribute('data-leave-office')) leaveOffice();
  if (button.hasAttribute('data-change-pin')&&isParent()) clearancePin('change');
  if (filter) {
    app.filter=filter; render();
    main.querySelector('[data-filter="'+filter+'"]')?.focus();
  }
  if (read) {
    const row=due().find(item=>item.id===Number(read));
    if (row) { if(!app.familyPreview) {app.read[row.id]=true;local.set('read',app.read);} showPost(row); }
  }
  if (edit) editor(edit==='new'?null:Number(edit));
  if (track) tracking(track);
  if (button.dataset.operation) operation(button.dataset.operation);
  if (button.hasAttribute('data-compose')) santaCompose();
  if (button.hasAttribute('data-inbox')) santaInbox();
  if (button.hasAttribute('data-mailbox')) mailbox();
  if (button.hasAttribute('data-nightly')) nightlyEditor();
  if (button.dataset.replyTo) replyEditor(button.dataset.replyTo,button.dataset.replyId);
  if (button.dataset.missionDone&&familyCanWrite()) {
    button.disabled=true;
    try {
      const id=Number(button.dataset.missionDone);
      const mission=due().find(row=>row.id===id&&row.kind==='Mission'&&!row.archived);
      if (!mission) throw Error('Mission unavailable.');
      checked(await app.db.rpc('complete_family_mission',{post_id:id}));
      await load();
      tell('Mission marked complete.');
    } catch(error) {tell(error.message);button.disabled=false;}
  }
  if (isParent()&&button.dataset.fieldRelease) {
    button.disabled=true;
    try {
      const released=button.dataset.fieldRelease==='yes';
      checked(await app.db.rpc('set_field_release',{released}));
      await load();
      tell(released?'Field release authorized.':'Field release closed.');
    } catch(error){tell(error.message);button.disabled=false;}
  }
  if (button.dataset.createKind) editor(null,button.dataset.createKind);
  if (button.dataset.elf) editElf(button.dataset.elf);
  if (isParent()&&button.hasAttribute('data-office-date')) {app.officeFilters.date=button.dataset.officeDate;render();}
  if (isParent()&&button.hasAttribute('data-office-clear')) {app.officeFilters=initialOfficeFilters();render();}
  if (isParent()&&button.hasAttribute('data-family-preview')) {
    app.beforeFamilyPreview=app.clock;
    app.clock=(app.officeFilters.date||dateKey(new Date()))+'T08:00';
    app.familyPreview=true;location.hash='hq';render();
  }
  if (button.hasAttribute('data-exit-preview')&&app.role==='parent') {
    app.familyPreview=false;app.clock=app.beforeFamilyPreview;location.hash='office';render();
  }
  if (button.dataset.previewPost&&isParent()) {
    const record=all().find(row=>row.id===Number(button.dataset.previewPost));
    if (record) showPost(record);
  }
  if (button.dataset.deletePost&&isParent()) {
    openPanel('<h2>Delete this transmission?</h2><p>It will be removed from both the office and family post.</p><button class="button" data-confirm-delete="'+Number(button.dataset.deletePost)+'">Permanently delete</button><p class="error" data-error role="alert"></p>');
  }
  if (button.dataset.confirmDelete&&isParent()) {
    button.disabled=true;
    try {
      const id=Number(button.dataset.confirmDelete);
      checked(await app.db.from('transmissions').delete().eq('id',id).select('id').single());
      dialog.close();
      await load();
      tell('Transmission deleted.');
    } catch(error) { panel.querySelector('[data-error]').textContent=error.message; button.disabled=false; }
  }
  if (logout!==undefined && app.db) {
    button.disabled=true;
    try { if(app.adminClient) await leaveOffice(); checked(await app.db.auth.signOut({scope:'local'})); dialog.close(); }
    catch (error) { panel.querySelector('[data-error]').textContent=error.message; button.disabled=false; }
  }
});
document.addEventListener('change',async event=>{
  const input=event.target;
  if (isParent()&&input.dataset.officeFilter) {
    app.officeFilters[input.dataset.officeFilter]=input.value;
    render();
  }
  if ((app.familyPreview) && input.id==='story-clock'  && input.value && input.checkValidity()) {saveClock(input.value); return;}
});
document.addEventListener('submit',async event=>{
  const form=event.target;
  if (!['clearance-auth','clearance-pin','signin','transmission','tracking','operation','elf-profile','santa-mail','postal-reply','nightly-observations'].includes(form.id)) return;
  event.preventDefault();
  const button=form.querySelector('button');
  const errorBox=form.querySelector('[data-error]');
  button.disabled=true; errorBox.textContent='';
  const data=Object.fromEntries(new FormData(form));
  try {
    if (['clearance-auth','clearance-pin'].includes(form.id)) {
      await submitClearance(form,data);
      return;
    }
    if (form.id==='signin') {
      checked(await app.db.auth.signInWithPassword({email:data.email.trim(),password:data.password}));
    } else if (form.id==='santa-mail' && app.role && familyCanWrite()) {
      const body=data.body.trim();
      if (!body || !children().includes(data.child)) throw Error('Choose a sender and write a letter.');
      checked(await app.db.from('santa_mail').insert({child:data.child,recipient:data.recipient,body}));
    } else if (isParent() && form.id==='postal-reply') {
      const body=data.body.trim();
      if(!body) throw Error('Write a reply first.');
      const publish_at=event.submitter?.value==='release'?now().toISOString():event.submitter?.value==='schedule'?toEastern(data.publish_at):null;
      const payload={letter_id:form.dataset.letterId,author:data.author,body,publish_at};
      const id=form.dataset.replyId;
      if(id) checked(await app.db.from('postal_replies').update(payload).eq('id',id).select('id').single());
      else checked(await app.db.from('postal_replies').insert(payload));
    } else if (isParent() && form.id==='nightly-observations') {
      const changes=(app.data.family_tracking||[]).flatMap((row,index)=>{
        const observation=data['report-'+index].trim();
        return observation===row.observation?[]:[{...row,observation,reported_on:observation?dateKey(now()):null}];
      });
      if(changes.length) checked(await app.db.rpc('update_family_observations',{
        reports:changes.map(({child,observation})=>({child,observation}))
      }));
    } else if (isParent() && form.id==='transmission') {
      const id=Number(form.dataset.id);
      const payload={title:data.title.trim(),body:data.body.trim(),kind:data.kind,status:data.status,publish_at:toEastern(data.publish_at),lodge:data.lodge==='on',field_name:data.field_name.trim(),archived:data.archived==='on',completed:data.kind==='Mission'&&data.completed==='on',department:data.department,priority:data.priority,case_no:data.case_no,signature:data.signature,investigation:data.investigation,action:data.action};
      payload.mission_ends_on=data.kind==='Mission'?(data.mission_ends_on||null):null;
      if(payload.mission_ends_on && payload.mission_ends_on<dateKey(payload.publish_at)) throw Error('The end date must be on or after the release date.');
      payload.mission_recognition=data.kind==='Mission'?data.mission_recognition.trim():'';
      if (event.submitter?.value==='now') {payload.status='scheduled';payload.publish_at=now().toISOString();}
      if (event.submitter?.value==='schedule') payload.status='scheduled';
      if (!payload.title||!payload.body) throw Error('A title and message are required.');
      if (id) {
        checked(await app.db.from('transmissions').update(payload).eq('id',id).select('id').single());
      } else { checked(await app.db.from('transmissions').insert(payload).select('id').single()); }
    } else if (isParent() && form.id==='tracking') {
      const child=form.dataset.child;
      const previous=app.data.family_tracking.find(row=>row.child===child);
      const observation=data.observation.trim();
      const payload={child,badge_track:previous.badge_track??null,age:Number(data.age),reported_on:observation===previous.observation?previous.reported_on:observation?dateKey(now()):null,production_percent:data.production_percent===''?null:Number(data.production_percent),recognition:data.recognition.trim(),badge_override:data.badge_override.trim(),...Object.fromEntries(Object.keys(stages).map(key=>[key,Number(data[key])])),nice:data.nice.trim(),stage:data.stage.trim(),observation:data.observation.trim()};
      if (!payload.nice||!payload.stage) throw Error('Enter the Nice List status and production stage.');
      checked(await app.db.from('family_tracking').upsert(payload).select('child').single());
    } else if (isParent() && form.id==='elf-profile') {
      const id=form.dataset.elfId;
      const stats=Object.fromEntries(Object.keys(elfFields).map(key=>[key,data[key].trim()]));
      checked(await app.db.from('elf_profiles').update({stats}).eq('id',id).select('id').single());
    } else if (isParent() && form.id==='operation') {
      const label=form.dataset.label;
      const value=data.preset&&data.preset!=='custom'?data.preset:data.value.trim();
      if(data.preset&&!value) throw Error('Enter a custom status.');
      checked(await app.db.from('operations').update({value}).eq('label',label).select('label').single());
    } else {throw Error('Parent access required.');}
    dialog.close();
    if (form.id!=='signin') {
      await load();
      tell(form.id==='santa-mail'?'Letter delivered to the North Pole Postal Service.':'Changes saved.');
    } else if (!app.busy) render();
  } catch(error) {errorBox.textContent=error.message;}
  finally {button.disabled=false;}
});
addEventListener('hashchange',()=>{
  if(app.role==='parent'&&!app.familyPreview&&location.hash!=='#office') {void leaveOffice();return;}
  app.filter=nextFilter;nextFilter='All';render();window.scrollTo(0,0);
});
dialog.addEventListener('close',()=>{
  if(app.pendingAdmin) {
    const client=app.pendingAdmin;
    app.pendingAdmin=null;
    app.pendingSession=null;
    void client.auth.signOut({scope:'local'}).catch(()=>{});
  }
  if(!app.busy) render();
});
for(const event of ['pointerdown','keydown','wheel','touchstart']) addEventListener(event,touchClearance,{passive:true,capture:true});
function updateCountdown() {
  const readout=$('#countdown');
  const clock=$('#hq-time');
  if(clock) clock.textContent=dashboardDate.format(now())+' · '+timeFmt.format(now())+' EST';
  if (!readout) return;
  const today=now();
  const year=Number(inputDate(today).slice(0,4));
  let target=Date.parse(year+'-12-25T00:00:00-05:00');
  if (today.getTime()-target>=86400000) target=Date.parse((year+1)+'-12-25T00:00:00-05:00');
  const minutes=Math.max(0,Math.ceil((target-today)/60000));
  readout.textContent=minutes ? Math.floor(minutes/1440)+'d '+Math.floor(minutes%1440/60)+'h '+minutes%60+'m to Christmas' : 'Christmas Day';
}
setInterval(updateCountdown,15000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&app.session&&!dialog.open) load();});
if ('serviceWorker' in navigator && location.protocol==='https:') navigator.serviceWorker.register('./sw.js').catch(()=>{});

setInterval(()=>{if(app.role&&!dialog.open&&!document.hidden) load();},60000);
render();
connect();

const snow=$('#snow');
const context=snow.getContext('2d');
const effects=$('#effects');
const reduced=matchMedia('(prefers-reduced-motion: reduce)');
let motion=local.get('motion',!reduced.matches), width,height,flakes=[], glitter=[],frame=0,last=0,lastScroll=0;
function resize() {
  const ratio=Math.min(devicePixelRatio || 1,2);
  width=innerWidth;height=innerHeight;
  snow.width=Math.round(width*ratio);snow.height=Math.round(height*ratio);
  context.setTransform(ratio,0,0,ratio,0,0);
  flakes=Array.from({length:width<640?44:85},()=>({x:Math.random()*width,y:Math.random()*height,r:.5+Math.random()*1.9,v:.28+Math.random()*.7,alpha:.23+Math.random()*.55}));
}
function animate(time) {
  const dt=Math.min((time-last)/16.7||1,3); last=time;
  context.clearRect(0,0,width,height);
  context.fillStyle='#f5f2e8';
  for(const flake of flakes) {
    flake.x=(flake.x+width+Math.sin(flake.y/68)*dt*.33)%width;
    flake.y=(flake.y+dt*flake.v)%(height+5);
    context.globalAlpha=flake.alpha; context.beginPath(); context.arc(flake.x,flake.y,flake.r,0,Math.PI*2);context.fill();
  }
  context.fillStyle='#ffe3a4';
  glitter=glitter.filter(particle=>particle.life>0);
  for(const particle of glitter) {
    particle.life-=dt; particle.y-=.42*dt; context.globalAlpha=Math.max(0,particle.life/45)*.6;
    context.fillStyle=particle.silver?'#e2edff':'#ffe3a4'; context.fillRect(particle.x,particle.y,particle.r,particle.r);
  }
  context.globalAlpha=1;
  frame=requestAnimationFrame(animate);
}
function effectsState() {
  effects.textContent=motion?'Snow on':'Snow off';
  effects.setAttribute('aria-pressed',String(motion));
  cancelAnimationFrame(frame);context.clearRect(0,0,width,height);last=0;glitter=[];
  if(motion) frame=requestAnimationFrame(animate);
}
if(context) {
  resize();effectsState();
  addEventListener('resize',resize);
  addEventListener('scroll',()=>{
    if(!motion||performance.now()-lastScroll<38) return;
    lastScroll=performance.now();
    for(let i=0;i<3;i++) glitter.push({x:Math.random()*width,y:Math.random()*height,r:1+Math.random()*1.7,life:20+Math.random()*24,silver:Math.random()<.3});
  },{passive:true});
  effects.addEventListener('click',()=>{motion=!motion;local.set('motion',motion);effectsState();});
  reduced.addEventListener('change',event=>{if(event.matches){motion=false;effectsState();}});
} else effects.hidden=true;
})();
