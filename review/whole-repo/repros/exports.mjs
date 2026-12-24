import fs from 'node:fs'; import path from 'node:path'; import {execSync} from 'node:child_process';
const root='/home/user/kstack';
const files=execSync('git ls-files src bench scripts',{cwd:root}).toString().trim().split('\n').filter(f=>/\.(ts|mjs)$/.test(f));
const txt={}; for(const f of files) txt[f]=fs.readFileSync(path.join(root,f),'utf8');
const isTest=f=>/\.test\.ts$/.test(f);
const res=[];
let typeDead=0,typeTestOnly=0,totalExp=0;
for(const f of files){ if(isTest(f)||!f.startsWith('src/'))continue; const src=txt[f]; const lines=src.split('\n');
 const re=/^export\s+(?:async\s+)?(function\*?|const|let|class|type|interface|enum)\s+([A-Za-z_$][\w$]*)/gm; let m;
 while((m=re.exec(src))){ const kind=m[1], name=m[2]; totalExp++; const line=src.slice(0,m.index).split('\n').length;
  // size: until next top-level line starting with non-space that begins a new decl, after braces balance
  let depth=0, end=line, started=false;
  for(let i=line-1;i<lines.length;i++){ const L=lines[i].replace(/(["'`])(?:\\.|(?!\1).)*\1/g,'').replace(/\/\/.*$/,''); for(const ch of L){ if('{(['.includes(ch)){depth++;started=true;} else if('})]'.includes(ch))depth--; } end=i+1; if(depth<=0&&(started||/;\s*$/.test(L))&&( /[;}]\s*$/.test(L) || kind==='function')) break; if(i-line>1500)break;}
  // leading comment lines
  let cstart=line-1; while(cstart>0&&/^\s*(\/\/|\/\*|\*)/.test(lines[cstart-1]))cstart--;
  const size=end-line+1+(line-1-cstart);
  const w=new RegExp('(?<![\\w$.])'+name.replace(/\$/g,'\\$')+'(?![\\w$])','g');
  const own=(src.match(w)||[]).length-1;
  let prod=0,test=0; const prodFiles=[],testFiles=[];
  for(const g of files){ if(g===f)continue; const c=(txt[g].match(w)||[]).length; if(!c)continue; if(isTest(g)){test+=c;testFiles.push(g);} else {prod+=c;prodFiles.push(g);} }
  if(prod===0){ if(kind==='type'||kind==='interface'){ if(own===0){ if(test===0)typeDead++; else typeTestOnly++; } continue;}
   res.push({f,line,kind,name,size,own,test,nt:testFiles.length}); }
 }}
console.log('total exports',totalExp,'types dead',typeDead,'types test-only(no own use)',typeTestOnly);
const dead=res.filter(r=>r.own===0&&r.test===0), testOnly=res.filter(r=>r.own===0&&r.test>0), ownOnly=res.filter(r=>r.own>0);
const sum=a=>a.reduce((s,r)=>s+r.size,0);
console.log('dead (no refs)',dead.length,sum(dead),'| test-only',testOnly.length,sum(testOnly),'| used in own file only (needless export)',ownOnly.length);
const show=a=>a.sort((x,y)=>y.size-x.size).forEach(r=>console.log(`${r.size}\t${r.f}:${r.line}\t${r.kind} ${r.name}\town=${r.own} test=${r.test}(${r.nt}f)`));
console.log('--- DEAD'); show(dead); console.log('--- TEST ONLY'); show(testOnly.slice().sort((x,y)=>y.size-x.size).slice(0,90));
fs.writeFileSync(process.argv[2]+'/exports.json',JSON.stringify(res));
