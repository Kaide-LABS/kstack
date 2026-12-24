import fs from 'node:fs'; import {scan} from 'file:///tmp/kstack-review/agentF/scan.mjs'; import path from 'node:path'; import {execSync} from 'node:child_process';
const root='/home/user/kstack';
const files=execSync('git ls-files src bench scripts',{cwd:root}).toString().trim().split('\n').filter(f=>/\.(ts|mjs)$/.test(f));
const set=new Set(files); const isTest=f=>/\.test\.ts$/.test(f);
const resolve=(f,s)=>{ if(!s.startsWith('.'))return null; let t=path.normalize(path.join(path.dirname(f),s)); if(set.has(t))return t; for(const e of ['.ts','.mjs'])if(set.has(t+e))return t+e; return null;};
const stripComments=s=>s.replace(/\/\*[\s\S]*?\*\//g,m=>m.replace(/[^\n]/g,' ')).replace(/(^|[^:"'`\\])\/\/[^\n]*/g,(m,p)=>p+' '.repeat(m.length-p.length));
const M={}; // file -> {decls:[{name,start,end,exported,kind}], top:[lines], imports:{local->{file,name}}, ns:{local->file}, reexp:{name->{file,name}}, star:[files]}
for(const f of files){ const raw=fs.readFileSync(path.join(root,f),'utf8'); const sc=scan(raw); const src=sc.code; const lines=src.split('\n'); const bareLines=sc.bare.split('\n'); const rawLines=raw.split('\n');
 const m={decls:[],imports:Object.create(null),ns:Object.create(null),reexp:Object.create(null),star:[],lines,rawLines,sideImports:[]};
 // imports (multi-line)
 const ire=/^(import|export)\s+(type\s+)?([\s\S]*?)\s*from\s*["']([^"']+)["']/gm; let x;
 while((x=ire.exec(src))){ if(/^(import|export)\s+(type\s+)?[^{*\w]/.test(x[0])&&!/^\s*[{*\w]/.test(x[3]))continue; const t=resolve(f,x[4]); if(!t)continue; const spec=x[3];
  if(spec.length>3000)continue;
  if(x[1]==='import'){ const nsm=spec.match(/\*\s+as\s+([\w$]+)/); if(nsm)m.ns[nsm[1]]=t; const br=spec.match(/\{([\s\S]*)\}/); if(br)for(const p of br[1].split(',')){const q=p.trim().replace(/^type\s+/,''); if(!q)continue; const [a,b]=q.split(/\s+as\s+/); m.imports[b||a]={file:t,name:a};} const def=spec.match(/^([\w$]+)\s*(,|$)/); if(def)m.imports[def[1]]={file:t,name:'default'}; }
  else { if(/^\*/.test(spec.trim()))m.star.push(t); const br=spec.match(/\{([\s\S]*)\}/); if(br)for(const p of br[1].split(',')){const q=p.trim().replace(/^type\s+/,''); if(!q)continue; const [a,b]=q.split(/\s+as\s+/); m.reexp[b||a]={file:t,name:a};} }
 }
 const sre=/^import\s+["']([^"']+)["']/gm; while((x=sre.exec(src))){const t=resolve(f,x[1]); if(t)m.sideImports.push(t);}
 // decls
 const dre=/^(export\s+)?(default\s+)?(declare\s+)?(abstract\s+)?(async\s+)?(function\*?|const|let|var|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/;
 const used=new Array(lines.length).fill(false);
 for(let i=0;i<lines.length;i++){ const d=lines[i].match(dre); if(!d)continue; let depth=0,end=i;
  for(let j=i;j<lines.length;j++){ const L=bareLines[j]; for(const ch of L){ if('{(['.includes(ch))depth++; else if('})]'.includes(ch))depth--; } end=j; if(depth<=0){ const nx=lines[j+1]??''; if(/[;}]\s*$/.test(L)|| /^\S/.test(nx)&&!/^[|&?:.=)\]}]/.test(nx) || nx==='' ) break; } }
  // also backtick templates may break counts; guard: stop at next col-0 decl if runaway >  (accept)
  m.decls.push({name:d[7],start:i,end,exported:!!d[1],kind:d[6]}); for(let j=i;j<=end;j++)used[j]=true; i=end; }
 m.topCode=lines.filter((_,i)=>!used[i]&&!/^\s*(import|export)\b.*from/.test(lines[i])).join('\n');
 M[f]=m; }
const byName={}; for(const f of files){byName[f]=Object.create(null); for(const d of M[f].decls)(byName[f][d.name]??=[]).push(d);}
function lookupExport(f,name,seen=new Set()){ if(seen.has(f+name))return null; seen.add(f+name); if(byName[f][name]?.some(d=>d.exported))return {file:f,name}; const r=M[f].reexp[name]; if(r)return lookupExport(r.file,r.name,seen)||null; for(const s of M[f].star){const z=lookupExport(s,name,seen); if(z)return z;} if(M[f].imports[name])return null; return null; }
const idre=/[A-Za-z_$][\w$]*/g;
function refs(f,text){ const out=[]; const m=M[f]; const ids=new Set(text.match(idre)||[]); const nsFiles=new Set();
 for(const id of ids){ if(byName[f][id])out.push(f+'#'+id); const im=m.imports[id]; if(im){const z=lookupExport(im.file,im.name); if(z)out.push(z.file+'#'+z.name);} if(m.ns[id])nsFiles.add(m.ns[id]); }
 const dre=/import\(\s*["']([^"']+)["']\s*\)/g; let x; while((x=dre.exec(text))){const t=resolve(f,x[1]); if(t)nsFiles.add(t);}
 for(const t of nsFiles){ out.push(t+'#<top>'); for(const id of ids){const z=lookupExport(t,id); if(z)out.push(z.file+'#'+z.name);} }
 return out; }
function live(rootFiles){ const L=new Set(); const loaded=new Set(); const st=[];
 const load=f=>{ if(loaded.has(f))return; loaded.add(f); st.push(f+'#<top>'); };
 rootFiles.forEach(load);
 while(st.length){ const k=st.pop(); if(L.has(k))continue; L.add(k); const [f,name]=k.split('#'); load(f);
  let text; if(name==='<top>'){ text=M[f].topCode; for(const s of M[f].sideImports)load(s);} else { text=(byName[f][name]||[]).map(d=>M[f].lines.slice(d.start,d.end+1).join('\n')).join('\n'); }
  for(const r of refs(f,text))st.push(r); }
 return {L,loaded}; }

const block=new Set((process.argv[3]||'').split(',').filter(Boolean)); const blockFiles=new Set([...block].filter(b=>b.endsWith('#*')).map(b=>b.slice(0,-2)));
const origRefs=refs; const refs2=(f,t)=>origRefs(f,t).filter(r=>!block.has(r)&&!blockFiles.has(r.split('#')[0]));
function live2(rootFiles){ const L=new Set(); const loaded=new Set(); const st=[]; const load=f=>{ if(loaded.has(f)||blockFiles.has(f))return; loaded.add(f); st.push(f+'#<top>'); }; rootFiles.forEach(load);
 while(st.length){ const k=st.pop(); if(L.has(k))continue; L.add(k); const [f,name]=k.split('#'); if(blockFiles.has(f))continue; load(f); let text; if(name==='<top>'){ text=M[f].topCode; for(const s of M[f].sideImports)load(s);} else { text=(byName[f][name]||[]).map(d=>M[f].lines.slice(d.start,d.end+1).join('\n')).join('\n'); } for(const r of refs2(f,text))st.push(r); } return L; }
const roots=['src/cli/main.ts','src/mcp/server.ts'];
const base=live(roots).L; const ko=live2(roots);
const per={}; let tot=0;
for(const f of files){ if(isTest(f)||!f.startsWith('src/'))continue; let dl=0,all=0; for(const d of M[f].decls){ let c=d.start; while(c>0&&/^\s*(\/\/|\/\*|\*)/.test(M[f].rawLines[c-1]))c--; const sz=d.end-c+1; all+=sz; const k=f+'#'+d.name; if(base.has(k)&&!ko.has(k))dl+=sz; } if(dl){per[f]={dl,tot:M[f].lines.length-1,whole:M[f].decls.every(d=>!ko.has(f+'#'+d.name))}; tot+=dl;} }
let wholeFiles=[],testL=0; for(const [f,v] of Object.entries(per)) if(v.whole){ wholeFiles.push(f); const t=f.replace(/\.ts$/,'.test.ts'); if(set.has(t))testL+=M[t].lines.length-1; }
console.log('## '+process.argv[2]+': src lines newly dead ~'+tot+' in '+Object.keys(per).length+' files; whole files '+wholeFiles.length+'; sibling test lines of whole-dead files '+testL);
for(const [f,v] of Object.entries(per).sort((a,b)=>b[1].dl-a[1].dl).slice(0,+process.argv[4]||25))console.log('  '+v.dl+'/'+v.tot+(v.whole?' WHOLE ':'       ')+f);
