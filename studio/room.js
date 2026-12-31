(()=>{
  'use strict';
  const $=id=>document.getElementById(id), editor=$('editor'),visitor=$('visitor');
  const edition=window.ILE_EDITION,urls=new Map(),assets=new Map(),docs=new Map();
  const fragment=location.hash.slice(1);
  const progress=value=>$('progress').value=value;
  const make=(content,type)=>URL.createObjectURL(new Blob([content],{type}));
  function message(title,detail,retry=false){
    $('msg').textContent=title;$('detail').textContent=detail;$('progress').hidden=true;
    $('retry').hidden=!retry;$('welcome').hidden=false;
  }
  $('retry').onclick=()=>location.reload();
  window.addEventListener('hashchange',()=>{if(location.hash.slice(1)!==fragment)location.reload()});
  async function read(key){
    let count=0;
    const parts=await Promise.all(edition.files.map(async name=>{
      let raw;
      for(let i=0;i<2;i++){
        try{
          const res=await fetch(name,{cache:i?'reload':'default',credentials:'omit',referrerPolicy:'no-referrer'});
          if(!res.ok)throw Error('resource');
          raw=await res.arrayBuffer();break;
        }catch(e){if(i)throw e}
      }
      progress(5+Math.round(72*++count/edition.files.length));return raw;
    }));
    const bytes=new Uint8Array(await new Blob(parts).arrayBuffer());
    const clear=await crypto.subtle.decrypt({name:'AES-GCM',iv:bytes.slice(0,12)},key,bytes.subarray(12));
    progress(82);
    const decoded=new Blob([clear]).stream().pipeThrough(new DecompressionStream('gzip'));
    const data=await new Response(decoded).json();
    for(const [name,[type,b64]] of Object.entries(data.media)){
      const binary=atob(b64), bytes=new Uint8Array(binary.length);
      for(let i=0;i<bytes.length;i++)bytes[i]=binary.charCodeAt(i);
      assets.set(name,make(bytes,type));
    }
    return {defaults:data.defaults,pages:data.pages};
  }
  function templates(pages){
    const refs=new Map(assets);
    for(const [name,script] of Object.entries(edition.code))refs.set(name,make(script,'text/javascript;charset=utf-8'));
    for(const [name,style] of Object.entries(edition.styles)){
      const css=style.replace(/url\(['"]?([^'")]+)['"]?\)/g,(src,path)=>assets.has(path)?'url("'+assets.get(path)+'")':src);
      refs.set(name,make(css,'text/css;charset=utf-8'));
    }
    for(const [name,page] of Object.entries(pages)){
      const html=page.replace(/\b(src|href)="([^"]+)"/g,(raw,attr,path)=>refs.has(path)?attr+'="'+refs.get(path)+'"':raw);
      docs.set(name,html);
      urls.set(name,make(html,'text/html;charset=utf-8'));
    }
  }
  let previous='',store,ready=false;
  function preview(frame,file,hash){
    if(!docs.has(file))return;
    if(previous)URL.revokeObjectURL(previous);
    previous=make(docs.get(file),'text/html;charset=utf-8');
    frame.contentWindow.location.replace(previous+hash);
  }
  function notify(){
    if(!ready)return;
    visitor.contentWindow?.ileCheckVersion?.();
  }
  function select(home){
    for(const [id,frame,active] of [['visit',visitor,home],['edit',editor,!home]]){
      $(id).setAttribute('aria-pressed',String(active));
      frame.inert=!active;
      frame.classList.toggle('behind',!active);
    }
    document.title=home?'ILE 홈페이지 · 방문자 체험':'ILE 원장실 · 홈페이지 체험';
    if(home)store.refresh().then(notify);
    else editor.contentWindow?.ileSync?.();
  }
  function showSite(path){
    const [name,id]=path.split('#');
    const win=visitor.contentWindow, target=urls.get(name);
    if(!target)return;
    if(win.document.getElementById('my-line')?.value&&!confirm('홈페이지로 이동하면 복습 노트에 쓴 문장이 사라집니다. 이동할까요?'))return;
    select(true);
    if(win.location.href.split('#')[0]===target&&win.ILE_VERSION===store.current().version){
      if(id)win.document.getElementById(id)?.scrollIntoView({block:'start'});
      else win.scrollTo({top:0,behavior:'instant'});
    }else{
      win.location.replace(target+(id?'#'+id:''));
    }
  }
  async function open(){
    if(self!==top||!/^[a-f0-9]{64}$/.test(fragment)){
      message('원장님께 전달된 링크로 열어 주세요','주소 맨 뒤의 # 표시부터 마지막 글자까지 포함된 링크를 브라우저에서 열어 주세요.');
      return;
    }
    if(!crypto.subtle||!window.DecompressionStream||!window.structuredClone){
      message('PC에서 열어 주세요','전달받은 링크를 최신 크롬, 엣지 또는 사파리 주소창에 붙여 넣어 주세요.');return;
    }
    const raw=Uint8Array.from(fragment.match(/../g),v=>parseInt(v,16));
    const key=await crypto.subtle.importKey('raw',raw,'AES-GCM',false,['decrypt','encrypt']);
    const {defaults,pages}=await read(key);
    templates(pages);
    progress(94);
    store=await openRoomStore(key,edition.id,assets,notify);
    window.ile=Object.freeze({
      defaults,api:store.api,current:store.current,temporary:store.temporary,
      asset:path=>assets.get(path)||assets.get('assets/desk.jpg'),
      url:name=>urls.get(name),preview,showSite
    });
    if(store.temporary){
      $('storage').textContent='창을 닫으면 수정 내용이 사라집니다';
      $('detach').hidden=true;
      document.querySelector('.badge').textContent='임시 체험';
    }
    $('edit').onclick=()=>select(false);
    $('visit').onclick=()=>select(true);
    $('help').onclick=()=>$('guide').showModal();
    $('begin').onclick=()=>{$('guide').close();select(false)};
    const detached=new URL(location.href);
    detached.search='?view=home';
    $('detach').href=detached.href;
    $('room').hidden=false;$('bar').hidden=false;
    select(new URLSearchParams(location.search).get('view')==='home');
    $('detail').textContent='원장실과 방문자 화면을 함께 준비합니다.';
    const opened=(frame,file)=>new Promise(resolve=>{
      frame.addEventListener('load',()=>resolve(),{once:true});frame.src=urls.get(file);
    });
    await Promise.all([opened(editor,'admin.html'),opened(visitor,'index.html')]);
    ready=true;progress(100);$('welcome').hidden=true;
    notify();
  }
  open().catch(err=>{
    if(err.name==='OperationError')message('링크를 다시 확인해 주세요','원장님께 전달된 링크를 마지막 글자까지 복사해서 열어 주세요.');
    else message('시안을 다 열지 못했습니다','인터넷 연결을 확인해 주세요. 앱 안에서 보고 계시면 링크를 복사해 PC의 크롬이나 엣지에서 열어 주세요.',true);
  });
})();
