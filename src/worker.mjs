const encoder = new TextEncoder();
const recordPath = 'published-records.json';
const maxRows = 20000;
const maxBody = 4_000_000;
const years = [2025,2026,2027];
const headers = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Robots-Tag': 'noindex, nofollow',
  'Content-Security-Policy': "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'"
};
const reply = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: {...headers, 'Content-Type': 'application/json; charset=utf-8'}
});
const problem = (error, status) => reply({error}, status);
const asset = (body, contentType) => new Response(body, {
  headers: {...headers, 'Content-Type': contentType + '; charset=utf-8'}
});
const cleanName = (value) => typeof value === 'string' ? value.normalize('NFC').trim() : '';
const validName = (value) => value.length > 0 && value.length <= 65 && !/[\x00-\x1F\x7F]/.test(value);
const digest = (value) => crypto.subtle.digest('SHA-256', encoder.encode(value));
const macKey = (secret) => crypto.subtle.importKey('raw', encoder.encode(secret), {name:'HMAC',hash:'SHA-256'}, false, ['sign', 'verify']);
const sign = async (key, value) => Array.from(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(value))), n => n.toString(16).padStart(2, '0')).join('');

async function adminAuthorized(request, env) {
  const provided = request.headers.get('Authorization') || '';
  if (!provided.startsWith('Bearer ') || provided.length > 200) return false;
  const [expected, actual] = await Promise.all([digest(env.ADMIN_PASSWORD), digest(provided.slice(7))]);
  const a = new Uint8Array(expected);
  const b = new Uint8Array(actual);
  let difference = 0;
  for (let i = 0; i < a.length; i++) difference |= a[i] ^ b[i];
  return difference === 0;
}

async function parseBody(request, limit) {
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') {
    throw new RequestError('请求格式有误，请刷新网页后重试。', 415);
  }
  if (Number(request.headers.get('Content-Length')) > limit || !request.body) {
    throw new RequestError('上传的数据超过大小限制，或内容为空。', 413);
  }
  const chunks = [];
  const reader = request.body.getReader();
  let length = 0;
  for (;;) {
    const {done, value} = await reader.read();
    if (done) break;
    if (length + value.length > limit) {
      await reader.cancel();
      throw new RequestError('上传的数据超过大小限制。', 413);
    }
    chunks.push(value);
    length += value.length;
  }
  const buffer = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    buffer.set(chunk, offset);
    offset += chunk.length;
  }
  let parsed;
  try { parsed = JSON.parse(new TextDecoder().decode(buffer)); }
  catch { throw new RequestError('无法读取提交的数据。', 400); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RequestError('请求格式有误，请刷新网页后重试。', 400);
  }
  return parsed;
}

class RequestError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

function validateRows(input) {
  if (!Array.isArray(input) || !input.length || input.length > maxRows) {
    throw new RequestError('请上传包含 1 至 20,000 条人员记录的参会汇总表。', 422);
  }
  return input.map((row, i) => {
    const location = '第 ' + (i + 1) + ' 条人员记录';
    if (!Array.isArray(row) || ![4,5].includes(row.length) || row.length !== input[0].length) {
      throw new RequestError(location + '的年份列格式有误。', 422);
    }
    const department = cleanName(row[0]).replace(/\s*\r?\n\s*/g, '、');
    const name = cleanName(row[1]);
    if (!validName(name) || department.length > 500 || /[\x00-\x1F\x7F]/.test(department)) {
      throw new RequestError(location + '的姓名或科室格式有误。', 422);
    }
    const attendance = row.slice(2).map(titles => {
      if (!Array.isArray(titles) || titles.length > 250) throw new RequestError(location + '的场次列表格式有误。', 422);
      return titles.map(value => {
        const title = cleanName(value).replace(/\s+/g, ' ');
        if (!title || title.length > 250 || /[\x00-\x1F\x7F]/.test(title)) {
          throw new RequestError(location + '的活动名称格式有误。', 422);
        }
        return title;
      });
    });
    return [department, name, ...attendance];
  });
}
function summarize(rows) {
  const namedRows = new Map();
  for (const row of rows) {
    if (!namedRows.has(row[1])) namedRows.set(row[1], []);
    namedRows.get(row[1]).push(row);
  }
  let count = 0;
  let duplicates = 0;
  const summary = years.map(() => 0);
  const grouped = new Map();
  for (const [name, records] of namedRows) {
    const groups = new Map();
    const assigned = new Set(records.map(row => row[0]).filter(Boolean));
    let ordinal = 0;
    for (const [department, , ...attendance] of records) {
      let label = department;
      if (!label && records.length > 1) {
        do { label = '记录 ' + ++ordinal; } while (assigned.has(label));
      }
      if (!groups.has(label)) {
        groups.set(label, years.map(() => new Set()));
        count++;
      }
      const markedByYear = groups.get(label);
      for (const [index, titles] of attendance.entries()) {
        for (const title of titles) {
          if (markedByYear[index].has(title)) duplicates++;
          else {
            markedByYear[index].add(title);
            summary[index]++;
          }
        }
      }
    }
    grouped.set(name, Array.from(groups, ([label, years]) =>
      [label, years[0].size, years[1].size, years.map(items => Array.from(items))]
    ));
  }
  return {grouped, count, events:summary.reduce((a,b)=>a+b,0), duplicates, summary};
}
const livePath = 'scan-attendance.json';
const validId = value => typeof value === 'string' && /^[0-9a-f-]{36}$/.test(value);
const fieldLabel = value => cleanName(value).replace(/\s+/gu, ' ');
const unassigned = '__unassigned__';
const labelValue = label => label || unassigned;
const activityKey = title => fieldLabel(title).normalize('NFKC').replace(/^\d+[.、]\s*/u,'');
const blank = () => ({activities:{}});

async function readData(bucket, path) {
  const blob = await bucket.get(path);
  return blob ? await blob.json() : null;
}

async function mutateActivities(bucket, update) {
  for (let attempt = 0; attempt < 8; attempt++) {
    // Read the revision before the contents so a concurrent update forces a retry.
    const current = await bucket.head(livePath);
    const data = await readData(bucket, livePath) ?? blank();
    const change = update(data);
    if (!change.write) return reply(change.result);
    const written = await bucket.put(livePath, JSON.stringify(data), {
      onlyIf: current ? {etagMatches:current.etag} : {etagDoesNotMatch:'*'}
    });
    if (written) return reply(change.result);
    await new Promise(resolve => setTimeout(resolve, (attempt + 1) * 6 + Math.random() * 25));
  }
  return problem('签到提交较多，请稍后重试。', 409);
}

function summarizeActivity(event) {
  const {id,title,date,open}=event;
  return {id,title,date,open,count:Object.values(event.attendees).reduce((n,items)=>n+items.length,0)};
}

function findActivity(data,id) {
  if (!validId(id) || !data?.activities[id]) throw new RequestError('未找到这场活动，请核对签到二维码。', 404);
  return data.activities[id];
}

const attendeeId = (identity,row) => row.id ?? [identity,row.time,row.label].join(':');
const employeeKey = value => value?.normalize('NFKC').toUpperCase();

function lookupRecords(base, live, identity) {
  const original = base?.people?.[identity] ?? [];
  const result = new Map(original.map(([label,y2025,y2026,attendance]) => [label,{
    label, y2025, y2026, y2027:attendance?.[2]?.length ?? 0,
    attendance:years.map((_,i)=>attendance?.[i]?.slice() ?? []),
    detailsPartial:!attendance && (y2025+y2026>0), updatedAt:base.updatedAt
  }]));
  const excelTitles = new Map(original.map(([label,a,b,titles])=>[label,
    years.map((_,i)=>new Set(titles?.[i]?.map(activityKey)))
  ]));
  const fixedLabel = original.length===1 ? original[0][0] : null;
  for (const event of Object.values(live?.activities ?? {})) {
    const yearNumber = Number(event.date.slice(0,4));
    const year = years.indexOf(yearNumber);
    if (year<0) continue;
    const counted = new Set();
    for (const item of event.attendees[identity] ?? []) {
      const label = fixedLabel ?? item.label;
      if (counted.has(label)) continue;
      counted.add(label);
      if (!result.has(label)) result.set(label,{label,y2025:0,y2026:0,y2027:0,attendance:years.map(()=>[])});
      const person = result.get(label);
      const key = activityKey(event.title);
      // An Excel title can represent one matching check-in activity in that year.
      if (excelTitles.get(label)?.[year].delete(key)) {
        const names = person.attendance[year];
        const index = names.findIndex(title=>activityKey(title)===key);
        if (index>=0) names[index] = event.title + '（' + event.date + '）';
      } else {
        person['y'+yearNumber]++;
        person.attendance[year].push(event.title + '（' + event.date + '）');
      }
      if (!person.updatedAt || person.updatedAt < item.time) person.updatedAt = item.time;
    }
  }
  return Array.from(result.values());
}

function recordChoices(records) {
  return records.map(({label,y2025,y2026,y2027})=>({
    value:labelValue(label),
    text:!label || /^记录 \d+$/.test(label)
      ? (label || '未填写科室') + '（2025 年 ' + y2025 + ' 场，2026 年 ' + y2026 + ' 场，2027 年 ' + y2027 + ' 场）'
      : label
  }));
}

async function lookup(request, env) {
  const body = await parseBody(request, 4096);
  const name = cleanName(body.name);
  if (!validName(name)) return problem('请填写完整姓名。', 422);
  const [base, live, key] = await Promise.all([
    readData(env.BUCKET,recordPath),readData(env.BUCKET,livePath),macKey(env.LOOKUP_KEY)
  ]);
  const identity = await sign(key, 'name:' + name);
  const records = lookupRecords(base,live,identity);
  const choice = cleanName(body.department);
  if (!choice && records.length > 1) {
    const choices = recordChoices(records);
    return reply({departments:choices.map(item=>item.value),choices});
  }
  const record = choice ? records.find(item=>labelValue(item.label)===choice) : records[0];
  if (record) {
    const {label, ...details}=record;
    return reply({name, department:label,...details,total:details.y2025+details.y2026+details.y2027});
  }
  if (!base && name === '示例学员') {
    return reply({name, department:'示例科室', y2025:2, y2026:1, y2027:0, total:3,
      attendance:[['医疗质量与安全培训（示例）','临床思维专题讲座（示例）'],['病历书写培训（示例）'],[]], demo:true});
  }
  return problem('没有查到对应记录。请核对完整姓名，或联系培训讲座管理员。', 404);
}

const qrPeriod = 5000;
const rescan = '二维码已过期，请重新扫描现场二维码。';
const ticketText = (kind,event,value) => JSON.stringify([kind,event.id,event.scanVersion || '',value]);

async function qrSchedule(event,secret) {
  const key=await macKey(secret);
  const first=Math.floor(Date.now()/qrPeriod);
  // Prefetch four short windows so a roster refresh never delays a screen change.
  const codes=await Promise.all(Array.from({length:4},async (_,index)=>{
    const slot=first+index;
    const proof=await sign(key,ticketText('qr',event,slot));
    return {start:slot*qrPeriod,end:(slot+1)*qrPeriod,token:slot+'.'+proof};
  }));
  return {codes,serverTime:Date.now()};
}

async function verifies(key,text,hex) {
  if(typeof hex!=='string' || !/^[0-9a-f]{64}$/.test(hex)) return false;
  const bytes=Uint8Array.from(hex.match(/../g),pair=>parseInt(pair,16));
  return crypto.subtle.verify('HMAC',key,bytes,encoder.encode(text));
}

async function enterActivity(url,env,template) {
  const slot=Math.floor(Date.now()/qrPeriod);
  const [number,proof,...extra]=(url.searchParams.get('q') || '').split('.');
  if(number!==String(slot) || extra.length || !validId(url.searchParams.get('id'))) throw new RequestError(rescan,410);
  const event=findActivity(await readData(env.BUCKET,livePath),url.searchParams.get('id'));
  if(!event.open) throw new RequestError('这场活动已结束签到。',409);
  const key=await macKey(env.LOOKUP_KEY);
  if(!await verifies(key,ticketText('qr',event,slot),proof)) throw new RequestError(rescan,410);
  const nonce=crypto.randomUUID();
  const fields={
    ADMISSION:nonce+'.'+await sign(key,ticketText('form',event,nonce)),
    TITLE:event.title.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;'),
    DATE:event.date
  };
  return template.replace(/{{(ADMISSION|TITLE|DATE)}}/g,(_,name)=>fields[name]);
}

async function manageActivities(request, env) {
  if (!env.ADMIN_PASSWORD) return problem('管理员入口尚未配置。', 503);
  if (!(await adminAuthorized(request, env))) return problem('管理员密码不正确。', 401);
  const body=await parseBody(request,4096);
  if (body.action==='list') {
    const state=await readData(env.BUCKET,livePath) ?? blank();
    const activities=Object.values(state.activities).reverse().map(summarizeActivity);
    const event=(validId(body.id) ? state.activities[body.id] : null) ?? state.activities[activities[0]?.id];
    const attendees=event ? Object.entries(event.attendees).flatMap(([identity,rows])=>rows.map(row=>({
      id:attendeeId(identity,row),name:row.name,employeeId:row.employeeId??'',department:row.label,time:row.time
    }))).sort((a,b)=>a.time.localeCompare(b.time)) : [];
    return reply({activities,selected:event?.id??null,attendees,qr:event?.open ? await qrSchedule(event,env.LOOKUP_KEY) : null,checkInOrigin:env.CHECK_IN_ORIGIN??null});
  }
  if (body.action==='create') {
    const title=fieldLabel(body.title);
    const date=cleanName(body.date);
    const parsed=new Date(date);
    if (!title || title.length>120 || /[\x00-\x1f\x7f]/u.test(title)) {
      return problem('请填写不超过 120 字的活动名称。',422);
    }
    if (!/^202[567]-\d\d-\d\d$/.test(date) || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0,10)!==date) {
      return problem('活动日期须为 2025—2027 年的有效日期。',422);
    }
    const id=crypto.randomUUID();
    return mutateActivities(env.BUCKET,state=>{
      const event={id,title,date,open:true,attendees:{}};
      state.activities[id]=event;
      return {write:true,result:{activity:summarizeActivity(event)}};
    });
  }
  if (body.action==='status' && typeof body.open==='boolean') {
    return mutateActivities(env.BUCKET,state=>{
      const event=findActivity(state,body.id);
      if (event.open===body.open) return {write:false,result:{activity:summarizeActivity(event)}};
      event.open=body.open;
      event.scanVersion=crypto.randomUUID();
      return {write:true,result:{activity:summarizeActivity(event)}};
    });
  }
  if (body.action==='add-attendee') return saveAttendee(body,env,true);
  if (body.action==='delete-activity' || body.action==='delete-attendee') {
    return mutateActivities(env.BUCKET,state=>{
      const event=findActivity(state,body.id);
      if (body.action==='delete-activity') {
        delete state.activities[event.id];
        return {write:true,result:{deleted:true}};
      }
      for (const [identity,rows] of Object.entries(event.attendees)) {
        const remaining=rows.filter(row=>attendeeId(identity,row)!==body.attendeeId);
        if (remaining.length===rows.length) continue;
        if (remaining.length) event.attendees[identity]=remaining;
        else delete event.attendees[identity];
        return {write:true,result:{deleted:true,activity:summarizeActivity(event)}};
      }
      return {write:false,result:{deleted:true,activity:summarizeActivity(event)}};
    });
  }
  return problem('无法识别该活动操作。',422);
}

async function saveAttendee(body,env,manual=false) {
  const name=cleanName(body.name);
  const department=fieldLabel(body.department);
  const choice=cleanName(body.choice);
  const employeeId=cleanName(body.employeeId);
  if (!validName(name) || department.length>65 || /[\x00-\x1f\x7f]/u.test(department)) {
    return problem('请填写完整姓名，科室名称最多 65 字。',422);
  }
  if (!/^[\p{L}\p{Nd}_-]{1,32}$/u.test(employeeId)) {
    return problem('请填写 1 至 32 位工号，可使用字母、数字、下划线和短横线。',422);
  }
  if (!validId(body.id)) return problem('无效的签到链接。',404);
  const [base,key]=await Promise.all([readData(env.BUCKET,recordPath),macKey(env.LOOKUP_KEY)]);
  let admittedVersion;
  if (!manual) {
    const event=findActivity(await readData(env.BUCKET,livePath),body.id);
    if (!event.open) return problem('此活动已结束签到。',409);
    const [nonce,proof,...extra]=(typeof body.admission==='string' ? body.admission : '').split('.');
    if (!validId(nonce) || extra.length || !await verifies(key,ticketText('form',event,nonce),proof)) {
      return problem('请重新扫描现场二维码后签到。',403);
    }
    admittedVersion=event.scanVersion;
  }
  const identity=await sign(key,'name:'+name);
  return mutateActivities(env.BUCKET,state=>{
    const event=findActivity(state,body.id);
    if (!event.open && !manual) throw new RequestError('此活动已结束签到。',409);
    if (!manual && admittedVersion!==event.scanVersion) throw new RequestError(rescan,403);
    const employee=employeeKey(employeeId);
    for (const [key,rows] of Object.entries(event.attendees)) {
      const existing=rows.find(row=>employeeKey(row.employeeId)===employee);
      if (existing) {
        if (key!==identity) throw new RequestError('此工号已用于本场签到，请核对后重试。',409);
        return {write:false,result:{name,time:existing.time,already:true}};
      }
    }
    const records=lookupRecords(base,state,identity);
    if (records.length>1 && !choice) return {write:false,result:{choices:recordChoices(records)}};
    const match=choice ? records.find(row=>labelValue(row.label)===choice) : records[0];
    if (choice && !match) throw new RequestError('记录已更新，请刷新签到页后重试。',409);
    const label=match?.label??department;
    const entries=event.attendees[identity]??[];
    const singleBase=base?.people?.[identity]?.length===1;
    const existing=entries.find(entry=>singleBase || entry.label===label);
    if (existing) {
      if (existing.employeeId) throw new RequestError('此姓名记录已签到，请核对工号或联系管理员。',409);
      existing.employeeId=employeeId;
      return {write:true,result:{name,time:existing.time,already:true}};
    }
    const time=new Date().toISOString();
    event.attendees[identity]=[...entries,{id:crypto.randomUUID(),name,employeeId,label,time}];
    return {write:true,result:{name,time,already:false}};
  });
}
const currentObject = (bucket) => typeof bucket.head === 'function' ? bucket.head(recordPath) : bucket.get(recordPath);
const previewInput = (rows, etag, expires) => JSON.stringify(['attendance-preview', etag, expires, rows]);

async function adminAction(path, request, env) {
  if (!env.ADMIN_PASSWORD) return problem('管理员入口尚未配置。', 503);
  if (!(await adminAuthorized(request, env))) return problem('管理员密码不正确。', 401);
  const body = await parseBody(request, maxBody);
  const rows = validateRows(body.rows);
  const includes2027 = rows[0].length === 5;
  const current = await currentObject(env.BUCKET);
  const etag = current?.etag ?? '';
  const key = await macKey(env.LOOKUP_KEY);
  if (path === '/api/preview') {
    const expires = Date.now() + 20 * 60 * 1000;
    const proof = await sign(key, previewInput(rows, etag, expires));
    const {count, events, duplicates, summary} = summarize(rows);
    return reply({count, events, duplicates, summary, includes2027, replacing:!!current, token:expires + '.' + proof});
  }
  const parts = typeof body.token === 'string' ? /^(\d{13})\.([a-f0-9]{64})$/.exec(body.token) : null;
  const expired = problem('预览已过期或线上数据已更新，请重新预览后再发布。', 409);
  if (!parts || Number(parts[1]) <= Date.now()) return expired;
  const proof = Uint8Array.from(parts[2].match(/../g), pair => parseInt(pair, 16));
  const verified = await crypto.subtle.verify('HMAC', key, proof, encoder.encode(previewInput(rows, etag, Number(parts[1]))));
  if (!verified) return expired;

  const {grouped, count, events} = summarize(rows);
  const people = Object.create(null);
  const entries = Array.from(grouped);
  for (let i = 0; i < entries.length; i += 128) {
    await Promise.all(entries.slice(i, i + 128).map(async ([name, departments]) => {
      const identity = await sign(key, 'name:' + name);
      people[identity] = departments;
    }));
  }
  // A two-year workbook updates its own years and leaves existing 2027 Excel attendance intact.
  if (!includes2027 && current) {
    const previous = await readData(env.BUCKET,recordPath);
    for (const [identity,records] of Object.entries(previous?.people ?? {})) {
      for (const [label,,,titles] of records) {
        if (!titles?.[2]?.length) continue;
        const updated = people[identity] ??= [];
        const sameRecord = updated.find(row=>row[0]===label);
        if (sameRecord) sameRecord[3][2] = titles[2];
        else updated.push([label,0,0,[[],[],titles[2]]]);
      }
    }
  }
  const updatedAt = new Date().toISOString();
  const written = await env.BUCKET.put(recordPath, JSON.stringify({updatedAt, people}), {
    onlyIf: current ? {etagMatches:etag} : {etagDoesNotMatch:'*'},
    httpMetadata: {contentType:'application/json'}
  });
  if (!written) return expired;
  return reply({count, events, updatedAt});
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === 'GET' && ['/', '/admin', '/admin/', '/check-in'].includes(path)) {
      const [before, rest] = pages.split('<!-- QUERY -->');
      const [query, tail] = rest.split('<!-- ADMIN -->');
      const [admin, checkIn] = tail.split('<!-- CHECKIN -->');
      const isAdmin = path.startsWith('/admin');
      const scanning = path === '/check-in';
      let showDemo = false;
      if (path === '/' && env.BUCKET) {
        try { showDemo = !(await currentObject(env.BUCKET)); } catch {}
      }
      const heading = isAdmin ? '数据管理' : scanning ? '活动签到' : '培训讲座参加次数查询';
      let formPage;
      if (scanning) {
        try { formPage=await enterActivity(url,env,checkIn); }
        catch(error) {
          const message=error instanceof RequestError ? error.message : '签到服务暂时不可用，请稍后重新扫码。';
          return new Response(before.replaceAll('{{PAGE}}','活动签到').replaceAll('{{MODE}}','notice')+'<main class="wrap check-in-main"><section class="card check-in-card"><h1>活动签到</h1><p>'+message+'</p></section></main></body></html>',{status:error.status || 503,headers:{...headers,'Content-Type':'text/html; charset=utf-8'}});
        }
      }
      const body = isAdmin ? admin : scanning ? formPage : query.replace('{{DEMO_HIDDEN}}', showDemo ? '' : 'hidden');
      return asset(before.replaceAll('{{PAGE}}', heading).replaceAll('{{MODE}}',isAdmin?'admin':scanning?'check-in':'query')+body,'text/html');
    }

    const isPost = request.method === 'POST' &&
      ['/api/lookup','/api/preview','/api/publish','/api/admin/activities','/api/check-in'].includes(path);
    if (isPost) {
      if (request.headers.get('Origin') && request.headers.get('Origin') !== url.origin) {
        return problem('请从本站页面提交请求。', 403);
      }
      if (!env.BUCKET || !env.LOOKUP_KEY) return problem('查询服务暂未配置，请联系管理员。', 503);
      try {
        if (path==='/api/admin/activities') return await manageActivities(request,env);
        if (path==='/api/check-in') return await saveAttendee(await parseBody(request,4096),env);
        if (path==='/api/lookup') return await lookup(request,env);
        return await adminAction(path,request,env);
      } catch (error) {
        if (error instanceof RequestError) return problem(error.message, error.status);
        return problem('服务暂时无法处理请求，请稍后重试。', 503);
      }
    }
    return problem('找不到此页面。', 404);
  }
};

