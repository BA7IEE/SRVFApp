/* The guide only helps with navigation. Never submit feedback or a business form on its own. */
(() => {
 const one=s=>document.querySelector(s), on=(el,event,cb,options)=>el?.addEventListener(event,cb,options);
 const invite=one('#invite');
 if(invite) {
   on(invite,'paste',e=>{
     const plain=e.clipboardData?.getData('text/plain')?.trim();
     if(!plain)return;
     const single=plain.replace(/^(?:个人)?联测码[：:\s]*/,'').replace(/[\s-]/g,'');
     if(/^[A-Za-z0-9]{16}$/.test(single)){e.preventDefault();invite.value=single.toUpperCase();invite.setCustomValidity('')}
     else if(plain.includes('\n')||plain.length>36){
       e.preventDefault();
       invite.setCustomValidity('只复制联测码那行的字母和数字。别粘贴整张卡。');invite.reportValidity()
     }
   });
   on(invite,'input',()=>invite.setCustomValidity(''));return;
 }
 const report=one('#quick'), box=one('#report');
 const syncLabel=()=>{
  if(!report||!one('#which'))return;
  const sub=report.elements.namedItem('subject'),dev=report.elements.namedItem('device');
  one('#which').textContent=report.dataset.number+' 号 · '+sub.selectedOptions[0].text+' · '+dev.value;
 };
 on(report,'change',syncLabel);
 // Remember only the heading of the last screen opened, so that reporting
 // a result after the next task appears still names the action just tried.
 if(report)try{
  const mark='team198-guide-last-'+report.dataset.number;
  if(location.search.startsWith('?receipt='))sessionStorage.removeItem(mark);
  const last=JSON.parse(sessionStorage.getItem(mark)||'null');
  const pick=report.elements.namedItem('subject');
  if(last&&Date.now()-last.at<1800000&&Array.from(pick.options).some(o=>o.value===last.step))pick.value=last.step;
  document.querySelectorAll('[data-launch]').forEach(a=>on(a,'click',e=>{
   // Back navigation can restore form controls after the script runs. Save
   // the same topic in this history entry and in the per-number tab memory.
   if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey||e.button!==0)return;
   const step=a.dataset.topic;
   if(!Array.from(pick.options).some(option=>option.value===step))return;
   if(report.elements.namedItem('note')?.value.trim())return;
   pick.value=step;syncLabel();
   try{sessionStorage.setItem(mark,JSON.stringify({step,at:Date.now()}))}catch{}
  }));
  on(document.querySelector('.footform'),'submit',()=>{try{sessionStorage.removeItem(mark);sessionStorage.removeItem('team198-plan')}catch{}});
 }catch{}
 syncLabel();
 let busy=false,edited=false,slow;
 const signal=one('#send-state');
 function reporting(message){
  if(!signal)return;
  signal.textContent=message;
  signal.hidden=!message;
 }
 on(document,'submit',e=>{
  if(busy){e.preventDefault();return}
  busy=true;
  if(e.target===report){
   reporting('正在提交，点一次就够了。');
   clearTimeout(slow);
   slow=setTimeout(()=>{
    if(!busy)return;
    reporting('还没收到回执。先看看下面的「我的反馈和回复」，同一条不用再发。');
    busy=false;
   },10000);
  }else setTimeout(()=>busy=false,3500);
 },true);
 on(document,'input',()=>{edited=true});on(document,'change',()=>{edited=true});
 on(window,'pageshow',e=>{
  clearTimeout(slow);busy=false;reporting('');syncLabel();
  if(e.persisted&&one('a[data-refresh]'))check()
 });
 const begin=one('#begin');
 if(begin){
  const isMain=begin.dataset.preset==='A',link=one('#now a[data-launch]'),info=one('#times');
  const base=link.textContent,original=info.textContent;
  const when=()=>Date.parse(begin.value+':00+08:00');
  const valid=t=>Number.isFinite(t)&&t>Date.now()+(isMain?3600000:0);
  const schedule=()=>{
   const t=when();
   link.textContent=base;info.textContent=original;
   if(!begin.value)return;
   if(!valid(t)){
    info.textContent=isMain?'这个时间来不及报名。请往后选，至少留出一小时。':'请选择未来时间，给 09、10 号留出报名时间。';return
   }
   const fmt=m=>new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hourCycle:'h23',timeZone:'Asia/Shanghai'}).format(t+m*60000);
   info.textContent=(isMain?'报名截至 '+fmt(-60)+'，':'报名截止留空，')+'活动结束 '+fmt(isMain?45:50)+'。到下一页核对后自己提交。';
   link.textContent='用这个时间，去建 '+begin.dataset.preset+' 场';
  };
  on(begin,'input',schedule);on(begin,'change',schedule);
  on(link,'click',e=>{
   const t=when();
   if(begin.value&&!valid(t)){e.preventDefault();schedule();begin.focus();return}
   try{
    sessionStorage.removeItem('team198-plan');
    if(begin.value)sessionStorage.setItem('team198-plan',JSON.stringify({n:report.dataset.number,start:begin.value,at:Date.now()}));
   }catch{}
  });
 }
 document.querySelectorAll('[data-copy]').forEach(b=>on(b,'click',async()=>{
  const src=b.previousElementSibling;
  try{await navigator.clipboard.writeText(src.textContent);b.textContent='已复制';setTimeout(()=>b.textContent='复制',2500)}
  catch{const r=document.createRange();r.selectNodeContents(src);getSelection().removeAllRanges();getSelection().addRange(r);b.textContent='请长按复制'}
 }));
 on(box?.querySelector('a[href="#top"]'),'click',()=>{box.blur()});
 const current=one('#now'), link=one('a[data-refresh]');
 if(!link)return;
 // Explicit refresh navigates normally. A manual refresh that returned the
 // same page should still give an answer. Store no message or account data.
 const refreshMark='team198-manual-progress';
 const resetText=link.textContent;
 try{
  const when=Number(sessionStorage.getItem(refreshMark));
  sessionStorage.removeItem(refreshMark);
  if(when>0 && Date.now()>=when && Date.now()-when<30000
      && !location.search && (current||one('.hosttop'))){
   const status=document.createElement('p');
   status.dataset.transient='true';
   status.className='quiet';
   status.setAttribute('role','status');
   status.textContent=document.querySelector('#now.pause, .hosttop .problem')?'已重新检查，请看下面的提示。':'刚刚查过了，下面是最新进度。';
   (current||one('.hosttop')).prepend(status);
  }
 }catch{}
 on(link,'click',e=>{
  if(e.defaultPrevented||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey||e.button!==0)return;
  link.textContent='正在查…';
  try{sessionStorage.setItem(refreshMark,String(Date.now()))}catch{}
 });
 on(window,'pageshow',e=>{if(e.persisted)link.textContent=resetText});
 let inflight=false;
 function check(){
   if(document.hidden||busy||edited||inflight||one('details[open]')||one('dialog[open]')||['INPUT','SELECT','TEXTAREA','BUTTON'].includes(document.activeElement?.tagName)||['#report','#notes'].includes(location.hash))return;
   if(location.search.includes('receipt')||location.search.includes('tracked')){try{history.replaceState(null,'',location.pathname+location.hash)}catch{return}}
   inflight=true;
   fetch(link.href,{cache:'no-store',redirect:'error'}).then(res=>res.ok?res.text():'').then(s=>{
    if(!s||edited||busy||document.hidden)return;
    const doc=new DOMParser().parseFromString(s,'text/html');
    if(!doc.querySelector('.footform'))return;
    const before=document.querySelector('main'),after=doc.querySelector('main');
    if(!after||!before)return;
    const sig=m=>{
      const copy=m.cloneNode(true);
      copy.querySelectorAll('[data-transient]').forEach(el=>el.remove());
      return [copy.textContent.replace(/\s+/g,''),...Array.from(copy.querySelectorAll('a[data-launch]'),a=>a.getAttribute('href'))].join('|')
    };
    if(sig(before)===sig(after)||one('details[open]')||one('dialog[open]')||document.activeElement?.matches('input,textarea,select,button'))return;
    if(current&&scrollY>250){link.textContent='有新进度，点这里看';return}
    location.replace(link.href);
   }).catch(()=>{}).finally(()=>{inflight=false});
 }
 on(document,'visibilitychange',()=>{if(!document.hidden)check()});
 on(window,'focus',check);
 // Only while someone has this page in front of them. Pauses as soon as they start writing.
 setInterval(check,30000);
})();
