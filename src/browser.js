'use strict';
const byId = (id) => document.getElementById(id);
const displayDate = (iso) => new Intl.DateTimeFormat('zh-CN', {dateStyle:'medium', timeZone:'Asia/Shanghai'}).format(new Date(iso));
const format = (number) => new Intl.NumberFormat('zh-CN').format(number);

function notice(element, message = '', error = false) {
  element.textContent = message;
  element.classList.toggle('error', error);
  element.hidden = !message;
}

async function post(path, data, password) {
  const body = JSON.stringify(data);
  if (path !== '/api/lookup' && new TextEncoder().encode(body).byteLength > 4_000_000) {
    throw new Error('签到数据超过单次发布的 4 MB 限制。请检查字段长度并清理无效记录后，重新上传完整台账。');
  }
  let response;
  try {
    response = await fetch(path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(password ? {Authorization:'Bearer ' + password} : {})
      },
      body
    });
  } catch {
    throw new Error('连接失败，请检查网络后重试。');
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok || !Object.keys(result).length) {
    const failure = new Error(result.error || '服务暂时无法处理请求，请稍后重试。');
    failure.status = response.status;
    throw failure;
  }
  return result;
}

function queryPage() {
  const form = byId('query-form');
  const name = byId('name');
  const result = byId('result');
  const status = byId('lookup-status');
  const department = byId('department');
  const departmentField = byId('department-field');
  const submit = form.querySelector('button[type=submit]');
  let sequence = 0;
  function resetDepartment() {
    department.replaceChildren(new Option('请选择记录', ''));
    departmentField.hidden = true;
    department.required = false;
  }
  name.addEventListener('input', () => {
    sequence++;
    resetDepartment();
    result.hidden = true;
    submit.disabled = false;
    notice(status);
  });
  department.addEventListener('change', () => {
    sequence++;
    result.hidden = true;
    submit.disabled = false;
    notice(status);
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const current = ++sequence;
    submit.disabled = true;
    result.hidden = true;
    notice(status, '正在查询…');
    try {
      const answer = await post('/api/lookup', {name:name.value, department:department.value});
      if (current !== sequence) return;
      if (answer.departments) {
        resetDepartment();
        const choices = answer.choices || answer.departments.map(value => ({value, text:value}));
        for (const choice of choices) department.add(new Option(choice.text, choice.value));
        department.required = true;
        departmentField.hidden = false;
        department.focus();
        notice(status, '查到同名记录，请选择对应记录后再次查询。');
        return;
      }
      byId('result-title').textContent = answer.demo ? '示例学员 · 查询结果' : [answer.name, answer.department].filter(Boolean).join(' · ');
      byId('updated').textContent = answer.demo ? '演示数据' : '数据更新于 ' + displayDate(answer.updatedAt);
      byId('count-all').textContent = format(answer.total);
      byId('count-25').textContent = format(answer.y2025);
      byId('count-26').textContent = format(answer.y2026);
      byId('count-27').textContent = format(answer.y2027);
      showAttendance(answer.attendance,answer.detailsPartial);
      notice(status);
      result.hidden = false;
      result.scrollIntoView({block:'nearest'});
    } catch (failure) {
      if (current === sequence) notice(status, failure.message, true);
    } finally {
      if (current === sequence) submit.disabled = false;
    }
  });
  byId('demo').addEventListener('click', () => {
    name.value = '示例学员';
    resetDepartment();
    form.requestSubmit();
  });
}

async function parseWorkbook(file) {
  if (!file || !/\.xlsx$/i.test(file.name)) throw new Error('请选择 .xlsx 格式的 Excel 文件。');
  if (file.size > 8_000_000) throw new Error('Excel 文件须小于 8 MB。');
  if (typeof XLSX === 'undefined') throw new Error('Excel 读取功能加载失败，请刷新后重试。');
  let workbook;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes[0] !== 80 || bytes[1] !== 75) throw new Error('Invalid XLSX');
    workbook = XLSX.read(bytes, {type:'array', sheetRows:20005, dense:true, sheets:0});
  } catch {
    throw new Error('无法打开 Excel 文件。请用 Excel 或 WPS 另存为 .xlsx 后重试。');
  }
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  if (!sheet || !sheet['!ref']) throw new Error('第一个工作表是空的，请填写参会汇总表。');
  const used = XLSX.utils.decode_range(sheet['!fullref'] || sheet['!ref']);
  if (used.e.r > 20003 || used.e.c > 253) throw new Error('表格超出行列限制，请使用网站提供的汇总模板。');
  const matrix = XLSX.utils.sheet_to_json(sheet, {header:1, defval:'', raw:true, blankrows:true});
  const text = value => String(value ?? '').trim();
  const simple = value => text(value).normalize('NFKC').replace(/\s+/g,'');
  const headerIndex = matrix.slice(0,7).findIndex(row => row.some(v => ['姓名','人员姓名'].includes(simple(v))));
  if (headerIndex < 1) throw new Error('未找到姓名列及年份分组行，请使用网站提供的参会汇总模板。');
  const yearRow = matrix[headerIndex - 1].map(simple);
  const headings = matrix[headerIndex];
  const names = headings.map(simple);
  const person = names.findIndex(v => ['姓名','人员姓名'].includes(v));
  const unit = names.findIndex(v => ['科室','部门','所在科室'].includes(v));
  const start25 = yearRow.findIndex(v => v === '2025年' || v === '2025');
  const start26 = yearRow.findIndex(v => v === '2026年' || v === '2026');
  const start27 = yearRow.findIndex(v => v === '2027年' || v === '2027');
  const totals = names.findIndex((value, i) =>
    i > start26 && (/参加场数|参与场数|合计|总计/.test(value) || yearRow[i] === '参加场数')
  );
  const starts = start27<0 ? [start25,start26] : [start25,start26,start27];
  const boundaries = [person,...starts,totals];
  if (boundaries.some((column,i)=>i>0 && column<=boundaries[i-1])) {
    throw new Error('年份或参加场数的列顺序有误，请保留模板的年份行及汇总列。');
  }
  const titles = headings.slice(start25, totals).map(text);
  if (titles.some(value => !value)) throw new Error('有活动列缺少场次名称，请补齐表头后重试。');
  const titleYears = titles.map((_,i)=>starts.findLastIndex(start=>start<=start25+i));
  const records = [];
  for (const [index,row] of matrix.entries()) {
    if (index <= headerIndex) continue;
    const physical = used.s.r + index + 1;
    const marks = row.slice(start25, totals).map(text);
    const who = text(row[person]);
    if (!who && marks.every(value => !value)) continue;
    if (!who) throw new Error('Excel 第 ' + physical + ' 行有参会标记，但没有姓名。');
    const events = starts.map(()=>[]);
    marks.forEach((value, i) => {
      if (!value) return;
      if (!['√','✓','✔'].includes(value)) {
        throw new Error('Excel 第 ' + physical + ' 行的参会标记有误。参会请填写「√」，其余请留空。');
      }
      events[titleYears[i]].push(titles[i]);
    });
    records.push([unit >= 0 && unit < start25 ? text(row[unit]) : '', who, ...events]);
  }
  if (!records.length || records.length > 20000) throw new Error('请填写 1 至 20,000 条人员记录。');
  return records;
}

function showAttendance(attendance,partial) {
  byId('attendance-lists').hidden = !attendance;
  byId('attendance-unavailable').hidden = Boolean(attendance) && !partial;
  if (!attendance) return;
  attendance.forEach((titles, index) => {
    const year = 25+index;
    const list = byId('events-'+year);
    const items = titles.map(title => {
      const item = document.createElement('li');
      item.textContent = title.replace(/^(?:\d+[.．、]\s*|[①-⑳]\s*)/u,'');
      return item;
    });
    list.replaceChildren(...items);
    list.hidden = !items.length;
    byId('empty-'+year).hidden = Boolean(items.length);
  });
}
function adminPage() {
  const form = byId('upload-form');
  const status = byId('admin-status');
  const file = byId('file');
  const password = byId('password');
  const preview = byId('preview');
  const confirm = byId('confirm');
  const publish = byId('publish');
  const check = form.querySelector('button[type=submit]');
  const steps = [...document.querySelectorAll('.steps li')];
  const step = (number) => steps.forEach((element, i) => {
    element.classList.toggle('active', i === number);
    if (i === number) element.setAttribute('aria-current','step');
    else element.removeAttribute('aria-current');
  });
  step(0);
  let staged;
  function busy(value) {
    for (const item of [file, password, check, confirm]) item.disabled = value;
    publish.disabled = value || !staged || !confirm.checked;
    form.setAttribute('aria-busy', String(value));
  }
  function reset() {
    staged = null;
    confirm.checked = false;
    publish.disabled = true;
    preview.hidden = true;
    step(0);
    notice(status);
  }
  file.addEventListener('change', reset);
  password.addEventListener('input', reset);
  confirm.addEventListener('change', () => { publish.disabled = !staged || !confirm.checked; });
  const drop = document.querySelector('.dropzone');
  for (const event of ['dragover','dragleave','drop']) drop.addEventListener(event, (drag) => {
    drag.preventDefault();
    drop.classList.toggle('over', event === 'dragover' && !file.disabled);
    if (event === 'drop' && !file.disabled && drag.dataTransfer.files.length === 1) {
      file.files = drag.dataTransfer.files;
      reset();
    }
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    reset();
    if (!password.reportValidity()) return;
    busy(true);
    notice(status, '正在读取并核对 Excel…');
    try {
      const rows = await parseWorkbook(file.files[0]);
      const result = await post('/api/preview', {rows}, password.value);
      staged = {rows, token:result.token};
      const includedYears = result.includes2027 ? 3 : 2;
      byId('summary').textContent = [
        format(result.count) + ' 条人员记录',
        format(result.events) + ' 条参会记录',
        ...result.summary.slice(0,includedYears).map((n,i)=>(2025+i)+' 年 '+format(n)+' 次')
      ].join(' · ');
      byId('preview-note').textContent = [
        '下表显示前 ' + Math.min(rows.length, 10) + ' 条 Excel 记录。',
        result.duplicates ? '发现 ' + format(result.duplicates) + ' 条重复签到，统计时已去重。' : '',
        result.replacing ? '发布时更新本表包含的年份，保留扫码签到。' : '',
        result.replacing && !result.includes2027 ? '此表采用旧模板，已导入的 2027 年参会记录会保留。' : ''
      ].filter(Boolean).join(' ');
      const tableRows = rows.slice(0,10).map((row) => {
        const tr = document.createElement('tr');
        const [department, name, ...events] = row;
        const counts = events.map(year=>year.length);
        for (const value of [name,department||'—',counts[0],counts[1],counts[2]??'—',counts.reduce((a,b)=>a+b,0)]) {
          const cell = tr.insertCell();
          cell.textContent = value;
        }
        return tr;
      });
      byId('preview-rows').replaceChildren(...tableRows);
      step(1);
      notice(status, '检查通过，请核对下方预览。');
      preview.hidden = false;
      preview.scrollIntoView({block:'nearest'});
    } catch (failure) {
      notice(status, failure.message, true);
    } finally {
      busy(false);
    }
  });
  publish.addEventListener('click', async () => {
    if (!staged || !confirm.checked) return;
    busy(true);
    notice(status, '正在发布…');
    try {
      const result = await post('/api/publish', staged, password.value);
      form.reset();
      reset();
      step(2);
      notice(status, '发布成功。' + format(result.count) + ' 条记录的 ' + format(result.events) + ' 条历史参会记录已可查询。');
    } catch (failure) {
      if (failure.status === 409) reset();
      notice(status, failure.message, true);
    } finally {
      busy(false);
      status.scrollIntoView({block:'nearest'});
    }
  });
}

if (document.body.dataset.page === 'admin') adminPage();
else if (document.body.dataset.page === 'query') queryPage();



