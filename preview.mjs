import {createServer} from 'node:http';
import {mkdir, readFile, writeFile, rename} from 'node:fs/promises';
import {randomBytes, randomUUID} from 'node:crypto';
import {networkInterfaces} from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

process.chdir(fileURLToPath(new URL('.',import.meta.url)));
await import('./build.mjs');
const {default:site}=await import('./lib/site.mjs');
const port=Number(process.env.PREVIEW_PORT||8792);
const state=resolve(process.env.PREVIEW_DATA||'.preview-data');
await mkdir(state,{recursive:true});
const lan=Object.entries(networkInterfaces())
  .flatMap(([name,addresses])=>addresses.map(value=>({...value,name})))
  .filter(value=>value.family==='IPv4' && !value.internal &&
    /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(value.address))
  .sort((a,b)=>Number(/wi-fi|wlan|ethernet|以太网/i.test(b.name))-Number(/wi-fi|wlan|ethernet|以太网/i.test(a.name)))[0];
const publicOrigin=process.env.PREVIEW_QR_ORIGIN || (lan ? 'http://'+lan.address+':'+port : '');
const read=async file=>{
  try{return JSON.parse(await readFile(file,'utf8'));}
  catch(error){if(error.code==='ENOENT') return null;throw error;}
};
let config=await read(resolve(state,'local-config.json'));
if(!config) {
  config={ADMIN_PASSWORD:randomBytes(9).toString('base64url'),LOOKUP_KEY:randomBytes(32).toString('hex')};
  await writeFile(resolve(state,'local-config.json'),JSON.stringify(config),{mode:0o600,flag:'wx'});
}
const objectFile=key=>resolve(state,key);
let pending=Promise.resolve();
const bucket={
  async head(key){return await read(objectFile(key));},
  async get(key) {
    const snapshot=await read(objectFile(key));
    return snapshot?{etag:snapshot.etag,json:async()=>snapshot.data}:null;
  },
  put(key,body,{onlyIf}) {
    const operation=pending.then(async()=>{
      const file=objectFile(key);
      const current=await read(file);
      if(onlyIf.etagMatches ? current?.etag!==onlyIf.etagMatches : Boolean(current)) return null;
      const etag=randomUUID();
      const temp=resolve(state,etag+'.tmp');
      await writeFile(temp,JSON.stringify({etag,data:JSON.parse(body)}),{mode:0o600});
      await rename(temp,file);
      return {etag};
    });
    pending=operation.catch(()=>{});
    return operation;
  }
};
const assets=new Map([
  ['browser.js','text/javascript; charset=utf-8'],['styles.css','text/css; charset=utf-8'],
  ['check-in-browser.js','text/javascript; charset=utf-8'],['qrcode.js','text/javascript; charset=utf-8'],
  ['xlsx.js','text/javascript; charset=utf-8'],['hospital-brand.jpg','image/jpeg'],['hospital-campus.jpg','image/jpeg'],
  ['attendance-template.xlsx','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet']
]);
const server=createServer(async(req,res)=>{
  try {
    const origin='http://'+req.headers.host;
    const pathname=new URL(req.url,origin).pathname;
    const filename=pathname.slice(1);
    if(req.method==='GET' && assets.has(filename)) {
      res.writeHead(200,{'Content-Type':assets.get(filename),'X-Content-Type-Options':'nosniff','Cache-Control':'no-store'});
      res.end(await readFile(new URL('./public/'+filename,import.meta.url)));
      return;
    }
    const chunks=[];
    let size=0;
    for await(const chunk of req) {
      size+=chunk.length;
      if(size>4_000_000) {
        res.writeHead(413,{'Content-Type':'application/json; charset=utf-8'});
        res.end(JSON.stringify({error:'提交的数据超过大小限制。'}));
        return;
      }
      chunks.push(chunk);
    }
    const request=new Request(origin+req.url,{
      method:req.method,headers:req.headers,...(chunks.length?{body:Buffer.concat(chunks)}:{})
    });
    const response=await site.fetch(request,{...config,BUCKET:bucket,CHECK_IN_ORIGIN:publicOrigin});
    res.writeHead(response.status,Object.fromEntries(response.headers));
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch {
    if(!res.headersSent) res.writeHead(500,{'Content-Type':'application/json; charset=utf-8'});
    res.end(JSON.stringify({error:'本地试用服务暂时无法处理请求。'}));
  }
});
server.listen(port,'0.0.0.0',()=>{
  console.log('本机试用 http://127.0.0.1:'+port);
  if(publicOrigin) console.log('手机同 Wi-Fi '+publicOrigin);
  console.log('本地管理员密码 '+config.ADMIN_PASSWORD);
});
