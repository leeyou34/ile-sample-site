'use strict';
// All edits are local. A second tab reads only completed browser transactions.
window.openRoomStore=async function(key,tag,assets,notify){
  const enc=new TextEncoder(), dec=new TextDecoder();
  const conflict='다른 탭에 새 편집 내용이 있습니다. 작성한 글을 보관하고 새로고침해 주세요.';
  const fresh=()=>({revision:0,version:0,published:null,draft:null,history:[],scheduled:null});
  const dbName='ile-review-'+tag;
  const memory=new Map();
  let db=null, state=fresh(), queue=Promise.resolve(), future, channel;
  try{
    db=await new Promise((resolve,reject)=>{
      const req=indexedDB.open(dbName,1);
      req.onupgradeneeded=()=>req.result.createObjectStore('room');
      req.onsuccess=()=>resolve(req.result);
      req.onerror=req.onblocked=()=>reject(Error('저장소를 열 수 없습니다.'));
    });
    db.onversionchange=()=>db.close();
  }catch{}
  function read(id){
    if(!db)return Promise.resolve(memory.get(id));
    return new Promise((resolve,reject)=>{
      const r=db.transaction('room').objectStore('room').get(id);
      r.onsuccess=()=>resolve(r.result);
      r.onerror=()=>reject(r.error);
    });
  }
  function write(id,obj,expected){
    if(!db){memory.set(id,obj);return Promise.resolve()}
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('room','readwrite'),s=tx.objectStore('room');
      tx.oncomplete=resolve;
      tx.onabort=()=>reject(tx.error||Error(conflict));
      if(expected===undefined){s.put(obj,id);return}
      const request=s.get(id);
      request.onsuccess=()=>{
        if((request.result?.revision||0)!==expected)tx.abort();
        else s.put(obj,id);
      };
    });
  }
  async function seal(id,data){
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const body=await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:enc.encode(id)},key,data);
    return {iv,body};
  }
  const unseal=(id,box)=>crypto.subtle.decrypt({name:'AES-GCM',iv:box.iv,additionalData:enc.encode(id)},key,box.body);
  async function upload(f){
    if(f.size>20*1024*1024||!['image/png','image/jpeg','image/webp'].includes(f.type))throw Error('20MB 이하의 JPG, PNG, WebP 사진을 선택해 주세요.');
    let bmp;
    try{bmp=await createImageBitmap(f,{imageOrientation:'from-image'})}
    catch{throw Error('사진을 읽지 못했습니다. JPG, PNG, WebP 형식인지 확인해 주세요.')}
    const c=document.createElement('canvas');
    try{
      const scale=Math.min(1,2200/Math.max(bmp.width,bmp.height));
      c.width=Math.max(1,Math.round(bmp.width*scale));c.height=Math.max(1,Math.round(bmp.height*scale));
      const ctx=c.getContext('2d',{alpha:false});
      ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);
      ctx.imageSmoothingQuality='high';ctx.drawImage(bmp,0,0,c.width,c.height);
    }finally{bmp.close()}
    const photo=await new Promise(res=>c.toBlob(res,'image/jpeg',0.91));
    if(!photo)throw Error('사진 크기를 줄인 뒤 다시 선택해 주세요.');
    const id='/media/'+crypto.randomUUID().replaceAll('-','')+'.jpg';
    await write(id,await seal(id,await photo.arrayBuffer()));
    assets.set(id,URL.createObjectURL(photo));
    return {url:id};
  }
  async function load(){
    const box=await read('drafts');
    if(!box||box.revision===state.revision)return;
    const raw=dec.decode(await unseal('drafts',box)),next=JSON.parse(raw);
    const ids=new Set(raw.match(/\/media\/[a-f0-9]{32}\.jpg/g)||[]);
    await Promise.all([...ids].filter(id=>!assets.has(id)).map(async id=>{
      const entry=await read(id);
      if(entry)assets.set(id,URL.createObjectURL(new Blob([await unseal(id,entry)],{type:'image/jpeg'})));
    }));
    state=next;
  }
  function publish(s,data,label){
    s.version++;
    s.published=data;
    s.history.unshift({at:Date.now(),version:s.version,label,data});
    s.history.length=Math.min(12,s.history.length);
  }
  function view(){
    return structuredClone({...state,history:state.history.map(({at,label,version})=>({at,label,version})),
      scheduled:state.scheduled?{at:state.scheduled.at,label:state.scheduled.label}:null});
  }
  function schedule(){
    clearTimeout(future);
    if(state.scheduled)future=setTimeout(refresh,Math.max(100,Math.min(2147400000,state.scheduled.at-Date.now()+60)));
  }
  async function task(path,opts={}){
    if(path==='/api/photo')return upload(opts.body);
    const prev=state.version;
    await load();
    const s=structuredClone(state), cmd=opts.body?JSON.parse(opts.body):null;
    let changed=false;
    if(s.scheduled&&s.scheduled.at<=Date.now()){
      publish(s,s.scheduled.data,s.scheduled.label);s.scheduled=null;changed=true;
    }
    if(cmd){
      if(cmd.revision!==state.revision)throw Error(conflict);
      if(['save','publish','schedule'].includes(cmd.action))s.draft=cmd.data;
      switch(cmd.action){
        case 'save':break;
        case 'publish':publish(s,cmd.data,cmd.label);break;
        case 'schedule':
          if(!(cmd.at>Date.now()))throw Error('현재보다 늦은 시간을 골라 주세요.');
          s.scheduled={data:cmd.data,label:cmd.label,at:cmd.at};break;
        case 'cancel':s.scheduled=null;break;
        case 'restore':{
          const item=cmd.version?s.history.find(r=>r.version===cmd.version):null;
          if(cmd.version&&!item)throw Error('선택한 기록을 찾을 수 없습니다.');
          s.draft=item?.data||null;break;
        }
        default:throw Error('작업 내용을 확인해 주세요.');
      }
      changed=true;
    }
    if(changed){
      s.revision++;
      const sealed=await seal('drafts',enc.encode(JSON.stringify(s)));
      await write('drafts',{...sealed,revision:s.revision},state.revision);
      state=s;channel?.postMessage('update');
    }
    schedule();
    if(prev!==state.version)notify();
    return path==='/api/version'?{version:state.version,revision:state.revision}:view();
  }
  function api(path,options){
    const job=queue.then(()=>task(path,options));
    queue=job.catch(()=>{});
    return job.catch(e=>{if(e.name==='QuotaExceededError')throw Error('브라우저 저장 공간이 부족합니다. 공간을 확보한 뒤 다시 저장해 주세요.');throw e});
  }
  function refresh(){return api('/api/version').catch(()=>{})}
  await api('/api/studio');
  if(db&&'BroadcastChannel' in window){
    channel=new BroadcastChannel(dbName);
    channel.onmessage=refresh;
  }
  window.addEventListener('focus',refresh);
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)refresh()});
  return {api,refresh,temporary:!db,current:()=>({version:state.version,published:structuredClone(state.published)})};
};
