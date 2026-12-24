import fs from 'node:fs'; import path from 'node:path'; import {execSync} from 'node:child_process';
const root='/home/user/kstack';
const files=execSync('git ls-files src bench scripts',{cwd:root}).toString().trim().split('\n').filter(f=>/\.(ts|mjs|js)$/.test(f));
const set=new Set(files);
const re=/(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\sfrom\s+)?["']([^"']+)["']|import\(\s*["'`]([^"'`]+)["'`]\s*\)/g;
const g={}; const dyn=[];
for(const f of files){const src=fs.readFileSync(path.join(root,f),'utf8'); g[f]=new Set();
 let m; while((m=re.exec(src))){const s=m[1]||m[2]; if(!s.startsWith('.'))continue; let t=path.normalize(path.join(path.dirname(f),s)); if(!set.has(t)){ for(const e of ['.ts','.mjs','/index.ts']) if(set.has(t+e)){t=t+e;break;} } if(set.has(t)) g[f].add(t); else dyn.push(f+' -> '+s+' (unresolved)');}
 const d=src.match(/import\(\s*[^"'`\s)][^)]*\)/g); if(d) dyn.push(f+' DYN '+d.join(' | '));
}
const isTest=f=>/\.test\.ts$/.test(f);
function reach(roots){const seen=new Set(); const st=[...roots]; while(st.length){const f=st.pop(); if(seen.has(f))continue; seen.add(f); for(const t of g[f]||[]) st.push(t);} return seen;}
const prod=reach(['src/cli/main.ts','src/mcp/server.ts']);
const benchR=reach(files.filter(f=>/^bench\/(run|report)\.ts$/.test(f)));
const scriptR=reach(files.filter(f=>f.startsWith('scripts/')&&!isTest(f)&&f.split('/').length===2));
const wc=f=>fs.readFileSync(path.join(root,f),'utf8').split('\n').length-1;
const out={a:[],b:[],c:[]};
for(const f of files){ if(isTest(f))continue; if(prod.has(f))continue; if(!f.startsWith('src/'))continue;
 if(benchR.has(f)||scriptR.has(f)) out.b.push(f); else out.a.push(f);}
for(const f of files){ if(!isTest(f))continue; const subj=f.replace(/\.test\.ts$/,'.ts'); if(set.has(subj)&&!prod.has(subj)&&f.startsWith('src/')) out.c.push(f); }
for(const k of 'abc'){console.log('== '+k); let tot=0; for(const f of out[k]){const n=wc(f);tot+=n; const by=[]; if(benchR.has(f))by.push('bench'); if(scriptR.has(f))by.push('scripts'); const imp=files.filter(x=>g[x].has(f)); console.log(n+'\t'+f+'\t['+by+'] importers: '+imp.join(',').slice(0,200));} console.log('TOTAL',tot,out[k].length);}
console.log('== dyn'); console.log(dyn.join('\n'));
// tests with no subject sibling
const srcT=files.filter(isTest); const srcN=files.filter(f=>!isTest(f));
let tl=0,sl=0; for(const f of srcT) tl+=wc(f); for(const f of srcN) sl+=wc(f);
console.log('test files',srcT.length,tl,'nontest',srcN.length,sl);
fs.writeFileSync(process.argv[2]+'/graph.json',JSON.stringify({g:Object.fromEntries(Object.entries(g).map(([k,v])=>[k,[...v]])),prod:[...prod],benchR:[...benchR],scriptR:[...scriptR]}));
// tests whose imports are all non-prod
console.log('== tests importing any non-prod src module');
for(const f of srcT){const bad=[...g[f]].filter(t=>t.startsWith('src/')&&!isTest(t)&&!prod.has(t)); if(bad.length) console.log(wc(f)+'\t'+f+'\t'+bad.join(','));}
