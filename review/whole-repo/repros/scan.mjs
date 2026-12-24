// returns {code: comments blanked, bare: comments+string/regex contents blanked (template ${} code kept)}
export function scan(s){ const code=s.split(''), bare=s.split(''); const n=s.length; let i=0; let prevSig='';
 const blank=(arr,a,b)=>{for(let k=a;k<b;k++)if(arr[k]!=='\n')arr[k]=' ';};
 function tmpl(){ // at backtick
  const st=i; i++; let segStart=i; while(i<n){ const c=s[i]; if(c==='\\'){i+=2;continue;} if(c==='`'){blank(bare,segStart,i);i++;return;} if(c==='$'&&s[i+1]==='{'){ blank(bare,segStart,i); i+=2; let d=1; while(i<n&&d>0){ const r=step(); if(r==='{')d++; else if(r==='}')d--; } segStart=i; continue;} i++; } }
 function step(){ const c=s[i];
  if(c==='/'&&s[i+1]==='/'){const a=i; while(i<n&&s[i]!=='\n')i++; blank(code,a,i);blank(bare,a,i); return '';}
  if(c==='/'&&s[i+1]==='*'){const a=i; i=s.indexOf('*/',i+2); i=i<0?n:i+2; blank(code,a,i);blank(bare,a,i); return '';}
  if(c==='"'||c==="'"){const a=i; i++; while(i<n&&s[i]!==c&&s[i]!=='\n'){if(s[i]==='\\')i++; i++;} blank(bare,a+1,i); i++; prevSig='"'; return '';}
  if(c==='`'){tmpl(); prevSig='"'; return '';}
  if(c==='/'){ if(prevSig===''||/[(,=:\[!&|?{};+\-*%<>~^]/.test(prevSig)||/\b(return|typeof|case|in|of|void|throw)$/.test(s.slice(Math.max(0,i-8),i).trimEnd())){ const a=i; i++; let cls=false; while(i<n&&s[i]!=='\n'){ if(s[i]==='\\'){i+=2;continue;} if(s[i]==='[')cls=true; else if(s[i]===']')cls=false; else if(s[i]==='/'&&!cls)break; i++; } blank(bare,a+1,i); i++; prevSig='"'; return ''; } }
  if(!/\s/.test(c))prevSig=c; i++; return c; }
 while(i<n)step(); return {code:code.join(''),bare:bare.join('')}; }
