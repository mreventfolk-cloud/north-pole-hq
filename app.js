(() => {
"use strict";
const $ = selector => document.querySelector(selector);
const main = $('#main');
const dialog = $('#dialog');
const panel = $('#dialog-content');
const preview = false;
const previewStoragePrefix=preview?'north-pole-hq-junior-uat-v1-':'north-pole-hq-v1-';
const children = () => (app.data.family_tracking || []).map(row=>row.child);
const stages = {manufacturing:'Manufacturing',quality:'Quality assurance',wrapping:'Santa sack packing',loading:'Sleigh loading',readiness:'Delivery readiness'};
const kinds = {Santa:'Santa’s letters', Memo:'Corporate memos', Incident:'Incident reports', Mission:'Daily missions', Alert:'Security alerts', 'Elf note':'Handwritten elf notes'};
const pages = {hq:'Headquarters', dispatch:'Dispatch', mission:'Missions', workshop:'Workshop', personnel:'Elves', sleigh:'Sleigh', archive:'Archive', junior:'Junior Division', lodge:'Field post'};
const local = {
  get(key, fallback) { try { return JSON.parse(localStorage.getItem(previewStoragePrefix+key)) ?? fallback; } catch { return fallback; } },
  remove(key) { try {localStorage.removeItem(previewStoragePrefix+key);} catch { /* Storage is optional. */ } },
  set(key, value) { try { localStorage.setItem(previewStoragePrefix+key,JSON.stringify(value)); } catch { /* Keep the active session usable. */ } }
};
const initialPreviewClock='2026-12-04T08:00';
const initialOfficeFilters=()=>({date:'',kind:'',department:'',state:''});
const previewSample=()=>structuredClone(preview.sample);
const compactBriefing=matchMedia('(max-width:670px)');
let app = {db:null, session:null, role:preview ? 'family' : null,
  data:preview ? local.get('family-post-data',null)||previewSample() : {}, 
  read:local.get('read',{}),
  clock:local.get('family-post-clock',initialPreviewClock), officeFilters:initialOfficeFilters(), filter:'All', busy:!preview, error:null};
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
const now = () => preview || app.familyPreview ? new Date(toEastern(app.clock)) : new Date();
const safe = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const familyCanWrite=()=>!app.familyPreview||!!preview;
const isParent = () => app.role === 'parent' && !app.familyPreview;
const all = () => [...(app.data.transmissions || [])].sort((a,b)=>new Date(b.publish_at)-new Date(a.publish_at)||b.id-a.id);
const due = () => {
  // Production family queries use the database clock and RLS.
  if (!preview && app.role!=='parent') return all();
  return all().filter(row => row.status==='scheduled' && new Date(row.publish_at)<=now() && (!row.lodge || (row.field_released_at && new Date(row.field_released_at)<=now())));
};
const lodgeOpen = () => due().some(row=>row.lodge);
const fieldName = () => safe(due().find(row=>row.lodge && row.field_name)?.field_name || 'Field Post');
const page = () => {
  const hash = location.hash.slice(1);
  return (Object.hasOwn(pages,hash) && (hash!=='lodge'||lodgeOpen()) && (hash!=='junior'||juniorReleased())) || (hash==='office' && isParent()) ? hash : 'hq';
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
    await juniorRefresh().catch(()=>null);
    if(sequence===revision&&app.session?.user.id===user) app.error=null;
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
  return '<article class="entry" data-render-key="post-'+row.id+'"><div class="date">'+dateFmt.format(new Date(row.publish_at))+'<br>'+timeFmt.format(new Date(row.publish_at))+' EST</div><div class="entry-body"><span class="tag">'+safe(row.kind)+(row.lodge?' · Lodge operations':'')+(edit?' · '+publishingState(row)+(row.archived?' · Archived':''):(!app.read[row.id]?' · Unread':''))+'</span><h3>'+safe(row.title)+'</h3><p>'+safe(row.kind==='Elf note'?mirror(row.body.slice(0,152))+(row.body.length>152?'…':''):row.body.length>155?row.body.slice(0,152)+'…':row.body)+'</p></div><button class="quiet" data-'+(edit?'edit':'read')+'="'+row.id+'" aria-label="'+(edit?'Edit ':'Read ')+safe(row.title)+'">'+(edit?'Edit':'Read')+'</button></article>';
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
const annualGiftTarget=9600000000;
const worldwideChildren=2400000000;
const productionDays=[4,7,10,13,16,19,21,23,24];
const productionPath=(time,points)=>{
  const year=inputDate(time).slice(0,4);
  const dates=productionDays.map(day=>Date.parse(year+'-12-'+String(day).padStart(2,'0')+'T06:00:00-05:00'));
  const slot=dates.findIndex(date=>date>time);
  if(slot===0)return points[0];
  if(slot===-1)return points.at(-1);
  const fraction=(time-dates[slot-1])/(dates[slot]-dates[slot-1]);
  return points[slot-1]+(points[slot]-points[slot-1])*fraction;
};
const openingWorkstreams=[
  [35,10,0,0,5],
  [45,15,0,0,10],
  [52,20,0,0,10]
];
const laterWorkstreams=[
  [65,25,5,0,25],[83,50,25,0,42],[94,72,41,4,43],
  [98,86,57,15,47],[100,94,73,32,48],[100,98,90,55,57],
  [100,100,98,82,70],[100,100,100,100,100]
];
const productionOverride=value=>value==null||String(value).trim()===''?null:percent(value);
function giftProgress(child,time=now()){
  const override=productionOverride(child.production_percent);
  const keys=Object.keys(stages);
  if(override!==null || child.christmas_list_status!=='received'){
    const values=Object.fromEntries(keys.map(key=>[key,percent(child[key])]));
    return {values,stage:child.stage,overall:override??Math.round(keys.reduce((sum,key)=>sum+values[key],0)/keys.length)};
  }
  const track=Math.max(0,Math.min(2,(Number(child.badge_track)||children().indexOf(child.child)+1)-1));
  const initial=openingWorkstreams[track];
  const values=Object.fromEntries(keys.map((key,index)=>{
    const points=laterWorkstreams.map((row,milestone)=>{
      const spacing=[0,0,1,1,1,1,1,0][milestone];
      const gap=[0,2,4][track]*spacing;
      return percent(row[index]+gap);
    });
    // Preserve a monotonic path even when some workstreams start earlier than others.
    points.unshift(initial[index]);
    for(let i=1;i<points.length;i++)points[i]=Math.max(points[i-1],points[i]);
    return [key,Math.floor(productionPath(time,points))];
  }));
  const mean=keys.reduce((sum,key)=>sum+values[key],0)/keys.length;
  const overall=mean<100?Math.min(99,Math.round(mean)):100;
  const stage=keys.every(key=>values[key]===100)?'Ready for delivery':values.loading>=32?'Sleigh loading':values.wrapping>=25?'Santa sack packing':
    values.quality>=25?'Quality assurance':values.manufacturing>=45?'Workshop Assembly':'Materials Gathered';
  return {overall,values,stage};
}
const productionPercent=child=>giftProgress(child).overall;
function worldwideProduction(time,disruptions){
  const made=Math.floor(productionPath(time,[6243817592,6716924987,7394816234,8163457081,8837362943,9314023679,9502173647,annualGiftTarget,annualGiftTarget]));
  const packed=Math.floor(productionPath(time,[2883746291,3837201465,4796128739,5764197082,6718294621,7875416438,8833649172,9408372142,annualGiftTarget]));
  const openingQa=184629385;
  const qa=Math.min(made-packed,Math.max(0,Math.round(productionPath(time,[openingQa,209351841,175047591,193405284,151298171,112870543,71145391,9747059,0])*(1+disruptions*.07))));
  const waitingForPacking=made-qa-packed;
  const hour=Math.floor(Number(time)/3600000);
  const wave=Math.sin(hour/3.82);
  const sway=Math.sin(hour/12.72);
  const year=inputDate(time).slice(0,4);
  const start=Date.parse(year+'-12-04T06:00:00-05:00');
  const since=Math.max(0,(time-start)/3600000);
  const variation=(amplitude,period)=>Math.round(amplitude*Math.sin(since/period));
  return {made,packed,qa,waitingForPacking,cookies:12847280+variation(219000,4.3)+variation(315000,15.9),
    cocoa:57+variation(9,4.1)+variation(7,18),productivity:87+(since<1?0:Math.round(wave*2+sway))-Math.min(12,disruptions*3)};
}
const profileName = id => id==='snowflake' ? 'Snowflake' : 'Dash';
const operationsData = () => app.data.operations || [];
const operationLabel = label => ({
  'Gifts wrapped':'Gifts packed','Gifts awaiting wrapping':'Gifts awaiting packing','Wrapping stations online':'Packing stations online'
})[label]||label;
const listChoices={unknown:'Awaiting update',waiting:'Waiting on list',received:'List received',overdue:'Waiting on list · OVERDUE'};
const op = label => operationsData().find(row=>row.label===label)?.value;
const formatCount = value => Number(value).toLocaleString('en-US');
const isIncident = row => row.kind==='Incident'||row.kind==='Alert';
const isOpen = row => isIncident(row) && /^(open|active|monitoring|investigating)$/i.test(row.investigation) &&
  (!['FW26-PIP','FW26-CAKE'].includes(row.case_no)||!due().some(post=>post.case_no==='FW26-ALUMNI'&&!post.archived));
const meterMarkup = (label,value) => '<progress aria-label="'+safe(label)+'" value="'+percent(value)+'" max="100"></progress>';
const compactCount=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2});
const productionIncidents=rows=>{
  const seen=new Set();
  return rows.filter(row=>!row.archived&&!row.lodge&&(isIncident(row)||row.case_no)).filter(row=>{
    const key=row.case_no||row.id;
    if(seen.has(key))return false;
    seen.add(key);
    return isOpen(row)&&/workshop safety|toy engineering|gift distribution|quality assurance|merry operations/i.test(row.department||'');
  }).length;
};
function metrics(area,summary=false){
  const time=now();
  const disruptions=productionIncidents(due());
  const stock=worldwideProduction(time,disruptions);
  const count=value=>summary?compactCount.format(value):formatCount(value);
  const pct=value=>(value>=100?100:Math.min(99,Math.round(value)))+'%';
  const day=seasonDay();
  const loading=Math.min(stock.packed/annualGiftTarget*100,productionPath(time,[12,21,34,45,57,70,84,96,100]));
  const metricsByArea={
    Workshop:[
      ['Gifts manufactured',count(stock.made)],['Gifts awaiting QA',count(stock.qa)],
      ['Gifts packed',count(stock.packed)],['Gifts awaiting packing',count(stock.waitingForPacking)],
      ['Workshop productivity',pct(stock.productivity)],['Cookie inventory',count(stock.cookies)+' tins'],
      ['Hot cocoa reserves',pct(stock.cocoa)],['Production disruptions',String(disruptions)],
      ...(!summary?[['Children registered worldwide',count(worldwideChildren)],['Annual gift target',count(annualGiftTarget)],
        ['Manufacturing complete',pct(stock.made/annualGiftTarget*100)],['Packing complete',pct(stock.packed/annualGiftTarget*100)]]:[])
    ],
    Sleigh:[
      ['Sleigh loading',pct(loading)],['Delivery readiness',pct(Math.min(loading,79+day+1))],
      ['Reindeer readiness',pct(Math.min(100,79+day+1))],['Christmas magic reserves',pct(Math.min(100,65+day*2))],
      ...(!summary?[['Packed gifts staged in warehouse',count(stock.packed-Math.min(stock.packed,Math.floor(annualGiftTarget*loading/100)))]]:[])
    ]
  };
  return metricsByArea[area];
}
function metricTable(area,summary=false) {
  return '<div class="metric-grid">'+metrics(area,summary).map(([label,value])=>'<div><span>'+safe(label)+'</span><strong>'+safe(value)+'</strong>'+
    (/^\d+%$/.test(value)?meterMarkup(label,parseInt(value,10)):'')+'</div>').join('')+'</div>'+
    (!summary?'<p class="tag">Worldwide operations · '+dateFmt.format(now())+' · '+timeFmt.format(now())+' EST</p>':'');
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
    const mentioned=due().find(row=>!row.archived && isIncident(row) && !/^FW26-/.test(row.case_no||'') && new RegExp('\\b'+profileName(id)+'\\b','i').test(row.title+' '+row.body));
    const featured=['hours','overtime','pay','cocoa','investigations','pto','approved','denied','recognition'];
    const value=key=>safe(stats[key]);
    return '<article class="elf-profile" data-render-key="elf-'+id+'">'+
    '<div class="elf-portrait '+id+'" role="img" aria-label="Portrait of '+profileName(id)+'"></div><div class="elf-info">'+
    '<span class="tag">'+safe(stats.employee)+'</span><h3>'+profileName(id)+'</h3>'+(expanded?elfPersonal(id):'')+'<p>'+safe(stats.title)+'</p><p class="duty">'+safe(stats.duty)+'</p>'+
    '<p>'+safe(stats.activity)+'</p><dl class="crew-stats">'+featured.map(key=>'<div><dt>'+elfFields[key]+'</dt><dd>'+value(key)+'</dd></div>').join('')+'</dl><details data-render-key="personnel" '+(expanded?'open':'')+'><summary>Personnel record</summary><dl>'+
    Object.entries(elfFields).filter(([key])=>!['employee','title','duty','activity',...featured].includes(key)).map(([key,label])=>'<div><dt>'+label+'</dt><dd>'+safe(stats[key])+'</dd></div>').join('')+
    '</dl></details>'+(expanded?elfQualifications(id)+elfActivity(id):'')+(mentioned?quickPost(mentioned):'')+'</div></article>';
  }).join('')+'</div>';
}
const academyStages=[
  ['5–24','Little Sprouts Academy','Practice kindness, winter safety, and the fine art of sharing a glue stick.'],
  ['25–49','North Pole Preparatory School','Build foundations in Arctic navigation, workshop teamwork, and Christmas traditions.'],
  ['50–79','North Pole Academy of Christmas Magic','Learn flight, enchantment, and how to handle Christmas magic responsibly.'],
  ['80–99','Professional Specialization and Apprenticeship','Work alongside a mentor and explore careers suited to your talents.'],
  ['100–109','Scout Elf Field Training','Future Scouts practice household navigation, complete supervised visits, and demonstrate magical competency.'],
  ['110+','Eligible for Certified Scout Elf Status','Certification requires completed training and Santa’s approval. A permanent household assignment follows authorization.']
];
const academyCareers=['Scout Elf Operations','Toy Design and Manufacturing','Reindeer Care and Training','Sleigh Engineering','Christmas Magic and Enchantment','North Pole Bakery and Confectionery','Correspondence and Postal Services','Christmas Light Engineering','North Pole Safety and Compliance','Christmas Education and Training'];
const academyGrades=[
  ['Advanced Arctic Flight','A+','A+'],['Household Navigation','A','A'],['Stealth and Concealment','A+','A+'],
  ['Extended Stillness','A+','C-'],['Christmas Magic Management','A+','A'],['Human Customs and Traditions','A','B+'],
  ['Kindness and Compassion','A+','A+'],['Creative Surprise Planning','A','A+'],['Emergency Magic Recovery','A+','B'],
  ['Official Report Writing','A+','C'],['Workshop Health and Safety','A+','D'],['Mischief Management','A-','Under Review'],
  ['Candy Cane Ethics','A+','B-']
];
const frostwickRecords={
  snowflake:{full:'Snowflake Noelle Frostwick',birthday:'March 14, 1899',age:127,training:1999,certified:2009,experience:17,distinction:'With Honors',
    specialty:'Household Operations and Christmas Magic',favorites:'Peppermint cocoa, frosted pinecones, and handwritten letters',hobbies:'Ice carving, star charts, and designing tiny reading nooks',
    notes:'Practices her sneeze recovery before stillness assessments. Sometimes labels the label maker.',
    issuer:'SF'},
  dash:{full:'Dash Nicholas Frostwick',birthday:'September 9, 1902',age:124,training:2002,certified:2012,experience:14,distinction:'Conditional Clearance',
    specialty:'Creative Field Operations',favorites:'Toasted marshmallows, toy trains, and cinnamon cocoa',hobbies:'Tinkering with wind-up toys, sled racing, and sketching inventions',
    notes:'Passed a mandatory safety retest before certification. Mischief Management received a conditional exemption. Annual Workshop Safety Refresher required.',
    issuer:'DF'}
};
const frostwickFamily=[
  ['holly','Holly','Mother',264,'Keeps the family recipe book and always sends a letter with practical advice and a little love.'],
  ['bernard','Bernard','Father',287,'Works in sleigh engineering. He saves his best workshop stories for the breakfast table.'],
  ['juniper','Juniper','Eldest sibling',138,'Designed the family’s reusable gift tags. She can turn nearly any scrap of paper into a keepsake.'],
  ['everett','Everett','Second eldest',131,'Works with reindeer and keeps the breakfast seating chart. Calm enough to settle an argument over the last cinnamon roll.'],
  ['snowflake','Snowflake','Third eldest',127,'Scout Elf specializing in Household Operations and Christmas Magic. Brings a pocket notebook to family breakfast.'],
  ['dash','Dash','Fourth eldest',124,'Scout Elf specializing in Creative Field Operations. Can turn breakfast conversation into an invention pitch.'],
  ['merry','Merry','Fifth eldest',113,'Practices pastry piping at the North Pole bakery and brings a tin of imperfect but delicious cookies home.'],
  ['clover','Clover','Sixth eldest',94,'Apprentices in Christmas Light Engineering. Loves finding a warm light for the darkest winter windows.'],
  ['pip','Pip','Seventh eldest',67,'Toy-building student and enthusiastic diagram collector. If he asks about spare marshmallows, ask what he is building first.'],
  ['tinsel','Tinsel','Youngest sibling',49,'Considering Scout Elf training or bakery. Asks excellent questions and always saves a seat for someone.']
];
const academyFaq=[
 ['How old are Scout Elves?','At North Pole HQ, elves become eligible for certification at 110. Snowflake is 127 and Dash is 124 as of December 2026.'],
 ['How do elves become Scout Elves?','They complete specialized classes, supervised household assignments and a magic assessment, then get Santa’s approval.'],
 ['Do all elves attend school?','In our North Pole, young elves start school at five. Later they can choose different apprenticeships and careers.'],
 ['How do elves receive their Christmas magic?','In the Scout Elf story, a family gives its adopted Scout Elf a name. That is when the elf receives the Christmas magic that helps them fly.'],
 ['How do elves travel to the North Pole?','Christmas magic lets Scout Elves fly to the North Pole at night. Arctic flight training covers navigation when the clouds hide the stars.'],
 ['How do elves get assigned to families?','At HQ, Santa and Field Operations look for a good match, then authorize the assignment after supervised training.'],
 ['Can siblings be assigned to the same household?','Yes. Snowflake and Dash have shared their household assignment since 2019. They take turns holding the clipboard.'],
 ['What do elves do after Christmas?','Most Scout Elves return to the North Pole on Christmas Eve. At HQ they take leave, see family, and help prepare for the next season.'],
 ['Do elves get paid?','At HQ, payday is counted in candy canes. Payroll prefers that employees wait until after the count to eat them.'],
 ['Do elves have weekends and vacations?','Yes. Off-season schedules have weekends and leave days. Holiday shifts rotate so someone can still answer Santa’s mail.'],
 ['Can elves get sick?','Sometimes even elves need rest, warm soup, and a check-in with the North Pole infirmary. Another agent covers the shift.'],
 ['Can elves retire?','Yes. Retired Scouts can rest, travel, or mentor trainees when they feel like sharing a few snowy stories.'],
 ['Do elves have pets?','Yes. Many elves care for pets. The Scout Elf stories also feature special Elf Pets that help Santa in their own ways.'],
 ['What happens if an elf breaks a North Pole rule?','Safety checks what happened, helps the elf make it right, and may assign practice or a temporary restriction.'],
 ['What happens if an elf needs additional training?','They work with a mentor and can retake the assessment. Dash passed a safety retest before earning his license.'],
 ['How do elves learn about human family traditions?','They take Human Customs and Traditions, listen to families, and practice respecting the ways each household celebrates.'],
 ['Can elves visit other countries?','Yes. Scout Elves visit families around the world. HQ flight school teaches route planning and cultural customs.'],
 ['How do elves communicate with Santa?','In the Scout Elf story they report to Santa at the North Pole at night. HQ also uses written dispatches for official records.']
];
function academyDetails(title,body,classes='') {
  return '<details class="academy-fold '+classes+'" data-render-key="'+safe(title)+'"><summary>'+title+'</summary><div class="academy-content">'+body+'</div></details>';
}
function academyTable(headers,rows) {
  return '<div class="academy-table"><table><thead><tr>'+headers.map(x=>'<th scope="col">'+safe(x)+'</th>').join('')+
    '</tr></thead><tbody>'+rows.map(row=>'<tr><th scope="row">'+safe(row[0])+'</th>'+row.slice(1).map(x=>'<td>'+safe(x)+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';
}
function elfActivity(id) {
  const posts=due().filter(row=>!row.archived && /^FW26-/.test(row.case_no||''));
  const by=(suffix)=>posts.find(row=>row.case_no==='FW26-'+suffix);
  const relevant=id==='snowflake'?['MOM','SWAP','TINSEL','STILL','ALUMNI','LEAVE']:['MOM','SAFETY','PIP','DAD','CAKE','STILL','SWAP','TINSEL','ALUMNI','LEAVE'];
  const statuses=[];
  if(id==='dash'&&by('SAFETY')) statuses.push(by('ALUMNI')?'Safety refresher complete · 2 training hours logged':'Safety refresher outstanding');
  if(id==='snowflake'&&by('SAFETY')) statuses.push('Safety refresher completed ahead of schedule');
  if(id==='dash'&&by('PIP')) statuses.push(by('ALUMNI')?'Toy Engineering investigation closed':'Toy Engineering investigation open');
  if(id==='dash'&&by('CAKE')) statuses.push(by('ALUMNI')?'Historical fruitcake review closed':'Historical fruitcake review open');
  if(by('ALUMNI')) statuses.push(id==='snowflake'?'Alumni recognition · Outstanding professional service':'Alumni recognition · Creative problem-solving');
  if(by('LEAVE')) statuses.push('Post-Christmas leave approved · December 26');
  return (statuses.length?'<ul class="academy-status">'+statuses.map(x=>'<li>'+safe(x)+'</li>').join('')+'</ul>':'')+
    (posts.some(row=>relevant.includes(row.case_no.slice(5)))?academyDetails('Correspondence and activity history',posts.filter(row=>relevant.includes(row.case_no.slice(5))).map(row=>quickPost(row)).join('')):'');
}
function academyCredentials(id,record) {
  const docs=[
    ['Scout Elf identification and license','LIC','Active and in good standing since '+record.certified,'Santa Claus'],
    ['Academy graduation certificate','GRD','Graduation distinction: '+record.distinction,'North Pole Academy Registrar'],
    ['Arctic Flight Certification','FLT','Advanced Arctic Flight · A+','Chief Arctic Flight Instructor'],
    ['Christmas Magic Handling Certification','MAG','Authorized to handle Christmas magic on field assignments','Christmas Magic Board'],
    ['Household Assignment Authorization','HHA','Joint household assignment established in 2019','Santa Claus'],
    ['Professional training transcript','TRN',record.specialty,'North Pole Academy Registrar']
  ];
  return '<div class="credential-grid">'+docs.map(([title,code,body,sign])=>academyDetails(safe(title),
    '<article class="credential-doc"><span class="credential-seal" aria-hidden="true">✦<br>NP</span><span class="credential-number">NP-'+record.issuer+'-'+code+'-'+record.certified+'</span>'+
    '<h4>'+safe(record.full)+'</h4><p>'+safe(body)+'</p>'+
    (code==='TRN'?academyTable(['Course','Grade'],academyGrades.map(row=>[row[0],row[id==='snowflake'?1:2]])):'')+
    '<p class="credential-signature">'+safe(sign)+'</p></article>','credential-fold')).join('')+'</div>';
}
function elfPersonal(id) {
  const r=frostwickRecords[id];
  const personality=id==='snowflake'?'Thoughtful, observant and quietly funny':'Inventive, affectionate and always ready to test an idea';
  const fun=id==='snowflake'?'Practices her sneeze recovery before stillness assessments. Sometimes labels the label maker.':'Sketches his inventions before asking whether the parts are available. His turbocharged cocoa dispenser is still on paper.';
  return '<div class="elf-personal"><strong>'+safe(r.full)+'</strong><span>Age '+r.age+' · Born '+safe(r.birthday)+'</span>'+
    academyDetails('Explore personal profile',academyTable(['Personal detail','From the family album'],[
      ['Parents','Holly and Bernard Frostwick'],['Personality',personality],['Favorites',r.favorites],['Hobbies',r.hobbies],['Fun facts',fun]
    ]))+'</div>';
}
function elfQualifications(id) {
  const r=frostwickRecords[id];
  return academyDetails('Training, licenses &amp; credentials',academyTable(['Service record','Details'],[
    ['Scout Elf training began',r.training],['Certified Scout Elf',r.certified],['Graduation distinction',r.distinction],['Field experience in 2026',r.experience+' years'],
    ['Specialization',r.specialty],['Household assignment established','2019'],['Certification status','Active and in good standing']
  ])+'<p>'+safe(r.notes)+'</p>'+academyCredentials(id,r),'elf-qualifications');
}
function frostwickAlbum() {
  const card=([id,name,relationship,age,note])=>'<details class="frostwick-member" data-render-key="'+id+'"><summary><span class="frostwick-portrait frostwick-'+id+'" role="img" aria-label="'+safe(name)+' portrait"></span>'+
    '<strong>'+safe(name)+' Frostwick</strong><span>'+safe(relationship)+' · '+age+' elf years'+'</span></summary><p>'+safe(note)+'</p></details>';
  return '<section class="frostwick-album" aria-labelledby="frostwick-heading"><header><span class="frostwick-crest" role="img" aria-label="Frostwick crest, evergreen beneath a star"></span>'+
    '<div><h2 id="frostwick-heading">Meet the Frostwicks</h2><p class="frostwick-motto">“Keep a light in the window.”</p><p>From Lantern Hollow, North Pole</p></div></header>'+
    '<div class="frostwick-tree"><h3>Holly &amp; Bernard</h3><div class="frostwick-parents">'+frostwickFamily.slice(0,2).map(card).join('')+'</div>'+
    '<h3>Their eight children</h3><div class="frostwick-children">'+frostwickFamily.slice(2).map(card).join('')+'</div></div>'+
    '<div class="frostwick-keepsakes"><figure><span class="frostwick-portrait frostwick-flurry" role="img" aria-label="Flurry the white snow hare"></span><figcaption>Flurry · Family snow hare</figcaption></figure>'+
    '<span class="frostwick-cottage" role="img" aria-label="Frostwick family cottage in the snow"></span><div><h3>A light in Lantern Hollow</h3><p>The Frostwicks have welcomed winter from the same little cottage for generations. Holly keeps the recipes in a flour-dusted notebook, and Bernard lights the window lantern for anyone coming home through the snow.</p>'+
    '<p>Every December 26, all eight siblings gather for Christmas breakfast. There’s cinnamon toast, an annual sibling gift exchange, and a place under the bench where Flurry waits for a stray oat.</p></div></div></section>';
}
function elfAcademy() {
  const stages=academyStages.map(([age,stage,description])=>academyDetails('Age '+age+' · '+safe(stage),'<p>'+safe(description)+'</p>')).join('');
  return '<section class="academy" aria-label="Scout Elf Academy and Field Agent Program"><div class="academy-hero"><span class="tag">Office of Scout Elf Training</span><h2>Scout Elf Academy &amp; Field Agent Program</h2></div>'+
    academyDetails('Explore the education path',stages)+
    academyDetails('Explore North Pole careers','<p>Elves choose paths based on their interests and talents. Scout Elf service is one of many options.</p><ul class="academy-careers">'+academyCareers.map(x=>'<li>'+safe(x)+'</li>').join('')+'</ul>')+
    academyDetails('Scout Elf training requirements','<p>Future Scouts complete specialized classes, supervised field assignments and a magical competency assessment. Santa approves certification and authorizes permanent household placements.</p>')+
    academyDetails('Scout Elf frequently asked questions',academyFaq.map(([q,a])=>academyDetails(safe(q),'<p>'+safe(a)+'</p>')).join('')+
      '<p class="academy-source">The naming, nightly flights, and Christmas Eve return draw on <a href="https://elfontheshelf.co.uk/faq/" target="_blank" rel="noopener noreferrer">The Elf on the Shelf story</a>. The academy, family registry, and training records are North Pole HQ lore.</p>')+'</section>';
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
  const {overall:progress,stage}=giftProgress(row);
  const reportDate=row.reported_on?dateFmt.format(new Date(row.reported_on+'T12:00:00-05:00')):'Awaiting first report';
  return '<article class="family-pass record-'+index+'" data-render-key="family-'+safe(row.child)+'"><div class="pass-name"><span class="tag">Age '+safe(row.age)+'</span><h3>'+safe(row.child)+'</h3></div>'+
    '<div class="pass-seal"><span class="tag">Nice List</span><strong>'+safe(niceStatus(row.nice))+'</strong></div>'+
    '<div class="pass-prep"><strong class="pass-gauge" style="--reading:'+percent(progress)+'%" aria-label="'+progress+' percent">'+progress+'%</strong>'+
    '<div><span class="tag">Gift Prep</span><span>'+safe(stage)+'</span></div></div>'+
    (row.christmas_list_status&&row.christmas_list_status!=='unknown'?'<span class="pass-award list-receipt '+(row.christmas_list_status==='overdue'?'list-overdue':'')+'">'+safe(listChoices[row.christmas_list_status])+'</span>':'')+
    (badgeFor(row)?'<span class="pass-award">'+safe(badgeFor(row))+'</span>':'')+
    '<details class="pass-report" data-render-key="field-report"><summary>Elf Field Report <small>'+reportDate+'</small></summary>'+
    (row.observation?'<p>'+safe(row.observation)+'</p>':'<p>Snowflake and Dash’s first note will appear here.</p>')+(row.recognition?'<p class="recognition">'+safe(row.recognition)+'</p>':'')+'</details>'+juniorRecordLink(row.child)+passportLink(row.child)+'</article>';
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
  const sleigh=metrics('Sleigh',true)[1][1];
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
  const metricsPanel='<div class="operations-pair">'+consoleSection('Workshop floor','<a href="#workshop">Workshop →</a>',metricTable('Workshop',true),'workshop-watch')+
    consoleSection('Sleigh operations','<a href="#sleigh">Flight board →</a>',metricTable('Sleigh',true),'sleigh-watch')+'</div>';
  const missionPanel=consoleSection('Today’s mission','<a href="#mission">Mission desk →</a>',currentMission(rows),'mission-watch');
  const mailPanel=consoleSection('From the North Pole','<a href="#dispatch">All dispatches →</a>',juniorBrief()+quickPost(santa,true)+quickPost(elfNote,true)+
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
    '<div class="station"><span class="signal">'+(app.error?'Connection interrupted':linked?(preview||app.familyPreview?'Simulation linked':'North Pole connected'):'Activation pending')+'</span>'+
    '<time id="hq-time"></time><strong id="countdown" aria-label="Christmas countdown"></strong></div></section>'+
    '<div class="wrap command-wrap"><div class="command-summary">'+brief('Elf monitoring',linked?(op('Monitoring')||'Active'):'Awaiting activation')+
    brief('Nice List',nice)+brief('Gift production',total+'%',total)+brief('Open incidents',open.length)+brief('Unread dispatches',unread)+brief('Sleigh readiness',sleigh,parseInt(sleigh,10))+'</div>'+
    (datedAlert?'<div class="command-alert">'+quickPost(datedAlert)+'</div>':'')+
    '<div class="command-grid briefing-grid">'+panels+'</div></div>';
}
const calculatedOperationLabels=new Set(['Toys manufactured','Toys awaiting QA','Gifts wrapped','Gifts awaiting wrapping',
  'Workshop productivity','Cookie inventory','Hot cocoa reserves','Production disruptions','Sleigh loading','Delivery readiness','Reindeer readiness',
  'Christmas magic reserves']);
function operations(area,title) {
  const rows=(app.data.operations||[]).filter(row=>row.area===area&&row.value&&!calculatedOperationLabels.has(row.label));
  return '<section class="ops"><h2>'+title+'</h2><dl>'+rows.map(row=>'<div><dt>'+safe(row.label==='Toys on the line'?'Toy assembly department batch':row.label==='Wrapping stations online'?'Packing stations online · local floor':operationLabel(row.label))+'</dt><dd>'+safe(row.value)+'</dd></div>').join('')+'</dl></section>';
}
function pageBody(current) {
  const rows=due();
  if (current==='junior') return juniorPage();
  if (current==='dispatch') {
    const listsProcessed=Math.floor(productionPath(now(),[1713842195,1845128013,1980041282,2132685119,2268190527,2344157218,2383024721,2397128472,worldwideChildren]));
    return heading('Incoming correspondence','Dispatch Room','Household mail and North Pole dispatches from the night shift.')+
      '<p class="tag">Worldwide Postal Service · '+formatCount(listsProcessed)+' Christmas list files processed</p>'+
    '<div class="hero-small panorama" role="img" aria-label="Lantern-lit North Pole mail and telegraph room" style="--picture:var(--dispatch)"></div><div class="toolbar" aria-label="Filter transmissions">'+['All',...Object.keys(kinds)].map(key=>'<button class="quiet '+(key===app.filter?'active':'')+'" aria-pressed="'+(key===app.filter)+'" data-filter="'+key+'">'+(kinds[key]||'All transmissions')+'</button>').join('')+'</div>'+
    guardianInvitation()+ledger(rows.filter(row=>!row.archived&&(app.filter==='All'||row.kind===app.filter)));
  }
  if (current==='mission') {
    const missions=rows.filter(row=>row.kind==='Mission'&&!row.archived);
    return heading('Family assignments','Mission Desk','Assignments for the whole family. Missions are optional. They never affect the Nice List or gift production.')+
    (missions.length ? missions.map(row=>'<article class="mission"><span class="tag">'+dateFmt.format(new Date(row.publish_at))+(row.lodge?' · Lodge operations':'')+(row.completed?' · Completed':'')+'</span><h3>'+safe(row.title)+'</h3><p>'+safe(row.body)+'</p>'+missionButton(row)+'</article>').join('') : '<p>No missions have arrived yet.</p>');
  }
  if (current==='workshop') {
    const records=app.data.family_tracking || [];
    return heading('Toy production & family records','Workshop Ledger','Household gift records and worldwide production. Risbeck gifts are prepared unwrapped for Santa sacks.')+
    '<div class="hero-small" role="img" aria-label="The North Pole toy workshop" style="--picture:var(--workshop)"></div>'+
    records.map(record=>{const gift=giftProgress(record);return '<section class="child-record"><div><span class="tag">Age '+record.age+'</span><h3>'+safe(record.child)+'</h3><p>'+safe(gift.stage)+' · '+gift.overall+'%</p><p>'+safe(record.nice)+'</p><p>'+safe(record.recognition)+'</p><p>'+safe(record.observation)+'</p></div><div class="production">'+Object.entries(stages).map(([key,label])=>'<label><span>'+label+' · '+gift.values[key]+'%</span><progress value="'+gift.values[key]+'" max="100"></progress></label>').join('')+'</div></section>';}).join('')+
    metricTable('Workshop')+operations('Workshop','Production floor');
  }
  if (current==='personnel') return heading('Elf Resource Management','Elf Personnel','Timecards, payroll, PTO, and cocoa allocations.')+
    '<div class="elf-joint" role="img" aria-label="Elf siblings Dash and Snowflake" style="--picture:var(--elves)"></div>'+elfProfiles(true)+frostwickAlbum()+elfAcademy();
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
    (preview?'<p>Standalone UAT · Changes are saved in this browser.</p>':'')+
    '<div class="toolbar"><button class="quiet" data-leave-office>Return to North Pole HQ</button>'+
    (preview?'<button class="quiet" data-reset-preview>Reset Preview Data</button>':'<button class="quiet" data-change-pin>Change clearance PIN</button>')+'</div><div class="toolbar"><button class="button" data-edit="new">Write transmission</button>'+
    ['Santa','Elf note','Incident'].map(kind=>'<button class="quiet" data-create-kind="'+kind+'">New '+kind.toLowerCase()+'</button>').join('')+
    '<button class="quiet" data-family-preview>Preview as family</button><button class="quiet" data-inbox>Postal inbox · '+(app.data.santa_mail||[]).length+'</button><button class="quiet" data-private-mailbox>Private parent mailbox</button><button class="quiet" data-gift-notes>Gift coordination</button>'+(juniorCurrent().activities.length?'<button class="quiet" data-j-office>Junior North Pole Operations</button>':'')+'</div>'+
    '<div class="toolbar"><button class="button" data-nightly>Edit all three observations</button>'+children().map(child=>'<button class="quiet" data-track="'+safe(child)+'">Edit '+safe(child)+'’s record</button>').join('')+
    (app.data.elf_profiles||[]).map(({id})=>'<button class="quiet" data-elf="'+id+'">Edit '+profileName(id)+'</button>').join('')+'</div>'+
    (all().some(row=>row.lodge)?'<details class="ops" data-render-key="field-controls"><summary>Private field release controls</summary><p>Release eligible field posts after you choose to reveal them. Future release dates still apply.</p><div class="toolbar"><button class="quiet" data-field-release="yes">Authorize field release</button><button class="quiet" data-field-release="no">Close field release</button></div></details>':'')+
    '<details class="ops" data-render-key="operations-controls"><summary>Household, workshop and sleigh controls</summary><div class="toolbar">'+operationsData().filter(row=>row.area!=='Personnel'&&row.label!=='Dangerous conditions'&&!calculatedOperationLabels.has(row.label)).map(row=>'<button class="quiet" data-operation="'+safe(row.label)+'">'+safe(householdStatuses[row.label]?.label||operationLabel(row.label))+'</button>').join('')+'</div></details>'+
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
// Keep same-page refreshes in place. Replacing a details element closes it,
// and replacing an active control can discard the browser's editing state.
const renderCache=new WeakMap();
const renderKey=node=>node.nodeType===1&&(node.getAttribute('data-render-key')||node.id)||null;
function sameRenderNode(node,next) {
  return node.nodeType===next.nodeType && node.nodeName===next.nodeName &&
    renderKey(node)===renderKey(next) &&
    (node.nodeType!==1 || renderKey(node) || (node.getAttribute('class')===next.getAttribute('class') ||
      ['A','BUTTON','SPAN','STRONG','OPTION'].includes(node.tagName)));
}
function reconcileChildren(parent,source) {
  const previous=[...parent.childNodes];
  const keyed=new Map(previous.filter(renderKey).map(node=>[renderKey(node),node]));
  const retained=new Set();
  let cursor=parent.firstChild;
  for(const next of source.childNodes) {
    const key=renderKey(next);
    let node=key?keyed.get(key):cursor;
    if(!node || retained.has(node) || !sameRenderNode(node,next)) {
      node=key?null:previous.find(item=>!retained.has(item)&&sameRenderNode(item,next));
    }
    if(!node) node=next.cloneNode(true);
    else if(!node.isEqualNode(next)) {
      if(node.nodeType!==1) node.nodeValue=next.nodeValue;
      else if(node!==document.activeElement || !node.matches('input, select, textarea')) {
        const keepOpen=node.tagName==='DETAILS';
        for(const attr of [...node.attributes]) {
          if(!(keepOpen&&attr.name==='open')&&!next.hasAttribute(attr.name)) node.removeAttribute(attr.name);
        }
        for(const attr of next.attributes) {
          if(!(keepOpen&&attr.name==='open')&&node.getAttribute(attr.name)!==attr.value) node.setAttribute(attr.name,attr.value);
        }
        reconcileChildren(node,next);
      }
    }
    // Remove obsolete siblings before moving a surviving node past them.
    while(cursor&&cursor!==node && !sourceContains(cursor,source)) {
      const obsolete=cursor;
      cursor=cursor.nextSibling;
      obsolete.remove();
    }
    if(node!==cursor) parent.insertBefore(node,cursor);
    retained.add(node);
    cursor=node.nextSibling;
  }
  for(const node of previous) if(!retained.has(node)) node.remove();
}
function sourceContains(node,source) {
  return Array.prototype.some.call(source.childNodes,next=>sameRenderNode(node,next));
}
function updateSurface(element,html,scope) {
  const previous=renderCache.get(element);
  if(previous?.scope===scope && previous.html===html) return;
  if(previous?.scope!==scope) element.innerHTML=html;
  else {
    const template=document.createElement('template');
    template.innerHTML=html;
    reconcileChildren(element,template.content);
  }
  renderCache.set(element,{html,scope});
}
let renderedRoute;
function render() {
  const current=page();
  const scope=JSON.stringify([current,app.role,app.session?.user.id,!!app.familyPreview,app.busy]);
  const keepScroll=renderedRoute===scope;
  const x=window.scrollX,y=window.scrollY;
  renderedRoute=scope;
  const assignment=(app.data.operations||[]).find(row=>row.label==='Household assignment');
  const brand=$('.brand small');
  const label=assignment ? assignment.value.split(' · ')[0].toUpperCase()+' POST' : 'PRIVATE FAMILY POST';
  if(brand.textContent!==label) brand.textContent=label;
  const nav={...pages};
  if (!lodgeOpen()) delete nav.lodge;
  if (!juniorReleased()) delete nav.junior;
  updateSurface($('#nav'),Object.entries(nav).map(([id,name])=>'<a data-render-key="'+id+'" href="#'+id+'"'+(id===current?' aria-current="page"':'')+'>'+name+(id==='dispatch'&&app.role&&due().some(row=>!row.archived&&!app.read[row.id])?' <span class="unread-dot" aria-label="Unread dispatches"></span>':'')+'</a>').join(''),'navigation');
  const accountButton=$('#account');
  const accountLabel=preview?'Post access':app.session?'Account':'Family sign-in';
  if(accountButton&&accountButton.textContent!==accountLabel) accountButton.textContent=accountLabel;
  if (app.busy) { updateSurface(main,'<div class="wrap"><p role="status">Connecting to the North Pole post…</p></div>',scope); return; }
  if (!app.role) {
    updateSurface(main,'<section class="hero"><div class="hero-copy"><span class="eyebrow">Private family correspondence</span><h1>North Pole<br><em>Headquarters</em></h1>'+
      (app.error?'<p class="error">'+safe(app.error)+'</p>':'<p>Sign in to your household terminal to open the post.</p>')+
      (app.db?'<button class="button" data-account>'+ (app.session?'Manage account':'Sign in')+'</button>':'')+'</div></section>',scope);
    return;
  }
  const controls=(preview||app.familyPreview)?'<div class="preview-controls"><span class="tag">'+(app.familyPreview?'Viewing as family':'Offline preview')+'</span><label>Story clock (EST) <input id="story-clock" type="datetime-local" value="'+safe(app.clock)+'" required></label>'+
    (app.familyPreview?'<button class="quiet" data-exit-preview>Return to parent office</button>':'')+'</div>':'';
  const error=app.error?'<p class="error" role="alert">'+safe(app.error)+'</p>':'';
  updateSurface(main,current==='hq'?(app.familyPreview?'<div class="wrap preview-top">'+controls+'</div>':'')+hero()+(error||controls&&!app.familyPreview?'<div class="wrap">'+(app.familyPreview?'':controls)+error+'</div>':''):'<div class="wrap">'+controls+error+pageBody(current)+'</div>',scope);
  updateCountdown();
  if(keepScroll&&(window.scrollX!==x||window.scrollY!==y)) window.scrollTo(x,y);
}
compactBriefing.addEventListener('change',()=>{if(page()==='hq'&&!dialog.open) render();});
function openPanel(html) {
  delete panel.dataset.juniorActivity;
  dialog.classList.remove('official-window','passport-window');
  currentDocument=null;
  openPassport=null;
  panel.innerHTML=html;
  if (!dialog.open) dialog.showModal();
}
function field(label,html) { return '<label class="field">'+label+html+'</label>'; }
const inactivityMs=15*60*1000;
const pinLength=preview?4:6;
const pinInput=(name)=>'<input name="'+name+'" type="password" inputmode="numeric" autocomplete="off" pattern="[0-9]{'+pinLength+'}" maxlength="'+pinLength+'" required>';
function clearanceEntry() {
  if(isParent()) {location.hash='office';return;}
  if(preview) {clearancePin('unlock');return;}
  if(!app.sdk) return;
  openPanel('<span class="tag">North Pole seal</span><h2>Security clearance</h2><form class="stack" id="clearance-auth">'+
    field('Credential email','<input name="email" type="email" autocomplete="username" required>')+
    field('Passphrase','<input name="password" type="password" autocomplete="current-password" required>')+
    '<button class="button">Continue</button><p class="error" data-error role="alert"></p></form>');
}
function clearancePin(mode) {
  openPanel('<span class="tag">North Pole seal</span><h2>Security clearance</h2><form class="stack" id="clearance-pin" data-mode="'+mode+'">'+
    field(mode==='setup'?'Establish a six-digit clearance PIN':mode==='change'?'Current clearance PIN':preview?'Four-digit clearance PIN':'Six-digit clearance PIN',pinInput('pin'))+
    (mode==='unlock'?'':field(mode==='setup'?'Confirm PIN':'New PIN',pinInput('confirm')))+
    '<button class="button">'+(mode==='change'?'Save PIN':'Continue')+'</button><p class="error" data-error role="alert"></p></form>');
}
function previewPin(pin) {
  const limit=local.get('preview-attempts',{count:0,until:0});
  if(limit.until>Date.now()) return 'locked';
  if(pin!==preview.pin) {
    const count=limit.until?1:limit.count+1;
    local.set('preview-attempts',{count,until:count>=5?Date.now()+inactivityMs:0});
    return count>=5?'locked':'denied';
  }
  local.remove('preview-attempts');
  return 'unlocked';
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
  const result=preview?previewPin(data.pin)
    :client?checked(await client.rpc(mode==='change'?'hq_change_pin':'hq_unlock',mode==='change'
      ?{current_pin:data.pin,new_pin:data.confirm}:{pin:data.pin,establish:mode==='setup'})):'denied';
  if(result==='locked') throw Error('Clearance locked for 15 minutes. Try again later.');
  if(result==='changed') {dialog.close();tell('Clearance PIN changed.');return;}
  if(result!=='unlocked') throw Error('Clearance PIN was not accepted.');
  if(!dialog.open || !form.isConnected) {
    if(client) void client.rpc('hq_lock_clearance');
    return;
  }
  if(!preview) {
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
  if(!preview) await load(); else render();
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
  if(preview || time-touchAt<15000 || !app.adminClient) return;
  const client=app.adminClient;
  touchAt=time;
  void client.rpc('hq_touch_clearance').then(result=>{
    if(app.adminClient===client && !result.error && !result.data) void leaveOffice();
  }).catch(()=>{});
}
async function leaveOffice() {
  clearTimeout(lockTimer);
  guardianRows=[];
  const client=app.adminClient;
  app.adminClient=null;
  if(app.familyPreview) app.clock=app.beforeFamilyPreview;
  app.familyPreview=false;
  app.clearanceAt=0;
  if(dialog.open) dialog.close();
  location.hash='hq';
  if(preview){app.role='family';render();return;}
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
  if (preview) {
    openPanel('<span class="tag">North Pole Operations</span><h2>Household terminal</h2><p>This terminal is running in preview mode.</p>');
  } else if (app.session) {
    openPanel('<h2>Post account</h2><p>'+safe(app.session.user.email)+'</p><button class="button" data-logout>Sign out</button><p class="error" data-error role="alert"></p>');
  } else if (app.db) {
    openPanel('<h2>Family sign-in</h2><form class="stack" id="signin">'+field('Email','<input name="email" type="email" autocomplete="username" required>')+field('Password','<input name="password" type="password" autocomplete="current-password" required>')+'<button class="button">Sign in and remember this browser</button><p class="error" data-error role="alert"></p></form>');
  }
}
const guardianRecipients=['Santa Claus','Mrs. Claus','Snowflake','Dash','Both Scout Elves'];
const guardianOptions=value=>guardianRecipients.map(name=>'<option'+(name===value?' selected':'')+'>'+safe(name)+'</option>').join('');
const guardianError='<p class="error" data-error role="alert"></p>';
function guardianInvitation() {
  return '<section class="guardian-invitation" aria-labelledby="guardian-title"><span class="credential-seal" aria-hidden="true">✦<br>NP</span><div><span class="tag">Sealed post · Confidential</span><h2 id="guardian-title">Parent &amp; Guardian Correspondence</h2><p>Parents and guardians have special authorization to communicate directly with Santa and assigned Scout Elves throughout the Christmas season. All parent correspondence is confidential and delivered through the North Pole’s secure postal service.</p></div><button class="button" data-guardian-letter>Send a Parent Letter</button></section>';
}
let guardianClient=null;
let guardianAuthorized=false;
function clearGuardianAuthorization() {
  const client=guardianClient;
  guardianClient=null;
  guardianAuthorized=false;
  if(client) void client.auth.signOut({scope:'local'}).catch(()=>{});
}
function guardianSignIn() {
  if(!app.role||app.familyPreview||(!preview&&!app.sdk)) return;
  clearGuardianAuthorization();
  openPanel('<span class="tag">North Pole Postal Service · Confidential</span><h2>Parent letter authorization</h2><form class="stack" id="guardian-auth">'+
    (preview?field('Preview postal PIN',pinInput('pin')):field('Parent email','<input type="email" name="email" autocomplete="username" required>')+
    field('Passphrase','<input type="password" name="password" autocomplete="current-password" required>'))+
    '<button class="button">Open sealed stationery</button>'+guardianError+'</form>');
}
function guardianCompose() {
  openPanel('<span class="tag">North Pole Postal Service · Confidential</span><h2>Send a Parent Letter</h2><form class="stack" id="guardian-send">'+
    field('To','<select name="recipient">'+guardianOptions('Santa Claus')+'</select>')+
    field('Subject','<input name="subject" maxlength="160" required>')+
    field('Message','<textarea name="body" maxlength="4000" required></textarea>')+
    '<button class="button">Seal and send letter</button>'+guardianError+'</form>');
}
const guardianTabs=['Inbox','Sent','Drafts','History','Archive'];
let guardianRows=[];
function guardianPreviewRows() {
  const stored=local.get('guardian-mail',[]);
  const seen=new Set(stored.map(row=>row.id));
  return [...stored,...preview.guardianSeed.filter(row=>!seen.has(row.id))];
}
async function refreshGuardian() {
  if(!isParent()) throw Error('Clearance required.');
  const officeClient=app.adminClient;
  const rows=preview?guardianPreviewRows():checked(await officeClient.from('guardian_mail').select('*').order('created_at',{ascending:false}));
  if(!isParent()||officeClient!==app.adminClient) throw Error('Postal clearance expired.');
  guardianRows=rows;
}
function guardianStore(row,id) {
  if(!isParent()) throw Error('Clearance required.');
  if(!preview) {
    const table=app.adminClient.from('guardian_mail');
    return id?table.update(row).eq('id',id).select('id').single().then(checked):table.insert(row).then(checked);
  }
  const previous=guardianPreviewRows().find(item=>item.id===id);
  local.set('guardian-mail',[...local.get('guardian-mail',[]).filter(item=>item.id!==id),
    {id:crypto.randomUUID(),created_at:now().toISOString(),archived:false,...previous,...row}]);
}
function guardianMailbox(tab='Inbox') {
  if(!isParent()) return;
  const past=row=>row.publish_at&&new Date(row.publish_at)<=now();
  const available=guardianRows.filter(row=>!row.seed_key||past(row));
  const unread=available.filter(row=>row.direction==='inbox'&&past(row)&&!row.read_at&&!row.archived).length;
  const shown=available.filter(row=>tab==='Archive'?row.archived:!row.archived&&(
    tab==='History'||(tab==='Inbox'&&row.direction==='inbox'&&past(row))||
    (tab==='Sent'&&row.direction==='sent')||(tab==='Drafts'&&row.direction==='inbox'&&!past(row))))
    .sort((a,b)=>new Date(b.publish_at||b.created_at)-new Date(a.publish_at||a.created_at));
  openPanel('<span class="tag">Restricted · Sealed post</span><h2>Private parent mailbox</h2><div class="toolbar">'+guardianTabs.map(name=>
    '<button class="quiet" aria-pressed="'+(tab===name)+'" data-guardian-tab="'+name+'">'+name+(name==='Inbox'&&unread?' · '+unread+' unread':'')+'</button>').join('')+
    '</div><div class="toolbar"><button class="button" data-guardian-compose="private">Write private response</button><button class="quiet" data-guardian-compose="family">Write separate family response</button></div>'+
    (shown.length?shown.map(row=>'<article class="letter postal-thread"><span class="tag">'+(row.direction==='sent'?'To ':'From ')+safe(row.correspondent)+' · '+
      (past(row)?postalStamp(row.publish_at):row.publish_at?'Scheduled · '+postalStamp(row.publish_at):'Draft')+
      (row.direction==='inbox'&&past(row)&&!row.read_at?' · Unread':'')+'</span><h3>'+safe(row.subject)+'</h3><p class="guardian-body">'+safe(row.body)+'</p><div class="toolbar">'+
      (row.direction==='inbox'&&!past(row)?'<button class="quiet" data-guardian-compose="private" data-draft="'+safe(row.id)+'">Edit draft</button>':'')+
      (row.direction==='inbox'&&past(row)&&!row.read_at?'<button class="quiet" data-guardian-mark="'+safe(row.id)+'">Mark read</button>':'')+
      (row.direction==='sent'?'<button class="quiet" data-guardian-compose="private" data-thread="'+safe(row.id)+'">Reply privately</button>':'')+
      '<button class="quiet" data-guardian-archive="'+safe(row.id)+'" data-guardian-return="'+safe(tab)+'">'+(row.archived?'Restore':'Archive')+'</button></div></article>').join(''):'<p>No letters in this folder.</p>'));
}
function guardianResponse(mode,draftId,threadId) {
  if(!isParent()) return;
  const family=mode==='family';
  const draft=guardianRows.find(row=>row.id===draftId&&row.direction==='inbox'&&!row.seed_key);
  const thread=guardianRows.find(row=>row.id===threadId&&row.direction==='sent');
  openPanel('<span class="tag">'+(family?'Family dispatch':'Confidential post')+'</span><h2>'+(family?'Write separate family response':'Write private response')+'</h2>'+
    '<p>'+(family?'Write a new letter for the selected children. Everyone using the shared family account can read it after release.':'Only the authorized parent mailbox can read this letter.')+'</p><form id="guardian-response" class="stack" data-mode="'+mode+'" data-id="'+safe(draft?.id)+'" data-thread="'+safe(thread?.id||draft?.reply_to)+'">'+
    field('From','<select name="author">'+guardianOptions(draft?.correspondent||thread?.correspondent||'Santa Claus')+'</select>')+
    (family?'<fieldset><legend>Address to</legend>'+children().map(child=>'<label><input type="checkbox" name="children" value="'+safe(child)+'"> '+safe(child)+'</label> ').join('')+'</fieldset>':'')+
    field('Subject','<input name="subject" maxlength="155" value="'+safe(draft?.subject||'')+'" required>')+
    field('Message','<textarea name="body" maxlength="4000" required>'+safe(draft?.body||'')+'</textarea>')+
    field('Release date and time (EST)','<input name="release" type="datetime-local" value="'+inputDate(draft?.publish_at||now())+'">')+
    '<div class="toolbar">'+(family?'':'<button class="quiet" value="draft">Save draft</button>')+'<button class="quiet" value="schedule">Schedule letter</button><button class="button" value="send">Send now</button></div>'+guardianError+'</form>');
}
async function guardianGiftNotes() {
  if(!isParent()) return;
  const client=app.adminClient;
  const row=preview?local.get('guardian-gifts',null):checked(await client.from('guardian_gift_notes').select('*').eq('id',1).maybeSingle());
  if(!isParent()||client!==app.adminClient) return;
  openPanel('<span class="tag">Restricted · Gift coordination</span><h2>Gift coordination</h2><p>Christmas lists, gift progress and stages are in the existing family records.</p><div class="toolbar">'+
    children().map(child=>'<button class="quiet" data-track="'+safe(child)+'">'+safe(child)+'’s gift record</button>').join('')+'</div>'+
    '<form class="stack" id="guardian-gifts">'+field('Private household delivery traditions','<textarea name="traditions" maxlength="2000">'+safe(row?.traditions)+'</textarea>')+
    field('Private gift delivery instructions','<textarea name="instructions" maxlength="4000">'+safe(row?.instructions)+'</textarea>')+'<button class="button">Save private notes</button>'+guardianError+'</form>');
}
async function submitGuardian(form,data,submitter) {
  if(form.id==='guardian-auth') {
    if(preview) {
      if(previewPin(data.pin)!=='unlocked') throw Error('Postal credentials were not accepted.');
    } else {
      const config=window.HQ_CONFIG;
      const client=app.sdk.createClient(config.url,config.publishableKey,{
        auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false,storageKey:'north-pole-guardian-post'}
      });
      guardianClient=client;
      try {
        checked(await client.auth.signInWithPassword({email:data.email.trim(),password:data.password}));
        if(checked(await client.rpc('hq_clearance_status'))==='denied') throw Error('Postal credentials were not accepted.');
        if(!dialog.open||!form.isConnected||guardianClient!==client) {
          await client.auth.signOut({scope:'local'});
          return;
        }
      } catch {
        if(guardianClient===client) clearGuardianAuthorization();
        throw Error('Postal credentials were not accepted.');
      }
    }
    guardianAuthorized=true;
    guardianCompose();
    return;
  }
  if(form.id==='guardian-gifts') {
    if(!isParent()) throw Error('Clearance required.');
    const payload={id:1,traditions:data.traditions.trim(),instructions:data.instructions.trim()};
    if(preview) local.set('guardian-gifts',payload);
    else checked(await app.adminClient.from('guardian_gift_notes').upsert(payload).select('id').single());
    dialog.close();
    tell('Private gift notes saved.');
    return;
  }
  const subject=data.subject.trim(),body=data.body.trim();
  if(!subject||!body) throw Error('Enter a subject and message.');
  if(form.id==='guardian-send') {
    if(!guardianAuthorized||(!preview&&!guardianClient)) throw Error('Postal credentials required.');
    if(!guardianRecipients.includes(data.recipient)) throw Error('Choose a recipient.');
    if(preview) {
      const timestamp=now().toISOString();
      local.set('guardian-mail',[{id:crypto.randomUUID(),direction:'sent',correspondent:data.recipient,subject,body,created_at:timestamp,publish_at:timestamp},...local.get('guardian-mail',[])]);
    } else checked(await guardianClient.rpc('send_guardian_letter',{recipient:data.recipient,letter_subject:subject,letter_body:body}));
    clearGuardianAuthorization();
    if(dialog.open&&form.isConnected) openPanel('<span class="tag">North Pole Postal Service · Seal intact</span><h2>Delivered to the North Pole</h2><p>Your letter is sealed and has reached the confidential post desk.</p><form method="dialog"><button class="button">Return to Dispatch</button></form>');
    return;
  }
  if(!isParent()) throw Error('Clearance required.');
  if(!guardianRecipients.includes(data.author)) throw Error('Choose a sender.');
  const publish_at=submitter?.value==='draft'?null:submitter?.value==='schedule'?toEastern(data.release):now().toISOString();
  if(form.dataset.mode==='family') {
    const addressees=new FormData(form).getAll('children').filter(child=>children().includes(child));
    if(!addressees.length||!publish_at) throw Error('Choose at least one addressee and a release time.');
    const kind=['Santa Claus','Mrs. Claus'].includes(data.author)?'Santa':'Elf note';
    const payload={kind,title:subject,body:'To '+addressees.join(', ')+',\n\n'+body+'\n\n'+data.author,signature:data.author,
      department:'North Pole Postal Service',status:'scheduled',publish_at,lodge:false,archived:false,completed:false};
    if(preview) {
      app.data.transmissions.push({...payload,id:Date.now()});
      local.set('family-post-data',app.data);
      render();
    } else {
      checked(await app.adminClient.from('transmissions').insert(payload));
      await load();
    }
    dialog.close();
    tell('Family response '+(submitter?.value==='schedule'?'scheduled.':'published.'));
    return;
  }
  await guardianStore({direction:'inbox',correspondent:data.author,subject,body,publish_at,reply_to:form.dataset.thread||null},form.dataset.id||null);
  await refreshGuardian();
  guardianMailbox(!publish_at||new Date(publish_at)>now()?'Drafts':'Inbox');
}

const addressees=['Santa','Snowflake and Dash'];
const postalOptions = selected => addressees.map(name=>'<option'+(name===selected?' selected':'')+'>'+name+'</option>').join('');
function visibleLetters() {
  const letters=app.data.santa_mail||[];
  if(!preview&&app.role==='parent') return letters.filter(letter=>letter.sender_id===app.backgroundFamilySession?.user.id);
  return letters;
}
const releasedReplies = () => (app.data.postal_replies||[]).filter(row=>row.publish_at&&
  (app.role!=='parent'&&!preview||new Date(row.publish_at)<=now())&&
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
    field('Christmas list receipt · starts automatic gift preparation','<select name="christmas_list_status">'+Object.entries(listChoices).map(([key,label])=>
      '<option value="'+key+'" '+((row.christmas_list_status||'unknown')===key?'selected':'')+'>'+safe(label)+'</option>').join('')+'</select>')+
    field('Nice List status','<input name="nice" maxlength="120" required value="'+safe(row.nice)+'">')+
    field('Manual production stage','<input name="stage" maxlength="120" required value="'+safe(row.stage)+'">')+
    field('Household observation · visible to family','<textarea name="observation" maxlength="2000">'+safe(row.observation)+'</textarea>')+
    field('Honorary badge override (blank to use rotation)','<input name="badge_override" maxlength="120" value="'+safe(row.badge_override)+'">')+
    field('Positive recognition','<textarea name="recognition" maxlength="2000">'+safe(row.recognition)+'</textarea>')+
    field('Overall gift percentage override (blank resumes automatic progression when the list is received)','<input type="number" name="production_percent" min="0" max="100" value="'+safe(row.production_percent)+'">')+
    '<button class="quiet" type="button" data-resume-gift>Clear override and resume automatic progression</button><p>For a received list, the stage and workstream fields below apply when an overall override is set.</p>'+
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
  openPanel('<h2>'+safe(preset?.label||operationLabel(label))+'</h2><form class="stack" id="operation" data-label="'+safe(label)+'">'+controls+
    '<button class="button">Save operational record</button><p class="error" data-error role="alert"></p></form>');
}
const mirror = text => text.replace(/E/g,'Ǝ').replace(/e/g,'ǝ');
function showPost(row) {
  const handwritten=row.kind==='Elf note';
  const picture=row.lodge?'lodge':row.kind==='Santa'?'santa':handwritten||row.kind==='Incident'?'elves':row.kind==='Alert'&&/sleigh/i.test(row.title)?'sleigh':'dispatch';
  const metadata=[['Classification',row.lodge?'Restricted field dispatch':row.kind==='Santa'?'Family correspondence':'Internal'],['Case',row.case_no],['Department',row.department],['Priority',row.priority],['Investigation',row.investigation],['Corrective action',row.action],['Recognition',row.mission_recognition],['Filed by',row.signature]];
  openPanel((picture?'<div class="letter-illustration" style="--picture:var(--'+picture+')"></div>':'')+'<section class="letter"><span class="tag">'+safe(row.kind)+' · '+dateFmt.format(new Date(row.publish_at))+'</span><h2>'+safe(row.title)+'</h2><p class="'+(handwritten?'handwritten':'')+'">'+safe(handwritten?mirror(row.body):row.body)+'</p>'+
    (handwritten?'':'<dl>'+metadata.filter(([,value])=>value).map(([label,value])=>'<div><dt>'+label+'</dt><dd>'+safe(value)+'</dd></div>').join('')+'</dl>')+'</section>'+juniorBrief(row));
}
const juniorGroups=[['poll','Official polls','☑'],['academy','Junior Academy','✦'],['case','Bureau of Investigations','◈'],['stamp','North Pole Passport','✉'],['innovation','Innovation Lab','⚙'],['mission','Optional mission accomplishments','★']];
const juniorAwardKinds=['academy','case','stamp','service','mission','special'];
const juniorCredentialKinds=['academy','case','service','mission','special'];
const juniorLevel=age=>age<=5?'picture':age<=9?'reader':'advanced';
const juniorOpen=row=>row.enabled&&new Date(row.opens_at)<=now()&&(!row.closes_at||now()<new Date(row.closes_at));
const juniorShown=row=>row.enabled&&new Date(row.opens_at)<=now();
let juniorData={activities:[],entries:[]};
let juniorLoadedUser=null;
let juniorScope='';
let juniorRequest=0;
let juniorCategory=local.get('junior-category','all');
function juniorPractice(office=false) {
  const catalogue=preview.junior||[];
  const entries=local.get('junior-entries',[]);
  const changes=local.get('junior-settings',{});
  const definitions=catalogue.map(({key,...row})=>({...row,...changes[row.id]}));
  const service=definitions.find(row=>row.id==='service');
  if(service&&juniorOpen(service)){
    for(const child of children()) if(entries.some(row=>row.child===child&&['poll','academy','case','stamp','innovation','mission'].includes(row.kind))&&!entries.some(row=>row.child===child&&row.activity==='service'))
      entries.push({child,activity:'service',entry:'',kind:'service',payload:{title:service.title,seal:'❅'},registration:crypto.randomUUID(),earned_at:now().toISOString()});
    local.set('junior-entries',entries);
  }
  const activities=office?definitions:definitions.filter(row=>juniorShown(row)&&row.kind!=='special');
  const visible=entries.filter(entry=>office||definitions.some(row=>row.id===entry.activity&&new Date(row.opens_at)<=now()&&(row.enabled||entry.kind!=='poll')));
  return {activities,entries:visible.slice().sort((a,b)=>new Date(b.earned_at)-new Date(a.earned_at))};
}
function juniorCurrent() {
  return preview?juniorPractice(isParent()):juniorLoadedUser===app.session?.user.id&&juniorScope===String(isParent())?juniorData:{activities:[],entries:[]};
}
const juniorVisible=()=>juniorCurrent().activities.filter(juniorShown);
const juniorReleased=()=>juniorVisible().some(row=>row.kind==='poll');
const juniorEntries=child=>juniorCurrent().entries.filter(row=>row.child===child);
const juniorDate=value=>dateFmt.format(new Date(value))+' · '+timeFmt.format(new Date(value))+' EST';
function juniorParticipant(){
  const saved=local.get('junior-participant','');
  return children().includes(saved)||saved==='Together'?saved:children()[0]||'';
}
function juniorPeople(together=false) {
  const selected=juniorParticipant();
  if(selected==='Together') return together?children():[];
  return children().includes(selected)?[selected]:[];
}
function juniorSelector(){
  return '<label class="junior-select">On duty <select data-j-participant>'+[...children(),'Together'].map(child=>'<option'+(child===juniorParticipant()?' selected':'')+'>'+safe(child)+'</option>').join('')+'</select></label>';
}
async function juniorRefresh(office=isParent()) {
  if(preview) return juniorPractice(office);
  const request=++juniorRequest;
  const client=app.db,user=app.session?.user.id;
  const data=checked(await client.rpc('junior_view',{office}));
  if(request!==juniorRequest||client!==app.db||user!==app.session?.user.id||office!==isParent()) return null;
  juniorData=data;
  juniorLoadedUser=user;
  juniorScope=String(office);
  return data;
}
function juniorAward(row) {
  return '<span class="junior-seal" aria-hidden="true">'+safe(row.payload.seal||'✦')+'</span><span><strong>'+safe(row.payload.title)+'</strong><small>'+juniorDate(row.earned_at)+'</small></span>';
}
function juniorRecordLink(child) {
  if(!juniorVisible().some(row=>row.id==='achievements')) return '';
  return '<button class="quiet junior-record-link" data-j-record="'+safe(child)+'">Honorary personnel record</button>';
}
function juniorRecord(child) {
  const index=children().indexOf(child);
  if(index<0||(!isParent()&&!juniorVisible().some(row=>row.id==='achievements'))) return;
  const profile=app.data.family_tracking.find(row=>row.child===child);
  const track=profile.badge_track||index+1;
  const id='NP-JR-'+String(track).padStart(2,'0');
  const titles={1:'Junior Field Analyst',2:'Junior Workshop Liaison',3:'Junior North Pole Explorer'};
  const rows=juniorEntries(child);
  openPanel('<section class="junior-certificate"><span class="junior-seal" aria-hidden="true">❅</span><span class="tag">'+safe(id)+'</span><h2>'+safe(child)+'</h2><p>'+safe(titles[track]||'Honorary Junior Personnel')+'</p><p>Honorary activities are separate from household assessments and gift records.</p></section>'+passportLink(child)+
    '<div class="junior-records">'+rows.filter(row=>juniorCredentialKinds.includes(row.kind)).map(row=>'<button class="junior-award" data-j-certificate="'+safe(child)+'" data-j-id="'+safe(row.activity)+'" data-j-entry="'+safe(row.entry)+'">'+juniorAward(row)+'<span class="document-view-label">View Certificate</span></button>').join('')+
    rows.filter(row=>row.kind==='innovation').map(row=>'<article><strong>'+safe(row.payload.category)+'</strong><p>'+safe(row.payload.idea)+'</p><small>'+juniorDate(row.earned_at)+'</small></article>').join('')+
    (rows.some(row=>juniorAwardKinds.includes(row.kind)||row.kind==='innovation')?'':'<p>Your honorary record is ready for its first entry.</p>')+'</div>');
}
const documentIdentities={
 magic:['Christmas Magic Laboratory','#413b70',0],
 reindeer:['Reindeer Operations','#245643',1],
 toy:['Workshop Quality Assurance','#743540',2],
 detective:['Bureau of Investigations','#225661',3],
 safety:['Workshop Safety','#7a3334',4],
 engineer:['Workshop Engineering','#78512c',5],
 scout:['Scout Elf Academy','#283d63',6],
 spirit:['Office of Christmas Spirit','#694323',7],
};
const passportStops=[
 ['santa-office','Santa’s Executive Office','dispatch','Read the dispatch docket.'],
 ['elf-personnel','Elf Personnel Department','personnel','Open the personnel dossier.'],
 ['frostwick','Frostwick Family Archives','personnel','Visit the family registry.'],
 ['scout-academy','Scout Elf Academy','personnel','Visit the Scout Elf Academy.'],
 ['postal','North Pole Postal Service','dispatch','Visit the postal desk.'],
 ['toy-floor','Toy Manufacturing Division','workshop','Visit the toy production records.'],
 ['reindeer-ops','Reindeer Operations','sleigh','Visit the reindeer operations board.'],
 ['sleigh-command','Sleigh Command','sleigh','Visit the flight board.'],
 ['magic-lab','Christmas Magic Laboratory','workshop','Visit the workshop laboratory.'],
 ['bureau','Bureau of Investigations','junior','Open the investigation register.'],
 ['innovation-stamp','Workshop Innovation Lab','junior','Visit the innovation register.'],
 ['junior-stamp','Junior North Pole Division','junior','Visit the Junior Division.']
];
const juniorTrack=child=>app.data.family_tracking.find(row=>row.child===child)?.badge_track||children().indexOf(child)+1;
const juniorTitle=child=>({1:'Junior Field Analyst',2:'Junior Workshop Liaison',3:'Junior North Pole Explorer'}[juniorTrack(child)]||'Honorary Junior Personnel');
const juniorId=child=>'NP-JR-'+String(juniorTrack(child)).padStart(2,'0');
const registration=row=>String(row.registration||[row.activity,row.entry||'01',row.earned_at.replace(/\D/g,'').slice(0,17)].join('-')).replaceAll('-','').toUpperCase().match(/.{1,8}/g).join(' ');
const documentDate=value=>dashboardDate.format(new Date(value)).replace(/^[^,]+, /,'')+' EST';
const documentArtPromises=new Map();
function documentArt(name) {
  // The embedded preview supplies data URLs. Production serves the approved WebP sheets.
  const css=getComputedStyle(document.documentElement).getPropertyValue('--'+name).trim();
  const embedded=css.slice(4,-1).replace(/^["']|["']$/g,'');
  if(embedded.startsWith('data:')) return Promise.resolve(embedded);
  if(!documentArtPromises.has(name)) documentArtPromises.set(name,(async()=>{
    for(const path of ['art/'+name+'.webp',name+'.webp']){
      try{
        const response=await fetch(new URL(path,document.baseURI),{cache:'no-cache'});
        if(!response.ok||!response.headers.get('content-type')?.startsWith('image/')) continue;
        const blob=await response.blob();
        const image=await createImageBitmap(blob);
        image.close();
        return await new Promise((resolve,reject)=>{
          const reader=new FileReader();
          reader.onload=()=>resolve(reader.result);
          reader.onerror=()=>reject(reader.error);
          reader.readAsDataURL(blob);
        });
      }catch{ /* Try the legacy root placement before showing the record without artwork. */ }
    }
    documentArtPromises.delete(name);
    return null;
  })());
  return documentArtPromises.get(name);
}
const documentArtNotice='<p class="junior-memo" role="status">Your record is saved. The artwork is temporarily unavailable. Close and reopen this document to try again.</p>';
function diplomaMarkup(row,art) {
  const [department,color,crest]=documentIdentities[row.activity]||[
    row.kind==='case'?'Bureau of Investigations':'Junior North Pole Division',
    '#35554b',row.kind==='case'?3:8
  ];
  const signer='Hollis Pine';
  const signingRole='Head Elf of the North Pole';
  const title=row.payload.title;
  const isCase=row.kind==='case';
  const midpoint=Math.ceil(title.length/2);
  const breakAt=title.lastIndexOf(' ',midpoint)>0?title.lastIndexOf(' ',midpoint):midpoint;
  const lines=title.length>57?[title.slice(0,breakAt).trim(),title.slice(breakAt).trim()]:[title];
  const crestImage=(x,y,size,index)=>!art?'':'<svg x="'+x+'" y="'+y+'" width="'+size+'" height="'+size+'" viewBox="'+(index%3)*100+' '+Math.floor(index/3)*100+' 100 100"><image width="300" height="300" preserveAspectRatio="none" href="'+safe(art)+'"/></svg>';
  const corners=[[56,56,0],[1144,56,90],[1144,744,180],[56,744,270]];
  return '<svg class="official-diploma" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" role="img" aria-label="'+safe(title+' awarded to '+row.child)+'">'+
    '<defs><radialGradient id="paper"><stop stop-color="#fff7df"/><stop offset="1" stop-color="#dfc08a"/></radialGradient><pattern id="grain" width="10" height="7" patternUnits="userSpaceOnUse"><path d="M1 2h2m3 3h1" stroke="#815a34" stroke-width=".5" opacity=".14"/></pattern><pattern id="guilloche" width="28" height="16" patternUnits="userSpaceOnUse"><path d="M0 8Q7-5 14 8t14 0M0 8q7 13 14 0t14 0" fill="none" stroke="#a16f30" stroke-width=".8"/></pattern></defs>'+
    '<rect width="1200" height="800" fill="url(#paper)"/><rect width="1200" height="800" fill="url(#grain)"/>'+
    '<rect x="25" y="25" width="1150" height="750" rx="16" fill="none" stroke="'+color+'" stroke-width="5"/><rect x="33" y="33" width="1134" height="734" rx="12" fill="none" stroke="url(#guilloche)" stroke-width="12"/><rect x="48" y="48" width="1104" height="704" rx="10" fill="none" stroke="#94632f" stroke-width="2"/><rect x="56" y="56" width="1088" height="688" rx="8" fill="none" stroke="#b58b4a"/>'+
    corners.map(([x,y,angle])=>'<g transform="translate('+x+' '+y+') rotate('+angle+')" fill="none" stroke="#957036"><path stroke-width="2" d="M0 116C42 110 8 70 45 45S110 43 116 0M0 89C28 72 17 45 45 45S72 28 89 0M10 65C32 41 20 21 51 13M65 10C41 32 21 20 13 51"/><path d="M37 35q18-24 29-15q-3 17-26 19m-5-2q-24 18-15 29q17-3 19-26"/><circle cx="18" cy="18" r="5"/><circle cx="91" cy="18" r="3"/><circle cx="18" cy="91" r="3"/></g>').join('')+
    '<g opacity=".94">'+crestImage(529,65,142,crest)+'</g><path d="M231 182h251m236 0h251M185 549h830" fill="none" stroke="#a88248"/>'+
    '<g text-anchor="middle" font-family="Georgia,serif" fill="#493322"><text x="600" y="235" letter-spacing="5" font-size="22" font-weight="bold">THE OFFICE OF SAINT NICHOLAS</text>'+
    '<text x="600" y="270" font-size="18" letter-spacing="2" fill="'+color+'">'+safe(department)+'</text><text x="600" y="320" font-size="20" font-style="italic">This certifies that</text>'+
    '<text x="600" y="419" font-size="'+(row.child.length>16?65:96)+'" font-family="Brush Script MT, Segoe Script, Georgia, cursive" font-style="italic" fill="'+color+'">'+safe(row.child)+'</text>'+
    '<text x="600" y="476" font-size="20" font-style="italic">'+(isCase?'has examined the evidence and resolved':'has earned the honorary distinction of')+'</text>'+
    lines.map((line,i)=>'<text x="600" y="'+(lines.length===1?527:510+i*28)+'" font-size="'+(lines.length===1?Math.min(33,Math.floor(1400/line.length)):24)+'" font-weight="bold" fill="'+color+'">'+safe(line)+'</text>').join('')+
    '<text x="287" y="611" font-size="20">'+safe(documentDate(row.earned_at))+'</text><text x="287" y="637" font-size="13" letter-spacing="2">DATE EARNED</text>'+
    '<text x="892" y="611" font-size="29" font-family="Brush Script MT, Segoe Script, Georgia, cursive" font-style="italic">'+safe(signer)+'</text><path d="M716 621h352" fill="none" stroke="#a88248"/><text x="892" y="643" font-size="14" letter-spacing=".7" fill="'+color+'">'+safe(signingRole)+'</text>'+
    '<text x="600" y="717" font-size="16" letter-spacing="2">REGISTRATION  '+safe(registration(row))+'</text></g>'+
    '<g class="official-ink-seal"><circle cx="600" cy="622" r="52" fill="'+color+'" stroke="#9d7137" stroke-width="3"/><circle cx="600" cy="622" r="44" fill="none" stroke="#efce89" stroke-width="1.6"/><text x="600" y="622" fill="#f5d58d" text-anchor="middle" font-family="Georgia" font-size="31">✦</text><text x="600" y="644" fill="#f5d58d" text-anchor="middle" font-family="Georgia" letter-spacing="2" font-size="10">CERTIFIED</text></g></svg>';
}
let currentDocument=null;
async function juniorCertificate(child,id,entry,celebrate=false) {
  const row=juniorEntries(child).find(item=>item.activity===id&&item.entry===entry&&juniorAwardKinds.includes(item.kind));
  if(!row) return;
  const art=await documentArt('junior-crests');
  const svg=diplomaMarkup(row,art);
  const fresh=celebrate?'<div class="credential-celebration" aria-hidden="true"><i>✦</i><i>✧</i><i>✦</i><i>✧</i><i>✦</i></div><p role="status" class="credential-awarded">Credential earned. Filed in '+safe(child)+'’s honorary personnel record.</p>':'';
  openPanel('<div class="official-document '+(celebrate?'is-awarded':'')+'">'+fresh+svg+(art?'':documentArtNotice)+
    (row.payload.resolution?'<p class="junior-memo"><strong>Official case resolution</strong><br>'+safe(row.payload.resolution)+'</p>':'')+
    '<div class="toolbar document-actions"><button class="quiet" data-j-print>Print Certificate</button><button class="button" data-j-pdf>Download Certificate as PDF</button></div></div>');
  currentDocument={kind:'certificate',markup:svg,filename:'North-Pole-'+child+'-'+id+'.pdf'};
  dialog.classList.add('official-window');
  dialog.scrollTop=0;
}
function stampMarkup(id,row,art) {
  const i=passportStops.findIndex(stop=>stop[0]===id);
  if(i<0)return '';
  return '<figure class="passport-stamp '+(row?'earned':'unearned')+'">'+(art?'<svg viewBox="0 0 100 100" aria-hidden="true"><svg width="100" height="100" viewBox="'+(i%4)*100+' '+Math.floor(i/4)*100+' 100 100"><image width="400" height="300" preserveAspectRatio="none" href="'+safe(art)+'"/></svg></svg>':'')+'<figcaption><strong>'+safe(passportStops[i][1])+'</strong><small>'+(row?documentDate(row.earned_at):'Stamp not collected')+'</small></figcaption></figure>';
}
const passportNames=['Cover','Identification','Places & posts','Crews & workshops','Flight & discovery','Destination directory'];
let openPassport=null;
async function juniorPassport(child,firstPage=0) {
  if(!children().includes(child)||!juniorVisible().some(row=>row.id==='passport')) return;
  const issueActivity=juniorVisible().find(row=>row.id==='passport');
  let issue=juniorEntries(child).find(row=>row.kind==='passport');
  if(!issue){
    if(preview) juniorPracticeSubmit(issueActivity,[child],{});
    else checked(await app.db.rpc('junior_submit',{participants:[child],activity_id:'passport',response:{}}));
    await juniorRefresh();
    issue=juniorEntries(child).find(row=>row.kind==='passport');
  }
  if(!issue)throw Error('Could not open the passport. Try again.');
  const [art,crests]=await Promise.all([documentArt('junior-stamps'),documentArt('junior-crests')]);
  openPassport={child,issue,art,crests,index:firstPage};
  passportPage(firstPage);
}
function passportPages({child,issue,art,crests}) {
  const stamps=juniorEntries(child).filter(row=>row.kind==='stamp');
  const earned=id=>stamps.find(row=>row.activity===id);
  const crest=!crests?'':'<svg class="passport-crest" viewBox="200 200 100 100" aria-hidden="true"><image width="300" height="300" preserveAspectRatio="none" href="'+safe(crests)+'"/></svg>';
  const cover='<section class="passport-cover"><div class="passport-frame"><span>OFFICE OF SAINT NICHOLAS</span>'+crest+'<h2>North Pole<br>Passport</h2><p>Junior Personnel</p><span>✦ &nbsp; NORTH POLE GOVERNMENT &nbsp; ✦</span></div></section>';
  const identification='<section class="passport-sheet passport-id"><span class="passport-kicker">01 · Identification</span><h2>Official bearer</h2><div class="passport-id-grid">'+crest+'<dl><div><dt>Full name</dt><dd class="passport-name">'+safe(child)+'</dd></div><div><dt>Honorary assignment</dt><dd>'+safe(juniorTitle(child))+'</dd></div><div><dt>Personnel ID</dt><dd>'+safe(juniorId(child))+'</dd></div><div><dt>Passport number</dt><dd>NP '+safe(registration(issue))+'</dd></div><div><dt>Issued</dt><dd>'+documentDate(issue.earned_at)+'</dd></div></dl></div><p>Issuing authority · Office of Saint Nicholas</p><p class="passport-signature">Santa Claus</p></section>';
  const spreads=[0,4,8].map((offset,i)=>'<section class="passport-sheet"><span class="passport-kicker">0'+(i+2)+' · Department visas</span><h2>'+passportNames[i+2]+'</h2><div class="passport-stamps">'+passportStops.slice(offset,offset+4).map(([id])=>stampMarkup(id,earned(id),art)).join('')+'</div></section>');
  const available=juniorVisible();
  const directory='<section class="passport-sheet"><span class="passport-kicker">05 · Travel directory</span><h2>Destination directory</h2><p>'+stamps.length+' collected · '+Math.max(0,passportStops.length-stamps.length)+' remaining</p><ul class="passport-stops">'+passportStops.map(([id,title,,hint])=>{
    const row=available.find(activity=>activity.id===id);
    return '<li>'+stampMarkup(id,earned(id),art)+'<div><p>'+safe(hint)+'</p><small>'+(row&&juniorOpen(row)?'Available now':'Unavailable')+'</small>'+
      (row&&juniorOpen(row)?'<button class="quiet" data-j-pass-visit="'+id+'">'+(earned(id)?'Visit again':'Visit & stamp')+'</button>':'')+'</div></li>';
  }).join('')+'</ul></section>';
  return [cover,identification,...spreads,directory];
}
function passportPage(index) {
  if(!openPassport)return;
  const {child}=openPassport;
  const pages=passportPages(openPassport);
  const pageIndex=Math.max(0,Math.min(pages.length-1,index));
  const state={...openPassport,index:pageIndex};
  openPanel('<div class="passport-book" data-passport-page="'+pageIndex+'">'+pages[pageIndex]+'</div>'+(state.art&&state.crests?'':documentArtNotice)+'<div class="toolbar passport-nav"><button class="quiet" data-j-page="'+(pageIndex-1)+'" '+(!pageIndex?'disabled':'')+'>Previous page</button>'+
    '<label>Passport page <select data-j-pass-page>'+passportNames.map((name,i)=>'<option value="'+i+'" '+(i===pageIndex?'selected':'')+'>'+safe(name)+'</option>').join('')+'</select></label>'+
    '<button class="quiet" data-j-page="'+(pageIndex+1)+'" '+(pageIndex===pages.length-1?'disabled':'')+'>Next page</button><button class="button" data-j-print>Print Passport</button></div>');
  openPassport=state;
  dialog.classList.add('official-window','passport-window');
  currentDocument={kind:'passport',markup:pages.slice(0,5).join('')};
  dialog.scrollTop=0;
  tell(child+'’s passport · '+passportNames[pageIndex]);
}
async function passportVisit(id) {
  const state=openPassport;
  const row=juniorVisible().find(item=>item.id===id&&item.kind==='stamp');
  if(!state||!row||!juniorOpen(row))throw Error('This destination is unavailable.');
  const child=state.child;
  const existing=juniorEntries(child).find(item=>item.activity===id);
  if(!existing){
    if(preview) juniorPracticeSubmit(row,[child],{});
    else checked(await app.db.rpc('junior_submit',{participants:[child],activity_id:id,response:{}}));
    await juniorRefresh();
  }
  const stamp=juniorEntries(child).find(item=>item.activity===id);
  if(!stamp)throw Error('The stamp could not be saved. Please try again.');
  openPanel('<section class="passport-sheet passport-reveal '+(!existing?'is-stamping':'')+'"><span class="passport-kicker">Office of Saint Nicholas · Passport Desk</span><h2>'+(!existing?'Stamp collected':'Already stamped')+'</h2>'+stampMarkup(id,stamp,state.art)+
    '<p>Filed in '+safe(child)+'’s passport.</p><div class="toolbar"><button class="quiet" data-j-page="'+state.index+'">Back to Passport</button><button class="button" data-j-destination="'+id+'">Open destination</button></div></section>');
  openPassport=state;
  dialog.classList.add('official-window','passport-window');
  dialog.scrollTop=0;
}
function visitJuniorDestination(row) {
  dialog.close();
  juniorCategory='all';
  const {route,target}=row.content;
  const scroll=()=>requestAnimationFrame(()=>$(target)?.scrollIntoView({block:'start'}));
  if(location.hash==='#'+route){render();scroll();}
  else {addEventListener('hashchange',scroll,{once:true});location.hash=route;}
}
function passportLink(child,label='View Passport'){
  return children().includes(child)&&juniorVisible().some(row=>row.id==='passport')?'<button class="quiet passport-link" data-j-passport="'+safe(child)+'">'+label+'</button>':'';
}
function printJuniorDocument() {
  if(!currentDocument)return;
  const sheet=document.createElement('iframe');
  sheet.className='document-print-frame';
  sheet.title='Official North Pole document for printing';
  document.body.append(sheet);
  const doc=sheet.contentDocument;
  const landscape=currentDocument.kind==='certificate';
  doc.open();
  doc.write('<!doctype html><html><head><title>North Pole credentials</title><style>@page{size:letter '+(landscape?'landscape':'portrait')+';margin:.35in}body{margin:0;-webkit-print-color-adjust:exact;print-color-adjust:exact;font-family:Georgia,serif;color:#4e351d}.official-diploma{display:block;width:100%;height:auto}.passport-cover,.passport-sheet{padding:.35in;border:4px double #9f7443;background:#f6e2b5;break-after:page;min-height:8in}.passport-cover{background:#163536;color:#e9c687;text-align:center;padding-top:2in}.passport-sheet:last-child{break-after:auto}.passport-crest{width:135px;height:135px}.passport-stamps{display:grid;grid-template-columns:1fr 1fr;gap:.28in}.passport-stamp{margin:.1in;text-align:center;break-inside:avoid}.passport-stamp>svg{width:130px;height:130px;display:block;margin:auto}.passport-stamp small,.passport-stamp strong{display:block}.unearned{display:none}.passport-kicker,dt{font-size:.8em;text-transform:uppercase;letter-spacing:.08em}dd{margin:0 0 .15in}.passport-signature,.passport-name{font-size:25px;font-style:italic}.passport-id-grid{display:grid;grid-template-columns:160px 1fr;gap:25px}.passport-frame h2{font-size:45px}</style></head><body>'+currentDocument.markup+'<'+'/body><'+'/html>');
  doc.close();
  const win=sheet.contentWindow;
  win.addEventListener('afterprint',()=>sheet.remove(),{once:true});
  setTimeout(()=>{win.focus();win.print();},180);
}
async function downloadJuniorCertificate() {
  if(currentDocument?.kind!=='certificate')return;
  const {markup,filename}=currentDocument;
  const uri=URL.createObjectURL(new Blob([markup.replace('<svg class=', '<svg width="1200" height="800" class=')],{type:'image/svg+xml;charset=utf-8'}));
  try{
    const image=new Image();
    image.src=uri;
    await image.decode();
    const canvas=document.createElement('canvas');canvas.width=2400;canvas.height=1600;
    canvas.getContext('2d').drawImage(image,0,0,2400,1600);
    const jpeg=new Uint8Array(await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.94)).then(blob=>blob.arrayBuffer()));
    const encoder=new TextEncoder(), chunks=[], offsets=[0];
    let bytes=0;
    const write=value=>{const block=typeof value==='string'?encoder.encode(value):value;chunks.push(block);bytes+=block.length;};
    const object=(id,...parts)=>{offsets[id]=bytes;write(id+' 0 obj\n');for(const part of parts)write(part);write('\nendobj\n');};
    const draw='q\n720 0 0 480 36 66 cm\n/Diploma Do\nQ\n';
    write('%PDF-1.4\n');
    object(1,'<< /Type /Catalog /Pages 2 0 R >>');
    object(2,'<< /Type /Pages /Kids [3 0 R] /Count 1 >>');
    object(3,'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 792 612] /Resources << /XObject << /Diploma 4 0 R >> >> /Contents 5 0 R >>');
    object(4,'<< /Type /XObject /Subtype /Image /Width 2400 /Height 1600 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+jpeg.length+' >>\nstream\n',jpeg,'\nendstream');
    object(5,'<< /Length '+draw.length+' >>\nstream\n'+draw+'endstream');
    const start=bytes;
    write('xref\n0 6\n0000000000 65535 f \n'+offsets.slice(1).map(offset=>String(offset).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n');
    const file=URL.createObjectURL(new Blob(chunks,{type:'application/pdf'}));
    const link=document.createElement('a');link.href=file;link.download=filename;document.body.append(link);link.click();link.remove();
    setTimeout(()=>URL.revokeObjectURL(file),1500);
  }finally{URL.revokeObjectURL(uri);}
}
function juniorPollMemo(row,entries) {
  const counts=row.content.options.map((_,index)=>entries.filter(vote=>vote.payload.option===index).length);
  const highest=Math.max(...counts);
  const winners=row.content.options.filter((_,index)=>counts[index]===highest);
  if(!highest) return 'The ballot closed without votes. The office has filed the blank tally for future reference.';
  if(winners.length>1) return 'The ballot ended in a tie between '+winners.join(' and ')+'. The committee has called its next meeting to discuss the possibility of another meeting.';
  return winners[0]+' received the most votes. '+row.content.description;
}
function juniorPollResults(row) {
  const entries=juniorCurrent().entries.filter(entry=>entry.activity===row.id);
  const total=entries.length;
  return '<ul class="junior-tallies">'+row.content.options.map((option,index)=>{
    const count=entries.filter(entry=>entry.payload.option===index).length;
    return '<li><span>'+safe(option)+'</span><progress aria-label="'+safe(option)+' tally" value="'+count+'" max="'+Math.max(total,1)+'"></progress><strong>'+count+'</strong></li>';
  }).join('')+'</ul><p>'+total+' of '+children().length+' participants voted.</p>'+
    (juniorOpen(row)?'':'<p class="junior-memo"><strong>Official follow-up</strong><br>'+safe(juniorPollMemo(row,entries))+'</p>');
}
function juniorPage() {
  const visible=juniorVisible();
  if(juniorCategory!=='all'&&!visible.some(row=>row.kind===juniorCategory)) juniorCategory='all';
  const child=juniorParticipant();
  const entries=juniorEntries(child);
  const awards=entries.filter(row=>juniorCredentialKinds.includes(row.kind)).slice(0,4);
  const groups=juniorGroups.map(([kind,label,seal])=>{
    const rows=visible.filter(row=>row.kind===kind);
    if(!rows.length||juniorCategory!=='all'&&juniorCategory!==kind) return '';
    const stampCount=entries.filter(entry=>entry.kind==='stamp').length;
    const stampExtra=kind==='stamp'?'<small>'+stampCount+' / '+rows.length+' available stamps</small>':'';
    return '<section class="junior-section" data-render-key="junior-'+kind+'" id="junior-'+(kind==='case'?'cases':kind)+'"><h2><span aria-hidden="true">'+seal+'</span> '+label+'</h2>'+stampExtra+
      (kind==='stamp'?passportLink(child,'Open Passport & Destination Directory'):'')+'<div class="junior-register">'+rows.map(row=>{
        const earned=entries.find(entry=>entry.activity===row.id);
        const status=kind==='poll'?juniorOpen(row)?earned?'Voted · editable':'Ballot open':'Ballot closed':kind==='stamp'&&aStampEarned(row)?'Stamped':earned?'Recorded':'Available';
        return '<button class="junior-dossier" data-j-open="'+row.id+'" data-render-key="'+row.id+'"><span class="junior-seal" aria-hidden="true">'+safe(row.content.seal||seal)+'</span><span><strong>'+safe(row.title)+'</strong><small>'+safe(status)+'</small></span><span aria-hidden="true">›</span></button>';
      }).join('')+'</div></section>';
  }).join('');
  return '<section class="junior-mast" aria-labelledby="junior-title"><span class="tag">Honorary personnel · North Pole HQ</span><h1 id="junior-title">Junior North Pole <em>Division</em></h1><p>Pick an assignment, follow a clue, or leave the workshop a good idea.</p></section>'+
    '<div class="junior-controls">'+juniorSelector()+'<label>Show <select id="junior-category"><option value="all">All assignments</option>'+juniorGroups.filter(([key])=>visible.some(row=>row.kind===key)).map(([key,label])=>'<option value="'+key+'" '+(key===juniorCategory?'selected':'')+'>'+label+'</option>').join('')+'</select></label>'+
    (visible.some(row=>row.id==='achievements')&&children().includes(child)?juniorRecordLink(child):'')+passportLink(child,'My North Pole Passport')+'</div>'+
    (awards.length?'<section class="junior-section"><h2>Recently earned</h2><div class="junior-recent">'+awards.map(row=>'<button class="junior-award" data-j-certificate="'+safe(child)+'" data-j-id="'+safe(row.activity)+'" data-j-entry="'+safe(row.entry)+'">'+juniorAward(row)+'<span class="document-view-label">View Certificate</span></button>').join('')+'</div></section>':'')+
    (groups||'<p>The Junior office is preparing its first assignments.</p>');
}
const aStampEarned=row=>juniorPeople(true).length&&juniorPeople(true).every(child=>juniorEntries(child).some(entry=>entry.activity===row.id));
function juniorBrief(post) {
  const poll=juniorVisible().filter(row=>row.kind==='poll').find(row=>post?(/\bpajama/i.test(post.title)&&row.id==='pajamas')||(/cocoa/i.test(post.title)&&row.id==='cocoa')||(/cookie/i.test(post.title)&&row.id==='cookie')||(/reindeer/i.test(post.title)&&row.id==='overtime'):juniorOpen(row));
  if(!poll) return '';
  return '<section class="junior-wire" data-render-key="junior-ballot"><span class="tag">Junior Division · '+(juniorOpen(poll)?'Open ballot':'Ballot results')+'</span><p>'+safe(poll.title)+'</p><button class="quiet" data-j-open="'+poll.id+'">'+(juniorOpen(poll)?'Open ballot':'Read results')+'</button></section>';
}
function juniorActivity(id) {
  const row=juniorVisible().find(activity=>activity.id===id);
  if(!row) return;
  if(row.kind==='stamp') {
    const child=juniorParticipant();
    if(children().includes(child)) void juniorPassport(child,5).catch(error=>tell(error.message));
    else {openPanel('<h2>Choose a passport bearer</h2>'+juniorSelector());panel.dataset.juniorActivity=row.id;}
    return;
  }
  const together=['innovation','mission'].includes(row.kind);
  const people=juniorPeople(together);
  const current=juniorCurrent().entries.find(entry=>entry.child===people[0]&&entry.activity===id);
  const c=row.content;
  const artwork=['workshop','dispatch'].includes(c.art)?'<div class="letter-illustration" style="--picture:var(--'+c.art+')" role="img" aria-label="'+(c.art==='workshop'?'North Pole workshop':'North Pole evidence desk')+'"></div>':'';
  let body=artwork+'<span class="tag">'+safe(c.case?'Case '+c.case:c.department||'Junior North Pole Division')+'</span><h2>'+safe(row.title)+'</h2><p>'+safe(c.description)+'</p>'+juniorSelector();
  if(row.kind==='poll') body+=juniorPollResults(row)+(row.closes_at?'<p>Closes '+juniorDate(row.closes_at)+'</p>':'');
  if(row.kind==='case') body+=['clues','witnesses','suspects'].map((key,index)=>'<details class="junior-evidence" '+(index===0?'open':'')+'><summary>'+['Evidence and clues','Witness statements','Suspect profiles'][index]+'</summary><ul>'+c[key].map(val=>'<li>'+safe(val)+'</li>').join('')+'</ul></details>').join('')+(current?'<p class="junior-memo"><strong>Official case resolution</strong><br>'+safe(current.payload.resolution)+'</p>':'');
  if(!juniorOpen(row)||!people.length){openPanel(body+(!people.length?'<p>Choose one junior agent for this assignment.</p>':''));panel.dataset.juniorActivity=row.id;return;}
  let form='';
  if(row.kind==='poll') form='<fieldset><legend>Your vote</legend>'+c.options.map((opt,index)=>'<label class="junior-choice"><input required type="radio" name="option" value="'+index+'" '+(current?.payload.option===index?'checked':'')+'> '+safe(opt)+'</label>').join('')+'</fieldset>';
  if(row.kind==='academy'||row.kind==='case'){
    const profile=app.data.family_tracking.find(record=>record.child===people[0]);
    const qs=c.levels[juniorLevel(profile.age)];
    form=qs.map(({prompt,options,pictures,hint},index)=>'<fieldset data-j-question="'+index+'"><legend>'+(index+1)+'. '+safe(prompt)+'</legend><div class="'+(pictures?'junior-picture-choices':'')+'">'+options.map((value,i)=>'<label class="junior-choice"><input required type="radio" name="q'+index+'" value="'+i+'">'+(pictures?'<span class="junior-picture" aria-hidden="true">'+safe(pictures[i])+'</span>':'')+'<span>'+safe(value)+'</span></label>').join('')+'</div><p class="junior-hint" hidden>'+safe(hint)+'</p></fieldset>').join('');
  }
  if(row.kind==='stamp') form='<p>Open this department’s dossier. The passport desk stamps your record automatically.</p>';
  if(row.kind==='innovation') form=field('Category','<select name="category">'+c.categories.map(value=>'<option>'+safe(value)+'</option>').join('')+'</select>')+field('Your idea','<textarea name="idea" maxlength="700" required></textarea>')+'<small>Dictation or help from a sibling or grown-up is welcome.</small>';
  if(row.kind==='mission'){
    const missions=due().filter(item=>item.kind==='Mission'&&item.completed&&!item.archived&&!item.lodge);
    if(!missions.length) {openPanel(body+'<p>Completed household missions will appear here. This is optional.</p>');return;}
    form=field('Existing completed mission','<select name="mission">'+missions.map(item=>'<option value="'+item.id+'">'+safe(item.title)+'</option>').join('')+'</select>');
  }
  const actions={poll:current?'Update vote':'Cast vote',academy:'Complete training',case:'Submit findings',stamp:'Visit department',innovation:'Send idea',mission:'Record participation'};
  openPanel(body+'<form class="stack" id="junior-activity" data-j-id="'+row.id+'">'+form+'<button class="button">'+actions[row.kind]+'</button><p class="error" data-error role="status"></p></form>');
}
function juniorPracticeSubmit(row,people,response) {
  const record=preview.junior.find(definition=>definition.id===row.id);
  let payload={title:row.title,seal:row.content.seal||'✦'};
  let entry='';
  if(row.kind==='academy'||row.kind==='case'){
    const correct=record.key[juniorLevel(app.data.family_tracking.find(profile=>profile.child===people[0]).age)];
    const revisit=correct.flatMap((option,index)=>option===response.answers[index]?[]:[index]);
    if(revisit.length) return {success:false,revisit};
    if(row.kind==='case') payload={...payload,resolution:record.key.resolution,findings:response.answers};
  }
  if(row.kind==='poll') payload.option=response.option;
  if(row.kind==='innovation'){
    if(!response.idea.trim()) throw Error('Add a short idea first.');
    entry=crypto.randomUUID(); payload={...payload,category:response.category,idea:response.idea.trim()};
  }
  if(row.kind==='mission'){
    const complete=due().find(item=>String(item.id)===response.mission&&item.kind==='Mission'&&item.completed&&!item.lodge&&!item.archived);
    if(!complete) throw Error('Choose a completed mission.');
    entry=response.mission;payload.title=complete.title;
  }
  const rows=local.get('junior-entries',[]);
  for(const child of people){
    const existing=rows.find(saved=>saved.child===child&&saved.activity===row.id&&saved.entry===entry);
    if(!existing) rows.push({child,activity:row.id,entry,kind:row.kind,payload,registration:crypto.randomUUID(),earned_at:now().toISOString()});
    else if(row.kind==='poll') existing.payload=payload;
  }
  local.set('junior-entries',rows);
  return {success:true,resolution:record.key.resolution};
}
async function juniorSubmit(form,data) {
  const row=juniorVisible().find(activity=>activity.id===form.dataset.jId);
  if(!row||!juniorOpen(row)) throw Error('This assignment is closed or unavailable.');
  const people=juniorPeople(['innovation','stamp','mission'].includes(row.kind));
  if(!people.length) throw Error('Choose a participant.');
  const response=row.kind==='poll'?{option:Number(data.option)}:row.kind==='innovation'?{category:data.category,idea:data.idea}:row.kind==='mission'?{mission:data.mission}:
    {answers:[...form.querySelectorAll('[data-j-question]')].map((_,index)=>Number(data['q'+index]))};
  const entryId=row.kind==='mission'?response.mission:'';
  const firstAward=!juniorEntries(people[0]).some(saved=>saved.activity===row.id&&saved.entry===entryId);
  const result=preview?juniorPracticeSubmit(row,people,response):checked(await app.db.rpc('junior_submit',{participants:people,activity_id:row.id,response}));
  if(!result.success){
    form.querySelector('[data-error]').textContent='Good detective work. Take another look at the clues marked below.';
    for(const item of form.querySelectorAll('[data-j-question]')) item.querySelector('.junior-hint').hidden=!result.revisit.includes(Number(item.dataset.jQuestion));
    form.querySelector('[data-j-question="'+result.revisit[0]+'"]')?.scrollIntoView({block:'nearest'});
    return;
  }
  await juniorRefresh();
  if(row.kind==='stamp'){
    dialog.close();
    juniorCategory='all';
    const route=row.content.route;
    const move=()=>requestAnimationFrame(()=>$(row.content.target)?.scrollIntoView({block:'start'}));
    if(location.hash==='#'+route){render(); move();}
    else {addEventListener('hashchange',move,{once:true});location.hash=route;}
    tell('Passport stamped.');
  } else if(row.kind==='poll') {
    juniorActivity(row.id);
    tell('Ballot recorded.');
  } else if(row.kind==='innovation') {
    openPanel('<section class="junior-certificate"><span class="junior-seal" aria-hidden="true">⚙</span><span class="tag">Automatic workshop receipt</span><h2>Idea received</h2><p>Experimental Christmas Innovation has your proposal. Engineering will check its magical feasibility and locate the correct clipboard.</p><p>Filed for '+safe(people.join(', '))+'.</p></section>');
  } else {
    await juniorCertificate(people[0],row.id,entryId,firstAward);
  }
}
async function juniorOffice() {
  if(!isParent()) return;
  const data=await juniorRefresh(true);
  if(!data||!isParent())return;
  const summary=children().map(child=>'<li><strong>'+safe(child)+'</strong> · '+data.entries.filter(row=>row.child===child).length+' records</li>').join('');
  const documents=children().map(child=>'<section class="junior-office-entry"><strong>'+safe(child)+'</strong><div class="toolbar">'+passportLink(child)+'<button class="quiet" data-j-record="'+safe(child)+'">View Credentials</button></div></section>').join('');
  openPanel('<span class="tag">Restricted · Junior Division</span><h2>Junior North Pole Operations</h2>'+documents+'<ul>'+summary+'</ul><button class="button" data-j-issue>Issue special credential</button>'+
    data.activities.filter(row=>row.kind!=='special').map(row=>{
      const records=data.entries.filter(entry=>entry.activity===row.id);
      return '<details class="junior-evidence"><summary>'+safe(row.title)+' · '+records.length+' records</summary><p>'+safe(row.content.description)+'</p><p>'+(row.enabled?'Enabled':'Disabled')+' · '+juniorDate(row.opens_at)+'</p>'+
        '<div class="toolbar"><button class="quiet" data-j-schedule="'+row.id+'">Change schedule</button><button class="quiet" data-j-preview="'+row.id+'">Preview activity</button></div>'+
        (row.kind==='poll'?juniorPollResults(row):'')+records.map(entry=>'<div class="junior-office-entry"><strong>'+safe(entry.child)+'</strong> · '+juniorDate(entry.earned_at)+'<p>'+safe(entry.payload.idea||entry.payload.resolution||(row.kind==='poll'?row.content.options[entry.payload.option]:entry.payload.title))+'</p><button class="quiet" data-j-correct="'+safe(JSON.stringify([entry.child,entry.activity,entry.entry]))+'">Correct or reset</button></div>').join('')+'</details>';
    }).join(''));
}
function juniorAdminEditor(action,value) {
  if(!isParent())return;
  const row=juniorCurrent().activities.find(item=>item.id===value);
  const options=children().map(child=>'<option>'+safe(child)+'</option>').join('');
  let fields='';
  if(action==='schedule'&&row) fields='<input type="hidden" name="activity" value="'+row.id+'"><label><input type="checkbox" name="enabled" '+(row.enabled?'checked':'')+'> Enabled</label>'+
    field('Opens (EST)','<input type="datetime-local" name="opens" required value="'+inputDate(row.opens_at)+'">')+field('Closes (EST)','<input type="datetime-local" name="closes" '+(row.kind==='poll'?'required':'')+' value="'+(row.closes_at?inputDate(row.closes_at):'')+'">');
  if(action==='issue') fields=field('Junior agent','<select name="child">'+options+'</select>')+field('Honorary credential title','<input name="title" maxlength="120" required>');
  if(action==='move'){
    const [child,activity,entry]=JSON.parse(value);
    fields='<p>Current participant: '+safe(child)+'</p><input type="hidden" name="child" value="'+safe(child)+'"><input type="hidden" name="activity" value="'+safe(activity)+'"><input type="hidden" name="entry" value="'+safe(entry)+'">'+field('Move to','<select name="to">'+options+'</select>')+'<label><input type="checkbox" name="confirmReset"> Confirm removal of this activity record</label><button class="quiet" name="mode" value="reset">Reset this entry</button>';
  }
  openPanel('<h2>'+({schedule:'Activity schedule',issue:'Issue honorary credential',move:'Correct participation'}[action])+'</h2><form class="stack" id="junior-admin" data-j-action="'+action+'">'+fields+'<button class="button" name="mode" value="save">Save change</button><p class="error" data-error role="alert"></p></form>');
}
async function juniorManage(form,data,submitter){
  if(!isParent())throw Error('Parent clearance required.');
  const action=submitter?.value==='reset'?'reset':form.dataset.jAction;
  if(action==='reset'&&!data.confirmReset) throw Error('Confirm removal first.');
  if(action==='schedule'){
    data.opens=toEastern(data.opens); data.closes=data.closes?toEastern(data.closes):null;data.enabled=data.enabled==='on';
    if(data.closes&&new Date(data.closes)<=new Date(data.opens)) throw Error('Closing time must follow opening time.');
  }
  if(action==='issue'&&!data.title.trim()) throw Error('Enter a credential title.');
  if(!preview) checked(await app.db.rpc('junior_manage',{action,data}));
  else if(action==='schedule'){
    const changes=local.get('junior-settings',{});
    changes[data.activity]={opens_at:data.opens,closes_at:data.closes,enabled:data.enabled};local.set('junior-settings',changes);
  } else {
    const rows=local.get('junior-entries',[]);
    const match=row=>row.child===data.child&&row.activity===data.activity&&row.entry===data.entry;
    if(action==='move'){
      if(data.to!==data.child&&rows.some(row=>row.child===data.to&&row.activity===data.activity&&row.entry===data.entry)) throw Error('This participant already has that record.');
      const row=rows.find(match);if(!row)throw Error('Record unavailable.');row.child=data.to;
    }
    if(action==='issue') rows.push({child:data.child,activity:'special',entry:crypto.randomUUID(),kind:'special',payload:{title:data.title.trim(),seal:'✦'},registration:crypto.randomUUID(),earned_at:now().toISOString()});
    local.set('junior-entries',action==='reset'?rows.filter(row=>!match(row)):rows);
  }
  render(); await juniorOffice();
}

function saveClock(value) {
  app.clock=value; if(!app.familyPreview) local.set('family-post-clock',value); render();
}
document.addEventListener('click',async event=>{
  const category=event.target.closest('a[data-category]');
  if (category && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) nextFilter=category.dataset.category;
  const button=event.target.closest('button');
  if(button?.hasAttribute('data-resume-gift')){
    const form=button.form;
    form.elements.production_percent.value='';
    form.elements.production_percent.focus();
    return;
  }
  if (!button) return;
  const {account:open,filter,read,edit,track,logout}=button.dataset;
  if (button.id==='account'||open!==undefined) account();
  if (button.hasAttribute('data-clearance')) clearanceEntry();
  if(button.dataset.jOpen) juniorActivity(button.dataset.jOpen);
  if(button.dataset.jRecord) juniorRecord(button.dataset.jRecord);
  try {
    if(button.dataset.jCertificate) await juniorCertificate(button.dataset.jCertificate,button.dataset.jId,button.dataset.jEntry);
    if(button.dataset.jPassport) await juniorPassport(button.dataset.jPassport);
    if(button.dataset.jPage!==undefined) passportPage(Number(button.dataset.jPage));
    if(button.dataset.jPassVisit) await passportVisit(button.dataset.jPassVisit);
    if(button.dataset.jDestination) {
      const destination=juniorVisible().find(row=>row.id===button.dataset.jDestination);
      if(destination) visitJuniorDestination(destination);
    }
    if(button.hasAttribute('data-j-print')) printJuniorDocument();
    if(button.hasAttribute('data-j-pdf')) await downloadJuniorCertificate();
  } catch(error) {tell(error.message);}
  if(isParent()){
    if(button.hasAttribute('data-j-office')) {try{await juniorOffice();}catch(error){tell(error.message);}}
    if(button.hasAttribute('data-j-issue')) juniorAdminEditor('issue');
    if(button.dataset.jSchedule) juniorAdminEditor('schedule',button.dataset.jSchedule);
    if(button.dataset.jCorrect) juniorAdminEditor('move',button.dataset.jCorrect);
    if(button.dataset.jPreview){
      const row=juniorCurrent().activities.find(item=>item.id===button.dataset.jPreview);
      if(row) openPanel('<span class="tag">Parent preview · '+juniorDate(row.opens_at)+'</span><h2>'+safe(row.title)+'</h2><p>'+safe(row.content.description)+'</p>'+
        ['options','clues','witnesses','suspects','categories'].map(key=>row.content[key]?'<details><summary>'+safe(key)+'</summary><ul>'+row.content[key].map(value=>'<li>'+safe(value)+'</li>').join('')+'</ul></details>':'').join('')+
        Object.entries(row.content.levels||{}).map(([level,items])=>'<details><summary>'+safe(level)+'</summary><ol>'+items.map(item=>'<li>'+safe(item.prompt)+'</li>').join('')+'</ol></details>').join('')+'<button class="quiet" data-j-office>Back to Junior Operations</button>');
    }
  }
  if (button.hasAttribute('data-leave-office')) leaveOffice();
  if (button.hasAttribute('data-change-pin')&&isParent()&&!preview) clearancePin('change');
  if (preview&&isParent()&&button.hasAttribute('data-reset-preview')) {
    openPanel('<h2>Reset Preview Data?</h2><p>This restores the sample records and clears your test letters, replies, edits, and story clock in this browser.</p>'+
     '<button class="button" data-confirm-reset>Reset and return to HQ</button>');
  }
  if (preview&&isParent()&&button.hasAttribute('data-confirm-reset')) {
    for(const key of ['family-post-data','family-post-clock','read','preview-attempts','guardian-mail','guardian-gifts','junior-entries','junior-settings','junior-participant','junior-category']) local.remove(key);
    app.data=previewSample();
    app.read={};
    app.clock=initialPreviewClock;
    app.officeFilters=initialOfficeFilters();
    void leaveOffice();
    tell('Preview data restored.');
  }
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
  if (button.hasAttribute('data-guardian-letter')) guardianSignIn();
  if (isParent()) {
    try {
      if(button.hasAttribute('data-private-mailbox')) {await refreshGuardian();guardianMailbox();}
      if(button.hasAttribute('data-gift-notes')) await guardianGiftNotes();
      if(button.dataset.guardianTab) guardianMailbox(button.dataset.guardianTab);
      if(button.dataset.guardianCompose) guardianResponse(button.dataset.guardianCompose,button.dataset.draft,button.dataset.thread);
      const mail=guardianRows.find(row=>row.id===(button.dataset.guardianMark||button.dataset.guardianArchive));
      if(mail) {
        await guardianStore(button.dataset.guardianMark?{read_at:now().toISOString()}:{archived:!mail.archived},mail.id);
        await refreshGuardian();
        guardianMailbox(button.dataset.guardianReturn||'Inbox');
      }
    } catch(error) {tell(error.message);}
  }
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
      if (preview) {mission.completed=true;local.set('family-post-data',app.data);render();}
      else {checked(await app.db.rpc('complete_family_mission',{post_id:id}));await load();}
      tell('Mission marked complete.');
    } catch(error) {tell(error.message);button.disabled=false;}
  }
  if (isParent()&&button.dataset.fieldRelease) {
    button.disabled=true;
    try {
      const released=button.dataset.fieldRelease==='yes';
      if (preview) {
        for(const row of all().filter(row=>row.lodge)) row.field_released_at=released?now().toISOString():null;
        local.set('family-post-data',app.data);
        render();
      } else {
        checked(await app.db.rpc('set_field_release',{released}));
        await load();
      }
      tell(released?'Field release authorized.':'Field release closed.');
    } catch(error){tell(error.message);button.disabled=false;}
  }
  if (button.dataset.createKind) editor(null,button.dataset.createKind);
  if (button.dataset.elf) editElf(button.dataset.elf);
  if (isParent()&&button.hasAttribute('data-office-date')) {app.officeFilters.date=button.dataset.officeDate;render();}
  if (isParent()&&button.hasAttribute('data-office-clear')) {app.officeFilters=initialOfficeFilters();render();}
  if (isParent()&&button.hasAttribute('data-family-preview')) {
    app.beforeFamilyPreview=app.clock;
    if (!preview) app.clock=(app.officeFilters.date||dateKey(new Date()))+'T08:00';
    else if (app.officeFilters.date) app.clock=app.officeFilters.date+'T08:00';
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
      if (preview) {
        app.data.transmissions=app.data.transmissions.filter(row=>row.id!==id);
        local.set('family-post-data',app.data);
      } else checked(await app.db.from('transmissions').delete().eq('id',id).select('id').single());
      dialog.close();
      if (preview) render(); else await load();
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
  if(input.hasAttribute('data-j-participant')){
    local.set('junior-participant',input.value);
    const activity=$('#junior-activity')?.dataset.jId||panel.dataset.juniorActivity;
    if(dialog.open&&activity) juniorActivity(activity);
    else render();
    return;
  }
  if(input.hasAttribute('data-j-pass-page')){passportPage(Number(input.value));return;}
  if(input.id==='junior-category'){juniorCategory=input.value;local.set('junior-category',juniorCategory);render();return;}
  if (isParent()&&input.dataset.officeFilter) {
    app.officeFilters[input.dataset.officeFilter]=input.value;
    render();
  }
  if ((preview||app.familyPreview) && input.id==='story-clock'  && input.value && input.checkValidity()) {saveClock(input.value); return;}
});
document.addEventListener('submit',async event=>{
  const form=event.target;
  if (!['junior-activity','junior-admin','guardian-auth','guardian-send','guardian-response','guardian-gifts','clearance-auth','clearance-pin','signin','transmission','tracking','operation','elf-profile','santa-mail','postal-reply','nightly-observations'].includes(form.id)) return;
  event.preventDefault();
  const button=form.querySelector('button');
  const errorBox=form.querySelector('[data-error]');
  button.disabled=true; errorBox.textContent='';
  const data=Object.fromEntries(new FormData(form));
  try {
    if(form.id==='junior-activity'){await juniorSubmit(form,data);return;}
    if(form.id==='junior-admin'){await juniorManage(form,data,event.submitter);return;}
    if(form.id.startsWith('guardian-')) {await submitGuardian(form,data,event.submitter);return;}
    if (['clearance-auth','clearance-pin'].includes(form.id)) {
      await submitClearance(form,data);
      return;
    }
    if (form.id==='signin') {
      checked(await app.db.auth.signInWithPassword({email:data.email.trim(),password:data.password}));
    } else if (form.id==='santa-mail' && app.role && familyCanWrite()) {
      const body=data.body.trim();
      if (!body || !children().includes(data.child)) throw Error('Choose a sender and write a letter.');
      if (preview) (app.data.santa_mail??=[]).unshift({id:Date.now(),child:data.child,recipient:data.recipient,body,sent_at:now().toISOString()});
      else checked(await app.db.from('santa_mail').insert({child:data.child,recipient:data.recipient,body}));
    } else if (isParent() && form.id==='postal-reply') {
      const body=data.body.trim();
      if(!body) throw Error('Write a reply first.');
      const publish_at=event.submitter?.value==='release'?now().toISOString():event.submitter?.value==='schedule'?toEastern(data.publish_at):null;
      const payload={letter_id:form.dataset.letterId,author:data.author,body,publish_at};
      const id=form.dataset.replyId;
      if (preview) {
        if(id) Object.assign(app.data.postal_replies.find(row=>String(row.id)===id),payload);
        else (app.data.postal_replies??=[]).push({...payload,id:String(Date.now())});
      } else if(id) checked(await app.db.from('postal_replies').update(payload).eq('id',id).select('id').single());
      else checked(await app.db.from('postal_replies').insert(payload));
    } else if (isParent() && form.id==='nightly-observations') {
      const changes=(app.data.family_tracking||[]).flatMap((row,index)=>{
        const observation=data['report-'+index].trim();
        return observation===row.observation?[]:[{...row,observation,reported_on:observation?dateKey(now()):null}];
      });
      if(preview) changes.forEach(changed=>Object.assign(app.data.family_tracking.find(row=>row.child===changed.child),changed));
      else if(changes.length) checked(await app.db.rpc('update_family_observations',{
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
      if (preview) {
        if (id) Object.assign(app.data.transmissions.find(row=>row.id===id),payload);
        else app.data.transmissions.push({...payload,id:Date.now()});
      } else if (id) {
        checked(await app.db.from('transmissions').update(payload).eq('id',id).select('id').single());
      } else { checked(await app.db.from('transmissions').insert(payload).select('id').single()); }
    } else if (isParent() && form.id==='tracking') {
      const child=form.dataset.child;
      const previous=app.data.family_tracking.find(row=>row.child===child);
      const observation=data.observation.trim();
      const payload={child,christmas_list_status:data.christmas_list_status,badge_track:previous.badge_track??null,age:Number(data.age),reported_on:observation===previous.observation?previous.reported_on:observation?dateKey(now()):null,production_percent:productionOverride(data.production_percent),recognition:data.recognition.trim(),badge_override:data.badge_override.trim(),...Object.fromEntries(Object.keys(stages).map(key=>[key,Number(data[key])])),nice:data.nice.trim(),stage:data.stage.trim(),observation:data.observation.trim()};
      if (!payload.nice||!payload.stage) throw Error('Enter the Nice List status and production stage.');
      if (preview) {
        Object.assign(previous,payload);
      } else {checked(await app.db.from('family_tracking').upsert(payload).select('child').single());}
    } else if (isParent() && form.id==='elf-profile') {
      const id=form.dataset.elfId;
      const previous=(app.data.elf_profiles||[]).find(row=>row.id===id);
      const stats={...previous?.stats,...Object.fromEntries(Object.keys(elfFields).map(key=>[key,data[key].trim()]))};
      if (preview) app.data.elf_profiles.find(row=>row.id===id).stats=stats;
      else checked(await app.db.from('elf_profiles').update({stats}).eq('id',id).select('id').single());
    } else if (isParent() && form.id==='operation') {
      const label=form.dataset.label;
      const value=data.preset&&data.preset!=='custom'?data.preset:data.value.trim();
      if(data.preset&&!value) throw Error('Enter a custom status.');
      if (preview) app.data.operations.find(row=>row.label===label).value=value;
      else checked(await app.db.from('operations').update({value}).eq('label',label).select('label').single());
    } else {throw Error('Parent access required.');}
    dialog.close();
    if (form.id!=='signin') {
      if (preview) {local.set('family-post-data',app.data);render();} else await load();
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
  openPassport=null;
  currentDocument=null;
  dialog.classList.remove('official-window','passport-window');
  clearGuardianAuthorization();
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
  const time=dashboardDate.format(now())+' · '+timeFmt.format(now())+' EST';
  if(clock&&clock.textContent!==time) clock.textContent=time;
  if (!readout) return;
  const today=now();
  const year=Number(inputDate(today).slice(0,4));
  let target=Date.parse(year+'-12-25T00:00:00-05:00');
  if (today.getTime()-target>=86400000) target=Date.parse((year+1)+'-12-25T00:00:00-05:00');
  const minutes=Math.max(0,Math.ceil((target-today)/60000));
  const countdown=minutes ? Math.floor(minutes/1440)+'d '+Math.floor(minutes%1440/60)+'h '+minutes%60+'m to Christmas' : 'Christmas Day';
  if(readout.textContent!==countdown) readout.textContent=countdown;
}
setInterval(updateCountdown,15000);
setInterval(()=>{
  if(app.role&&!document.hidden&&!dialog.open&&['hq','workshop','sleigh'].includes(location.hash.slice(1)||'hq'))render();
},60000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&app.session) load();});
if (!preview && 'serviceWorker' in navigator && location.protocol==='https:') navigator.serviceWorker.register('./sw.js').catch(()=>{});

setInterval(()=>{if(app.role&&!preview&&!document.hidden) load();},60000);
render();
if (!preview) connect();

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
