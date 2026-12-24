// usage: node ko.mjs label 'file#name,file#name,...'   (file#* = block whole file)
import fs from 'node:fs';
const src=fs.readFileSync(new URL('./sym.mjs',import.meta.url),'utf8');
const cut=src.indexOf("const P=live(");
const head=src.slice(0,cut).replace("import {scan} from './scan.mjs';","import {scan} from '"+new URL('./scan.mjs',import.meta.url).href+"';");
const body=`
const block=new Set((process.argv[3]||'').split(',').filter(Boolean)); const blockFiles=new Set([...block].filter(b=>b.endsWith('#*')).map(b=>b.slice(0,-2)));
const origRefs=refs; const refs2=(f,t)=>origRefs(f,t).filter(r=>!block.has(r)&&!blockFiles.has(r.split('#')[0]));
function live2(rootFiles){ const L=new Set(); const loaded=new Set(); const st=[]; const load=f=>{ if(loaded.has(f)||blockFiles.has(f))return; loaded.add(f); st.push(f+'#<top>'); }; rootFiles.forEach(load);
 while(st.length){ const k=st.pop(); if(L.has(k))continue; L.add(k); const [f,name]=k.split('#'); if(blockFiles.has(f))continue; load(f); let text; if(name==='<top>'){ text=M[f].topCode; for(const s of M[f].sideImports)load(s);} else { text=(byName[f][name]||[]).map(d=>M[f].lines.slice(d.start,d.end+1).join('\\n')).join('\\n'); } for(const r of refs2(f,text))st.push(r); } return L; }
const roots=['src/cli/main.ts','src/mcp/server.ts'];
const base=live(roots).L; const ko=live2(roots);
const per={}; let tot=0;
for(const f of files){ if(isTest(f)||!f.startsWith('src/'))continue; let dl=0,all=0; for(const d of M[f].decls){ let c=d.start; while(c>0&&/^\\s*(\\/\\/|\\/\\*|\\*)/.test(M[f].rawLines[c-1]))c--; const sz=d.end-c+1; all+=sz; const k=f+'#'+d.name; if(base.has(k)&&!ko.has(k))dl+=sz; } if(dl){per[f]={dl,tot:M[f].lines.length-1,whole:M[f].decls.every(d=>!ko.has(f+'#'+d.name))}; tot+=dl;} }
let wholeFiles=[],testL=0; for(const [f,v] of Object.entries(per)) if(v.whole){ wholeFiles.push(f); const t=f.replace(/\\.ts$/,'.test.ts'); if(set.has(t))testL+=M[t].lines.length-1; }
console.log('## '+process.argv[2]+': src lines newly dead ~'+tot+' in '+Object.keys(per).length+' files; whole files '+wholeFiles.length+'; sibling test lines of whole-dead files '+testL);
for(const [f,v] of Object.entries(per).sort((a,b)=>b[1].dl-a[1].dl).slice(0,+process.argv[4]||25))console.log('  '+v.dl+'/'+v.tot+(v.whole?' WHOLE ':'       ')+f);
`;
fs.writeFileSync(new URL('./ko_run.mjs',import.meta.url),head+body);
