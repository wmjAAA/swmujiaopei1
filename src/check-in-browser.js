'use strict';

function paintQr(canvas, url) {
  const code=qrcode(0,'M');
  code.addData(url);
  code.make();
  const modules=code.getModuleCount();
  const scale=Math.max(4,Math.floor(240/(modules+8)));
  canvas.width=canvas.height=(modules+8)*scale;
  const draw=canvas.getContext('2d');
  draw.fillStyle='#ffffff';
  draw.fillRect(0,0,canvas.width,canvas.height);
  draw.fillStyle='#101820';
  for(let row=0;row<modules;row++) {
    for(let column=0;column<modules;column++) {
      if(code.isDark(row,column)) draw.fillRect((column+4)*scale,(row+4)*scale,scale,scale);
    }
  }
  return canvas.toDataURL('image/png');
}

function activitiesPage() {
  const password=byId('password');
  const form=byId('activity-form');
  const date=byId('activity-date');
  const title=byId('activity-title');
  const list=byId('activity-select');
  const manage=byId('activity-manage');
  const status=byId('activities-status');
  const toggle=byId('toggle-activity');
  const urlField=byId('activity-url');
  const opener=byId('activity-link');
  const download=byId('download-qr');
  const hint=byId('qr-hint');
  const count=byId('roster-count');
  const roster=byId('roster-rows');
  const refreshButton=byId('refresh-activities');
  const submit=form.querySelector('button[type=submit]');
  const deleteActivity=byId('delete-activity');
  const exportButton=byId('export-roster');
  const manual=byId('add-attendee-form');
  const manualName=byId('manual-name');
  const manualChoice=byId('manual-choice');
  const rosterStatus=byId('roster-status');
  const attendanceTime=new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',dateStyle:'short',timeStyle:'medium'});
  let activity;
  let loaded=false;
  let revision=0;
  let running=false;
  date.value=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai'}).format(new Date());

  let schedule=null;
  const canvas=byId('activity-qr');
  const copy=byId('copy-activity-link');
  function displayCode() {
    const now=schedule && schedule.now + performance.now() - schedule.received;
    const code=activity?.open && !manage.hidden && !document.hidden && schedule?.codes.find(item=>item.start<=now && now<item.end);
    canvas.hidden=opener.hidden=download.hidden=urlField.hidden=copy.hidden=!code;
    if (!code) {
      urlField.value='';
      opener.removeAttribute('href');
      download.removeAttribute('href');
      hint.textContent=activity?.open ? '正在获取有效二维码…' : '签到已结束。';
      return;
    }
    const link=new URL('/check-in',schedule.origin || location.origin);
    link.searchParams.set('id',activity.id);
    link.searchParams.set('q',code.token);
    if(urlField.value!==link.href) {
      urlField.value=opener.href=link.href;
      download.href=paintQr(canvas,link.href);
    }
    hint.textContent='请扫现场二维码 · '+Math.ceil((code.end-now)/1000)+' 秒后换码';
  }
  setInterval(displayCode,100);
  document.addEventListener('visibilitychange',()=>{
    schedule=null;
    displayCode();
    if(!document.hidden && loaded) run(null,list.value,true);
  });

  function render(data,requestedAt) {
    const received=performance.now();
    schedule=data.qr && {codes:data.qr.codes,now:data.qr.serverTime+(received-requestedAt)/2,received,origin:data.checkInOrigin};
    const options=data.activities.map(event=>new Option(event.date+' · '+event.title,event.id));
    list.replaceChildren(...options);
    list.value=data.selected || '';
    activity=data.activities.find(event=>event.id===data.selected);
    manage.hidden=!activity;
    displayCode();
    if(!activity) return;
    toggle.textContent=activity.open?'结束签到':'重新开放';
    count.textContent=(activity.open?'签到进行中':'签到已结束')+' · '+format(activity.count)+' 人';
    byId('empty-roster').hidden=Boolean(data.attendees.length);
    byId('roster-table').hidden=!data.attendees.length;
    roster.replaceChildren(...data.attendees.map(person=>{
      const tr=document.createElement('tr');
      [person.name,person.employeeId||'—',person.department||'—',attendanceTime.format(new Date(person.time))].forEach(value=>tr.insertCell().textContent=value);
      const remove=document.createElement('button');
      remove.type='button';
      remove.className='text-button danger';
      remove.textContent='删除';
      remove.setAttribute('aria-label','删除 '+person.name+' 的本场签到');
      remove.addEventListener('click',()=>{
        if(!running && confirm('删除 '+person.name+' 的本场签到？其参会统计也会相应更新。')) {
          run({action:'delete-attendee',id:activity.id,attendeeId:person.id},activity.id);
        }
      });
      tr.insertCell().append(remove);
      return tr;
    }));
  }

  async function run(operation, selected, quiet=false) {
    if(running || !password.value) return;
    running=true;
    const current=++revision;
    const controls=[submit,refreshButton,toggle,list,deleteActivity,exportButton,manual.querySelector('button')];
    controls.forEach(button=>button.disabled=true);
    const target=['add-attendee','delete-attendee'].includes(operation?.action) ? rosterStatus : status;
    try {
      const posted=operation ? await post('/api/admin/activities',operation,password.value) : null;
      const id=posted?.activity?.id || selected;
      const requestedAt=performance.now();
      const data=await post('/api/admin/activities',{action:'list',...(id?{id}:{})},password.value);
      if(current!==revision) return;
      render(data,requestedAt);
      loaded=true;
      if(!quiet) {
        if(operation?.action==='create') notice(status,'活动已发布，可以扫码签到。');
        else if(operation?.action==='delete-activity') notice(status,'讲座及本场签到已删除，参会统计已更新。');
        else if(operation?.action==='delete-attendee') notice(rosterStatus,'已删除本场签到，参会统计已更新。');
        else if(operation?.action==='add-attendee') {
          notice(rosterStatus,posted.choices?'找到同名记录，请选择对应记录。':posted.already?'此人已签到，本场只计一次。':'已添加人员，参会统计已更新。');
        }
        else if(!data.activities.length) notice(status,'还没有活动，可以先发布一场。');
        else notice(status);
      }
      return {posted,data};
    } catch(error) {
      if(current===revision && (!quiet || error.status===401)) {
        if(error.status===401) {
          loaded=false;
          manage.hidden=true;
        }
        notice(error.status===401?status:target,error.message,true);
      }
    } finally {
      running=false;
      controls.forEach(button=>button.disabled=false);
    }
  }
  password.addEventListener('input',()=>{
    revision++;
    loaded=false;
    manage.hidden=true;
    roster.replaceChildren();
    clearManual();
    notice(status);
  });
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    if(!password.reportValidity()) return;
    if(await run({action:'create',title:title.value,date:date.value})) title.value='';
  });
  refreshButton.addEventListener('click',()=>{
    if(password.reportValidity()) run(null,list.value);
  });
  list.addEventListener('change',()=>{
    schedule=null;
    displayCode();
    clearManual();
    run(null,list.value);
  });
  toggle.addEventListener('click',()=>{
    if(activity) run({action:'status',id:activity.id,open:!activity.open});
  });
  deleteActivity.addEventListener('click',async()=>{
    if(!activity || !confirm('删除「'+activity.title+'」及该场全部签到？删除后无法恢复，参会统计将随之更新。')) return;
    if(await run({action:'delete-activity',id:activity.id})) clearManual();
  });

  function resetManualChoice() {
    manualChoice.replaceChildren(new Option('请选择对应记录',''));
    manualChoice.required=false;
    byId('manual-choice-field').hidden=true;
    byId('manual-unit-field').hidden=false;
    notice(rosterStatus);
  }
  function clearManual() {
    manual.reset();
    resetManualChoice();
    byId('add-attendee').open=false;
  }
  manualName.addEventListener('input',resetManualChoice);
  manual.addEventListener('submit',async event=>{
    event.preventDefault();
    if(!activity) return;
    const answer=await run({action:'add-attendee',id:activity.id,name:manualName.value,
      employeeId:byId('manual-employee-id').value,department:byId('manual-unit').value,choice:manualChoice.value},activity.id);
    if(!answer) return;
    const {posted}=answer;
    if(posted.choices) {
      manualChoice.replaceChildren(new Option('请选择对应记录',''),...posted.choices.map(item=>new Option(item.text,item.value)));
      manualChoice.required=true;
      byId('manual-choice-field').hidden=false;
      byId('manual-unit-field').hidden=true;
      manualChoice.focus();
    } else {
      clearManual();
      notice(rosterStatus,posted.already?'此人已签到，本场只计一次。':'已添加人员，参会统计已更新。');
    }
  });
  exportButton.addEventListener('click',async()=>{
    if(!activity) return;
    const fresh=await run(null,activity.id,true);
    if(!fresh || !activity) return;
    try {
      const rows=[
        ['培训讲座',activity.title],
        ['活动日期',activity.date],
        ['姓名','工号','科室／记录','签到时间（北京时间）'],
        ...fresh.data.attendees.map(person=>[
          person.name,person.employeeId,person.department,attendanceTime.format(new Date(person.time))
        ])
      ];
      const sheet=XLSX.utils.aoa_to_sheet(rows);
      sheet['!cols']=[{wch:18},{wch:26},{wch:30},{wch:25}];
      const workbook=XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(workbook,sheet,'签到名单');
      XLSX.writeFile(workbook,'签到表-'+activity.date+'-'+activity.title.slice(0,55).replace(/[\\/:*?"<>|]/g,'_')+'.xlsx');
      notice(rosterStatus,'已导出 '+format(fresh.data.attendees.length)+' 人的签到表。');
    } catch {
      notice(rosterStatus,'未能导出签到表，请刷新后重试。',true);
    }
  });
  byId('copy-activity-link').addEventListener('click',async()=>{
    try {
      await navigator.clipboard.writeText(urlField.value);
      notice(status,'签到链接已复制。');
    } catch {
      urlField.focus();
      urlField.select();
      const copied=document.execCommand('copy');
      notice(status,copied?'签到链接已复制。':'签到链接已选中，可以复制。');
    }
  });
  setInterval(()=>{
    if(loaded && !document.hidden) run(null,list.value,true);
  },8000);
}

async function checkInPage() {
  const id=new URLSearchParams(location.search).get('id');
  const form=byId('check-in-form');
  const status=byId('check-in-status');
  const name=byId('attendee-name');
  const employeeId=byId('attendee-employee-id');
  const unit=byId('attendee-unit');
  const unitField=byId('attendee-unit-field');
  const chooser=byId('attendee-choice');
  const choices=byId('attendee-choice-field');
  const submit=form.querySelector('button[type=submit]');
  notice(status);
  form.hidden=false;
  name.addEventListener('input',()=>{
    choices.hidden=true;
    unitField.hidden=false;
    chooser.required=false;
    chooser.replaceChildren(new Option('请选择对应记录',''));
    notice(status);
  });
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    submit.disabled=true;
    const submittedName=name.value;
    const submittedId=employeeId.value;
    try {
      const answer=await post('/api/check-in',{id,admission:form.dataset.admission,name:submittedName,employeeId:submittedId,department:unit.value,choice:chooser.value});
      if(name.value!==submittedName || employeeId.value!==submittedId) return;
      if(answer.choices) {
        chooser.replaceChildren(new Option('请选择对应记录',''),...answer.choices.map(item=>new Option(item.text,item.value)));
        chooser.required=true;
        choices.hidden=false;
        unitField.hidden=true;
        chooser.focus();
        notice(status,'找到同名记录，请选择对应记录再签到。');
        return;
      }
      form.hidden=true;
      notice(status,answer.name+(answer.already?' 已签到，本次未重复计数。':' 签到成功，可立即查询参会记录。'));
    } catch(error) {
      notice(status,error.message,true);
      if(error.status===409 && error.message.includes('已结束')) form.hidden=true;
    } finally {
      submit.disabled=false;
    }
  });
}

if(document.body.dataset.page==='admin') activitiesPage();
if(document.body.dataset.page==='check-in') checkInPage();
