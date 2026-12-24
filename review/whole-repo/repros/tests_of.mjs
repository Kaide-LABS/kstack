import fs from 'node:fs';
const j=JSON.parse(fs.readFileSync(new URL('./graph.json',import.meta.url)));
const wc=f=>fs.readFileSync('../../../'+f,'utf8').split('\n').length-1;
const [label,list]=process.argv.slice(2); const rm=new Set(list.split(','));
let tot=0,src=0; for(const f of rm)src+=wc(f); const out=[];
for(const [f,ts] of Object.entries(j.g)){ if(!f.endsWith('.test.ts'))continue; const hit=ts.filter(t=>rm.has(t)); if(hit.length){const n=wc(f); const sib=rm.has(f.replace(/\.test\.ts$/,'.ts')); out.push([n,f,sib?'SIBLING':'imports '+hit.map(h=>h.split('/').pop()).join(',')]); if(sib)tot+=n;} }
console.log(`## ${label}: src ${src} lines in ${rm.size} files; sibling tests ${tot} lines`); out.sort((a,b)=>b[0]-a[0]).forEach(o=>console.log('  '+o.join('\t')));
