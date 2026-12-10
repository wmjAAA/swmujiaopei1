import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';
await Promise.all(['public','lib'].map(path => mkdir(path, {recursive:true})));

const [pages, source] = await Promise.all(
  ['pages.html','worker.mjs'].map(file => readFile('src/'+file, 'utf8'))
);
await Promise.all([
  writeFile('lib/site.mjs', 'const pages = ' + JSON.stringify(pages) + ';\n' + source),
  copyFile('src/hospital-brand.jpg','public/hospital-brand.jpg'),
  copyFile('src/hospital-campus.jpg','public/hospital-campus.jpg'),
  copyFile('src/attendance-template.xlsx','public/attendance-template.xlsx'),
  copyFile('src/styles.css','public/styles.css'),
  copyFile('src/check-in-browser.js','public/check-in-browser.js'),
  copyFile('src/qrcode.js','public/qrcode.js'),
  copyFile('src/QRCode-LICENSE','public/qrcode-license.txt'),
  copyFile('src/browser.js','public/browser.js'),
  copyFile('src/xlsx.mini.min.js','public/xlsx.js'),
  copyFile('src/SHEETJS-LICENSE','public/sheetjs-license.txt'),
  writeFile('public/robots.txt', 'User-agent: *\nDisallow: /\n')
]);

