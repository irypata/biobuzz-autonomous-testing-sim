/* In-browser Java (subset) -> JavaScript translator and FTC SDK shims for the simulator.
   Not a real JVM: it parses a practical subset of Java 8-17 and emits async JavaScript. */
(function(global){
'use strict';

class JavaError extends Error{constructor(m,line){super(line?('line '+line+': '+m):m);this.name='JavaError';this.line=line||0;}}

/* ================= tokenizer ================= */
const KW=new Set('abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null'.split(' '));
const PRIMS=new Set(['boolean','byte','char','short','int','long','float','double']);
const INTEGRAL=new Set(['int','long','short','byte']);

function tokenize(src){
  const T=[];let i=0,line=1;const n=src.length;
  const esc=()=>{const c=src[i+1];i+=2;
    switch(c){case 'n':return '\n';case 't':return '\t';case 'r':return '\r';case 'b':return '\b';case 'f':return '\f';case 's':return ' ';case '0':return '\0';
      case 'u':{while(src[i]==='u')i++;const h=src.substr(i,4);i+=4;return String.fromCharCode(parseInt(h,16));}
      default:return c;}};
  while(i<n){
    const c=src[i];
    if(c==='\n'){line++;i++;continue;}
    if(c===' '||c==='\t'||c==='\r'||c==='\f'){i++;continue;}
    if(c==='/'&&src[i+1]==='/'){while(i<n&&src[i]!=='\n')i++;continue;}
    if(c==='/'&&src[i+1]==='*'){i+=2;while(i<n&&!(src[i]==='*'&&src[i+1]==='/')){if(src[i]==='\n')line++;i++;}i+=2;continue;}
    const st=i;
    if(/[A-Za-z_$]/.test(c)){
      while(i<n&&/[\w$]/.test(src[i]))i++;
      const w=src.slice(st,i);
      T.push({t:KW.has(w)?'kw':'id',v:w,line,pos:st});continue;
    }
    if(/[0-9]/.test(c)||(c==='.'&&/[0-9]/.test(src[i+1]||''))){
      let j=i,isF=false,isHex=false;
      if(c==='0'&&/[xX]/.test(src[i+1]||'')){j+=2;while(/[0-9a-fA-F_]/.test(src[j]||''))j++;isHex=true;}
      else if(c==='0'&&/[bB]/.test(src[i+1]||'')){j+=2;while(/[01_]/.test(src[j]||''))j++;}
      else{
        while(/[0-9_]/.test(src[j]||''))j++;
        if(src[j]==='.'&&/[0-9]/.test(src[j+1]||'')){isF=true;j++;while(/[0-9_]/.test(src[j]||''))j++;}
        else if(src[j]==='.'&&!/[A-Za-z_.]/.test(src[j+1]||'')){isF=true;j++;}
        if(/[eE]/.test(src[j]||'')&&/[0-9+\-]/.test(src[j+1]||'')){isF=true;j+=2;while(/[0-9_]/.test(src[j]||''))j++;}
      }
      let txt=src.slice(i,j).replace(/_/g,'');let nt='int';
      const suf=src[j];
      if(suf==='L'||suf==='l'){nt='long';j++;}
      else if(!isHex&&(suf==='f'||suf==='F')){nt='float';j++;}
      else if(!isHex&&(suf==='d'||suf==='D')){nt='double';j++;}
      else if(isF)nt='double';
      if((nt==='float'||nt==='double')&&txt.endsWith('.'))txt+='0';
      if(/^0[bB]/.test(txt))txt=String(parseInt(txt.slice(2),2));
      else if(/^0[0-7]+$/.test(txt))txt=String(parseInt(txt,8));
      if(nt==='float'||nt==='double'){ if(/^\./.test(txt))txt='0'+txt; }
      T.push({t:'num',v:txt,nt,line,pos:st});i=j;continue;
    }
    if(c==='"'){
      if(src.startsWith('"""',i)){
        i+=3;while(i<n&&src[i]!=='\n')i++;i++;line++;
        let raw='';while(i<n&&!src.startsWith('"""',i)){if(src[i]==='\\'){raw+=esc();continue;}if(src[i]==='\n')line++;raw+=src[i++];}
        i+=3;
        const lines=raw.split('\n');let ind=1e9;
        lines.forEach((l,k)=>{if(l.trim()||k===lines.length-1)ind=Math.min(ind,l.match(/^\s*/)[0].length);});
        T.push({t:'str',v:lines.map(l=>l.slice(Math.min(ind,l.length))).join('\n'),line,pos:st});continue;
      }
      i++;let s='';
      while(i<n&&src[i]!=='"'){
        if(src[i]==='\n')throw new JavaError('unterminated string',line);
        if(src[i]==='\\')s+=esc();else s+=src[i++];
      }
      i++;T.push({t:'str',v:s,line,pos:st});continue;
    }
    if(c==="'"){
      i++;let s;
      if(src[i]==='\\')s=esc();else s=src[i++];
      if(src[i]!=="'")throw new JavaError('bad character literal',line);
      i++;T.push({t:'chr',v:s,line,pos:st});continue;
    }
    const three=src.substr(i,3),two=src.substr(i,2);let op=null;
    if(three==='<<='||three==='...')op=three;
    else if(['->','::','++','--','&&','||','==','!=','<=','+=','-=','*=','/=','%=','&=','|=','^=','<<'].includes(two))op=two;
    else if(c==='>')op=src[i+1]==='='?'>=':'>';
    else if('(){}[];,.@=<+-*/%&|^!~?:'.includes(c))op=c;
    if(!op)throw new JavaError('unexpected character \''+c+'\'',line);
    T.push({t:'op',v:op,line,pos:st});i+=op.length;
  }
  T.push({t:'eof',v:'<end of file>',line,pos:n});
  return T;
}

/* ================= parser ================= */
const MODS=new Set(['public','private','protected','static','final','abstract','synchronized','volatile','transient','native','strictfp','default']);
const PREC={'||':1,'&&':2,'|':3,'^':4,'&':5,'==':6,'!=':6,'<':7,'<=':7,'>':7,'>=':7,'<<':8,'>>':8,'>>>':8,'+':9,'-':9,'*':10,'/':10,'%':10};
const ASSIGN_OPS=['=','+=','-=','*=','/=','%=','&=','|=','^=','<<='];

class Parser{
  constructor(toks){this.t=toks;this.p=0;}
  get cur(){return this.t[this.p];}
  peek(k){return this.t[Math.min(this.p+(k||0),this.t.length-1)];}
  is(v,k){const x=this.peek(k);return (x.t==='kw'||x.t==='op')&&x.v===v;}
  isId(k){return this.peek(k).t==='id';}
  accept(v){if(this.is(v)){this.p++;return true;}return false;}
  fail(m){throw new JavaError(m,this.cur.line);}
  expect(v){if(!this.accept(v))this.fail("expected '"+v+"' but found '"+this.cur.v+"'");}
  ident(){const x=this.cur;if(x.t!=='id')this.fail("expected a name but found '"+x.v+"'");this.p++;return x.v;}
  skipParens(){let d=0;do{if(this.is('('))d++;else if(this.is(')'))d--;if(this.cur.t==='eof')this.fail('unbalanced parentheses');this.p++;}while(d>0);}
  skipAngles(){let d=0;do{if(this.is('<'))d++;else if(this.is('>'))d--;if(this.cur.t==='eof')this.fail('unbalanced <>');this.p++;}while(d>0);}

  parseUnit(){
    const types=[];
    if(this.is('package')){while(!this.is(';'))this.p++;this.p++;}
    while(this.is('import')){while(!this.is(';')){if(this.cur.t==='eof')this.fail('bad import');this.p++;}this.p++;}
    while(this.cur.t!=='eof'){
      if(this.accept(';'))continue;
      if(this.is('package')||this.is('import')){while(!this.is(';')){if(this.cur.t==='eof')this.fail('bad import');this.p++;}this.p++;continue;}
      types.push(this.parseTypeDecl());
    }
    return types;
  }
  parseMods(){
    const m={static:false,abstract:false,annotations:[],opName:null};
    for(;;){
      if(this.is('@')&&!this.is('interface',1)){
        this.p++;let name=this.ident();while(this.is('.')){this.p++;name+='.'+this.ident();}
        m.annotations.push(name);
        if(this.is('(')){
          const st=this.p;this.skipParens();
          for(let q=st;q<this.p-2;q++){const a=this.t[q],b=this.t[q+1],c=this.t[q+2];if(a.t==='id'&&a.v==='name'&&b.v==='='&&c.t==='str'){m.opName=c.v;break;}}
        }
        continue;
      }
      const x=this.cur;
      if(x.t==='kw'&&MODS.has(x.v)&&!(x.v==='default'&&(this.is(':',1)||this.is('->',1)))){
        if(x.v==='static')m.static=true;if(x.v==='abstract')m.abstract=true;this.p++;continue;
      }
      break;
    }
    return m;
  }
  parseTypeDecl(){
    const mods=this.parseMods();
    if(this.accept('class'))return this.parseClass(mods,'class');
    if(this.accept('interface'))return this.parseClass(mods,'interface');
    if(this.accept('enum'))return this.parseEnum(mods);
    this.fail("expected 'class', 'interface' or 'enum' but found '"+this.cur.v+"'");
  }
  parseClass(mods,kind){
    const name=this.ident();
    if(this.is('<'))this.skipAngles();
    let sup=null;const ifaces=[];
    if(this.accept('extends')){
      if(kind==='interface'){do{ifaces.push(this.parseType().name);}while(this.accept(','));}
      else sup=this.parseType().name;
    }
    if(this.accept('implements')){do{ifaces.push(this.parseType().name);}while(this.accept(','));}
    const members=this.parseClassBody(name);
    return {k:'class',kind,name,sup,ifaces,members,mods};
  }
  parseEnum(mods){
    const name=this.ident();
    if(this.accept('implements')){do{this.parseType();}while(this.accept(','));}
    this.expect('{');
    const consts=[];
    while(this.isId()||this.is('@')){
      this.parseMods();
      const cn=this.ident();let args=[];
      if(this.is('('))args=this.parseArgs();
      if(this.is('{'))this.fail('enum constants with bodies are not supported');
      consts.push({name:cn,args});
      if(!this.accept(','))break;
    }
    const members=[];
    if(this.accept(';')){
      while(!this.is('}')){if(this.cur.t==='eof')this.fail('missing }');const m=this.parseMember(name);if(m)members.push(m);}
    }
    this.expect('}');
    return {k:'class',kind:'enum',name,sup:null,ifaces:[],members,consts,mods};
  }
  parseClassBody(cn){
    this.expect('{');const ms=[];
    while(!this.is('}')){if(this.cur.t==='eof')this.fail('missing } at end of class');const m=this.parseMember(cn);if(m)ms.push(m);}
    this.p++;return ms;
  }
  parseParams(){
    this.expect('(');const ps=[];
    if(!this.is(')')){
      do{
        this.parseMods();
        const type=this.parseType();let varargs=false;
        if(this.accept('...'))varargs=true;
        const name=this.ident();let dims=0;
        while(this.is('[')&&this.is(']',1)){this.p+=2;dims++;}
        ps.push({type:{name:type.name,dims:type.dims+dims+(varargs?1:0)},name,varargs});
      }while(this.accept(','));
    }
    this.expect(')');return ps;
  }
  parseMember(cn){
    if(this.accept(';'))return null;
    const mods=this.parseMods();
    if(this.is('class')||this.is('interface')||this.is('enum')){
      let decl;
      if(this.accept('class'))decl=this.parseClass(mods,'class');
      else if(this.accept('interface'))decl=this.parseClass(mods,'interface');
      else{this.p++;decl=this.parseEnum(mods);}
      return {k:'nested',decl};
    }
    if(this.is('{'))return {k:'init',static:mods.static,body:this.parseBlock()};
    if(this.is('<'))this.skipAngles();
    if(this.isId()&&this.cur.v===cn&&this.is('(',1)){
      const line=this.cur.line;this.p++;
      const params=this.parseParams();
      if(this.accept('throws')){do{this.parseType();}while(this.accept(','));}
      return {k:'ctor',params,body:this.parseBlock(),line};
    }
    let type;
    if(this.is('void')){this.p++;type={name:'void',dims:0};}else type=this.parseType();
    const nameTok=this.cur;const name=this.ident();
    if(this.is('(')){
      const params=this.parseParams();
      let dims=0;while(this.is('[')&&this.is(']',1)){this.p+=2;dims++;}
      if(this.accept('throws')){do{this.parseType();}while(this.accept(','));}
      let body=null;
      if(this.is('{'))body=this.parseBlock();else this.expect(';');
      return {k:'method',name,params,ret:{name:type.name,dims:type.dims+dims},static:mods.static,abstract:mods.abstract,body,line:nameTok.line,annotations:mods.annotations};
    }
    const decls=[];let first=true,nm=name;
    for(;;){
      if(!first){nm=this.ident();}
      first=false;
      let dims=0;while(this.is('[')&&this.is(']',1)){this.p+=2;dims++;}
      let init=null;if(this.accept('='))init=this.parseVarInit();
      decls.push({name:nm,dims,init});
      if(!this.accept(','))break;
    }
    this.expect(';');
    return {k:'field',type,decls,static:mods.static,line:nameTok.line};
  }
  parseVarInit(){
    if(this.is('{'))return this.parseArrInit();
    return this.parseExpr();
  }
  parseArrInit(){
    this.expect('{');const el=[];
    while(!this.is('}')){el.push(this.parseVarInit());if(!this.accept(','))break;}
    this.expect('}');return {k:'arrinit',elems:el};
  }
  parseType(){
    let name;const x=this.cur;
    if(x.t==='kw'&&PRIMS.has(x.v)){name=x.v;this.p++;}
    else if(x.t==='id'){
      name=this.ident();if(this.is('<'))this.skipAngles();
      while(this.is('.')&&this.isId(1)){this.p++;name=this.ident();if(this.is('<'))this.skipAngles();}
    }
    else if(this.is('?')){this.p++;name='Object';if(this.accept('extends')||this.accept('super'))this.parseType();}
    else this.fail("expected a type but found '"+x.v+"'");
    let dims=0;while(this.is('[')&&this.is(']',1)){this.p+=2;dims++;}
    return {name,dims};
  }
  tryType(){const s=this.p;try{return this.parseType();}catch(e){if(!(e instanceof JavaError))throw e;this.p=s;return null;}}

  /* ---- statements ---- */
  parseBlock(){
    const line=this.cur.line;this.expect('{');const body=[];
    while(!this.is('}')){if(this.cur.t==='eof')this.fail('missing } (block opened on line '+line+')');body.push(this.parseStmt());}
    this.p++;return {k:'block',body};
  }
  tryLocalDecl(noSemi){
    const s=this.p;
    while(this.is('final')||(this.is('@')&&!this.is('interface',1))){if(this.accept('final'))continue;this.p++;this.ident();if(this.is('('))this.skipParens();}
    const x=this.cur;
    if(!(x.t==='id'||(x.t==='kw'&&PRIMS.has(x.v)))){this.p=s;return null;}
    const type=this.tryType();
    if(type&&this.isId()&&(this.is('=',1)||this.is(';',1)||this.is(',',1)||this.is(':',1)||this.is('[',1))){
      const decls=[];
      for(;;){
        const name=this.ident();let dims=0;while(this.is('[')&&this.is(']',1)){this.p+=2;dims++;}
        let init=null;if(this.accept('='))init=this.parseVarInit();
        decls.push({name,dims,init});
        if(!this.accept(','))break;
      }
      if(!noSemi)this.expect(';');
      return {k:'local',type,decls};
    }
    this.p=s;return null;
  }
  parseStmt(){
    const x=this.cur;
    if(this.is('{'))return this.parseBlock();
    if(this.accept(';'))return {k:'empty'};
    if(x.t==='kw'){
      switch(x.v){
        case 'if':{this.p++;this.expect('(');const c=this.parseExpr();this.expect(')');const a=this.parseStmt();let b=null;if(this.accept('else'))b=this.parseStmt();return {k:'if',c,a,b};}
        case 'while':{this.p++;this.expect('(');const c=this.parseExpr();this.expect(')');return {k:'while',c,body:this.parseStmt()};}
        case 'do':{this.p++;const body=this.parseStmt();this.expect('while');this.expect('(');const c=this.parseExpr();this.expect(')');this.expect(';');return {k:'dowhile',c,body};}
        case 'for':return this.parseFor();
        case 'return':{this.p++;let e=null;if(!this.is(';'))e=this.parseExpr();this.expect(';');return {k:'return',e};}
        case 'break':{this.p++;let l=null;if(this.isId())l=this.ident();this.expect(';');return {k:'break',l};}
        case 'continue':{this.p++;let l=null;if(this.isId())l=this.ident();this.expect(';');return {k:'continue',l};}
        case 'throw':{this.p++;const e=this.parseExpr();this.expect(';');return {k:'throw',e,line:x.line};}
        case 'try':return this.parseTry();
        case 'switch':return this.parseSwitch();
        case 'synchronized':{this.p++;this.skipParens();return this.parseBlock();}
        case 'assert':{while(!this.is(';'))this.p++;this.p++;return {k:'empty'};}
        case 'final':case 'boolean':case 'byte':case 'char':case 'short':case 'int':case 'long':case 'float':case 'double':{
          const d=this.tryLocalDecl();if(d)return d;break;}
        case 'class':case 'interface':case 'enum':this.fail('local classes are not supported');
      }
    }
    if(x.t==='id'&&this.is(':',1)){this.p+=2;return {k:'label',name:x.v,body:this.parseStmt()};}
    const d=this.tryLocalDecl();if(d)return d;
    const e=this.parseExpr();this.expect(';');
    return {k:'expr',e,line:x.line};
  }
  parseFor(){
    this.p++;this.expect('(');
    let init=null;
    if(!this.is(';')){
      const d=this.tryLocalDecl(true);
      if(d){
        if(this.accept(':')){
          const iter=this.parseExpr();this.expect(')');
          return {k:'foreach',type:d.type,name:d.decls[0].name,iter,body:this.parseStmt()};
        }
        init=d;
      }else{
        const es=[];do{es.push(this.parseExpr());}while(this.accept(','));init={k:'exprs',es};
      }
    }
    this.expect(';');
    let c=null;if(!this.is(';'))c=this.parseExpr();this.expect(';');
    const upd=[];if(!this.is(')')){do{upd.push(this.parseExpr());}while(this.accept(','));}
    this.expect(')');
    return {k:'for',init,c,upd,body:this.parseStmt()};
  }
  parseTry(){
    this.p++;
    if(this.is('('))this.fail('try-with-resources is not supported');
    const body=this.parseBlock();const catches=[];let fin=null;
    while(this.accept('catch')){
      this.expect('(');this.parseMods();this.parseType();while(this.accept('|'))this.parseType();
      const name=this.ident();this.expect(')');catches.push({name,body:this.parseBlock()});
    }
    if(this.accept('finally'))fin=this.parseBlock();
    return {k:'try',body,catches,fin};
  }
  parseSwitch(){
    const line=this.cur.line;this.p++;this.expect('(');const e=this.parseExpr();this.expect(')');this.expect('{');
    const cases=[];
    while(!this.is('}')){
      if(this.cur.t==='eof')this.fail('missing } for switch on line '+line);
      const labels=[];
      if(this.accept('default'))labels.push(null);
      else{this.expect('case');do{labels.push(this.parseTernary());}while(this.accept(','));}
      let arrow=false,body=[];
      if(this.accept('->')){
        arrow=true;
        if(this.is('{'))body=[this.parseBlock()];
        else if(this.is('throw'))body=[this.parseStmt()];
        else{const ex=this.parseExpr();this.expect(';');body=[{k:'expr',e:ex,line:this.cur.line}];}
      }else{
        this.expect(':');
        while(!this.is('case')&&!this.is('default')&&!this.is('}')){if(this.cur.t==='eof')this.fail('missing }');body.push(this.parseStmt());}
      }
      cases.push({labels,arrow,body});
    }
    this.p++;return {k:'switch',e,cases};
  }

  /* ---- expressions ---- */
  parseExpr(){return this.parseAssign();}
  gtInfo(){
    let q=this.p,cnt=0,pe=this.t[q].pos;
    while(this.t[q].t==='op'&&this.t[q].v==='>'&&this.t[q].pos===pe){cnt++;pe++;q++;}
    let ge=false;
    if(this.t[q].t==='op'&&this.t[q].v==='>='&&this.t[q].pos===pe){ge=true;cnt++;q++;}
    if(!cnt)return null;
    return {cnt,assign:ge&&cnt>=2,op:'>'.repeat(cnt)+(ge?'=':''),end:q};
  }
  isLambdaStart(){
    if(this.isId()&&this.is('->',1))return true;
    if(!this.is('('))return false;
    let d=0,q=this.p;
    for(;q<this.t.length;q++){
      const x=this.t[q];
      if(x.t==='op'&&x.v==='(')d++;
      else if(x.t==='op'&&x.v===')'){d--;if(d===0)break;}
      else if(x.t==='eof')return false;
    }
    const nx=this.t[q+1];return !!nx&&nx.t==='op'&&nx.v==='->';
  }
  parseLambda(){
    const line=this.cur.line;const params=[];
    if(this.isId()){params.push(this.ident());}
    else{
      this.expect('(');
      if(!this.is(')')){
        do{
          this.parseMods();
          if(this.isId()&&(this.is(',',1)||this.is(')',1)))params.push(this.ident());
          else{this.parseType();params.push(this.ident());}
        }while(this.accept(','));
      }
      this.expect(')');
    }
    this.expect('->');
    let body;
    if(this.is('{'))body=this.parseBlock();else body=this.parseExpr();
    return {k:'lambda',params,body,line};
  }
  parseAssign(){
    if(this.isLambdaStart())return this.parseLambda();
    const l=this.parseTernary();const x=this.cur;
    if(x.t==='op'){
      let op=null;
      if(ASSIGN_OPS.includes(x.v)){op=x.v;this.p++;}
      else if(x.v==='>'||x.v==='>='){const g=this.gtInfo();if(g&&g.assign){op=g.op;this.p=g.end;}}
      if(op){const r=this.parseAssign();return {k:'assign',op,l,r,line:x.line};}
    }
    return l;
  }
  parseTernary(){
    const c=this.parseBinary(1);
    if(this.accept('?')){
      const a=this.parseAssign();this.expect(':');
      const b=this.isLambdaStart()?this.parseLambda():this.parseTernary();
      return {k:'cond',c,a,b};
    }
    return c;
  }
  parseBinary(min){
    let left=this.parseUnary();
    for(;;){
      const x=this.cur;let op=null,end=null;
      if(x.t==='kw'&&x.v==='instanceof'){
        if(7<min)break;
        this.p++;const type=this.parseType();let bind=null;if(this.isId()&&!this.is('->',1))bind=this.ident();
        left={k:'instanceof',e:left,type,bind};continue;
      }
      if(x.t!=='op')break;
      if(x.v==='>'||x.v==='>='){const g=this.gtInfo();if(!g||g.assign)break;op=g.op;end=g.end;}
      else if(PREC[x.v]!==undefined&&!ASSIGN_OPS.includes(x.v))op=x.v;
      else break;
      const pr=PREC[op];if(pr===undefined||pr<min)break;
      if(end!==null)this.p=end;else this.p++;
      const right=this.parseBinary(pr+1);
      left={k:'bin',op,l:left,r:right,line:x.line};
    }
    return left;
  }
  tryCast(){
    const s=this.p;this.p++;
    const x=this.cur;
    if(x.t==='kw'&&PRIMS.has(x.v)){
      const type=this.parseType();
      if(this.accept(')')){const e=this.parseUnary();return {k:'cast',type,e};}
      this.p=s;return null;
    }
    if(x.t==='id'){
      const type=this.tryType();
      if(type&&this.is(')')){
        const n=this.peek(1);
        const ok=n.t==='id'||n.t==='str'||n.t==='chr'||n.t==='num'||(n.t==='kw'&&['this','new','super','true','false','null'].includes(n.v))||(n.t==='op'&&(n.v==='('||n.v==='!'||n.v==='~'));
        if(ok){this.p++;const e=this.parseUnary();return {k:'cast',type,e};}
      }
    }
    this.p=s;return null;
  }
  parseUnary(){
    const x=this.cur;
    if(x.t==='op'){
      if(x.v==='+'||x.v==='-'||x.v==='!'||x.v==='~'){this.p++;return {k:'unary',op:x.v,e:this.parseUnary()};}
      if(x.v==='++'||x.v==='--'){this.p++;return {k:'preinc',op:x.v,e:this.parseUnary()};}
      if(x.v==='('&&!this.isLambdaStart()){const c=this.tryCast();if(c)return c;}
    }
    return this.parsePostfix(this.parsePrimary());
  }
  parseArgs(){
    this.expect('(');const a=[];
    if(!this.is(')')){do{a.push(this.parseExpr());}while(this.accept(','));}
    this.expect(')');return a;
  }
  parsePostfix(e){
    for(;;){
      const x=this.cur;if(x.t!=='op')break;
      if(x.v==='.'){
        this.p++;
        if(this.is('<'))this.skipAngles();
        if(this.accept('class')){e={k:'classlit',e};continue;}
        if(this.is('this')){this.p++;e={k:'this',outer:e};continue;}
        const nt=this.cur;const name=this.ident();
        if(this.is('('))e={k:'call',target:e,name,args:this.parseArgs(),line:nt.line};
        else e={k:'field',target:e,name,line:nt.line};
        continue;
      }
      if(x.v==='['){this.p++;const idx=this.parseExpr();this.expect(']');e={k:'index',target:e,idx};continue;}
      if(x.v==='++'||x.v==='--'){this.p++;e={k:'postinc',op:x.v,e};continue;}
      if(x.v==='::'){this.p++;const name=this.accept('new')?'new':this.ident();e={k:'mref',target:e,name};continue;}
      break;
    }
    return e;
  }
  parseNew(){
    const line=this.cur.line;this.p++;
    let name;const x=this.cur;
    if(x.t==='kw'&&PRIMS.has(x.v)){name=x.v;this.p++;}
    else{
      name=this.ident();if(this.is('<'))this.skipAngles();
      while(this.is('.')&&this.isId(1)){this.p++;name+='.'+this.ident();if(this.is('<'))this.skipAngles();}
    }
    if(this.is('[')){
      const dimsExprs=[];let extra=0;
      while(this.is('[')){
        this.p++;
        if(this.is(']')){this.p++;extra++;}
        else{dimsExprs.push(this.parseExpr());this.expect(']');}
      }
      let init=null;if(this.is('{'))init=this.parseArrInit();
      return {k:'newarr',elem:name,dimsExprs,extra,init};
    }
    const args=this.parseArgs();
    if(this.is('{'))throw new JavaError('anonymous classes are not supported (new '+name+'(...) { ... })',line);
    return {k:'new',type:name,args,line};
  }
  parsePrimary(){
    const x=this.cur;
    switch(x.t){
      case 'num':this.p++;return {k:'num',v:x.v,nt:x.nt};
      case 'str':this.p++;return {k:'str',v:x.v};
      case 'chr':this.p++;return {k:'chr',v:x.v};
      case 'id':{
        this.p++;
        if(this.is('('))return {k:'call',target:null,name:x.v,args:this.parseArgs(),line:x.line};
        return {k:'name',n:x.v,line:x.line};
      }
      case 'kw':
        switch(x.v){
          case 'true':case 'false':this.p++;return {k:'bool',v:x.v};
          case 'null':this.p++;return {k:'null'};
          case 'this':this.p++;if(this.is('('))return {k:'thiscall',args:this.parseArgs()};return {k:'this'};
          case 'super':this.p++;if(this.is('('))return {k:'supercall',args:this.parseArgs()};return {k:'super'};
          case 'new':return this.parseNew();
          case 'switch':this.fail('switch expressions are not supported yet; use a switch statement');
        }
        if(PRIMS.has(x.v)){const t=this.parseType();this.expect('.');this.expect('class');return {k:'classlit',e:{k:'name',n:t.name}};}
        break;
      case 'op':
        if(x.v==='('){this.p++;const e=this.parseExpr();this.expect(')');return {k:'paren',e};}
        break;
    }
    this.fail("unexpected '"+x.v+"'");
  }
}

/* ================= code generator ================= */
const SDK_FIELDS=new Set(['telemetry','hardwareMap','gamepad1','gamepad2','time']);
const SDK_METHODS=new Set(['sleep','idle','waitForStart','opModeIsActive','isStopRequested','opModeInInit','getRuntime','resetRuntime','requestOpModeStop','terminateOpModeNow']);
const BLOCKING=new Set(['sleep','idle','waitForStart']);
const LIFECYCLE=new Set(['runOpMode','init','init_loop','start','loop','stop']);
const JSRES=new Set(['arguments','eval','function','let','var','delete','in','typeof','with','yield','await','export','debugger','async','of','undefined','NaN','Infinity','Object','Array','Map','Set','Promise','Symbol','Error','JSON','Date','RegExp','Function','Number','Boolean']);
const KNOWN_BASES=new Set(['LinearOpMode','OpMode','Exception','RuntimeException','Throwable','IllegalArgumentException','IllegalStateException']);

class Gen{
  constructor(types){
    this.classes=new Map();this.order=[];this.mnames=new Set();this.arities=new Map();this.enumConsts=new Map();
    this.fieldNames=new Set();
    this.collect(types,null);
    this.scopes=[];this.cls=null;this.static=false;this.async=false;
    this.computeAsync();
  }
  computeAsync(){
    const info=new Map();
    const GATES=new Set(['opModeIsActive','isStopRequested','opModeInInit']);
    const walk=(n,st)=>{
      if(!n||typeof n!=='object')return;
      if(Array.isArray(n)){n.forEach(x=>walk(x,st));return;}
      if(n.k==='lambda')return;
      if(n.k==='call'){
        if(!n.target&&(BLOCKING.has(n.name)||GATES.has(n.name)))st.block=true;
        else if(n.target&&n.name==='sleep'&&n.target.k==='name'&&n.target.n==='Thread')st.block=true;
        else if(n.target&&n.target.k!=='super'&&(BLOCKING.has(n.name)||GATES.has(n.name))&&!(n.target.k==='name'&&/^[A-Z]/.test(n.target.n)))st.block=true;
        st.calls.add(n.name);
      }
      for(const k in n){if(k!=='k'&&typeof n[k]==='object')walk(n[k],st);}
    };
    for(const ci of this.order)for(const m of ci.decl.members){
      if(m.k!=='method'||!m.body)continue;
      const st=info.get(m.name)||{block:false,calls:new Set()};
      walk(m.body,st);info.set(m.name,st);
    }
    const as=new Set(['runOpMode']);
    for(const [n,st] of info)if(st.block)as.add(n);
    let ch=true;
    while(ch){ch=false;for(const [n,st] of info){if(as.has(n))continue;for(const c of st.calls)if(as.has(c)&&info.has(c)){as.add(n);ch=true;break;}}}
    this.asyncNames=as;
  }
  ts(t){return t?(t.name+'[]'.repeat(t.dims||0)):null;}
  collect(types,outer){
    for(const d of types){
      const ci={name:d.name,decl:d,kind:d.kind,sup:d.sup,outer,fields:new Map(),methods:new Map(),isEnum:d.kind==='enum'};
      if(this.classes.has(d.name))throw new JavaError('two classes named '+d.name);
      this.classes.set(d.name,ci);this.order.push(ci);
      if(d.kind==='enum')for(const c of d.consts){const a=this.enumConsts.get(c.name)||[];a.push(d.name);this.enumConsts.set(c.name,a);ci.fields.set(c.name,{type:d.name,static:true});}
      for(const m of d.members){
        if(m.k==='field')for(const dc of m.decls)this.fieldNames.add(dc.name);
        if(m.k==='field')for(const dc of m.decls)ci.fields.set(dc.name,{type:this.ts({name:m.type.name,dims:m.type.dims+dc.dims}),static:m.static||d.kind==='interface'});
        else if(m.k==='method'){
          const arr=ci.methods.get(m.name)||[];arr.push({params:m.params,ret:this.ts(m.ret),static:m.static});ci.methods.set(m.name,arr);
          this.mnames.add(m.name);
          const s=this.arities.get(m.name)||new Set();s.add(m.params.length);this.arities.set(m.name,s);
        }
        else if(m.k==='nested')this.collect([m.decl],d.name);
      }
    }
  }
  safe(n){return JSRES.has(n)?n+'$':n;}
  mangle(name,argc){const s=this.arities.get(name);if(s&&s.size>1&&!LIFECYCLE.has(name))return name+'$'+argc;if(this.fieldNames.has(name))return name+'$m';return name;}
  chain(ci){const a=[];for(let c=ci;c;c=c.sup?this.classes.get(c.sup):null){a.push(c);if(a.length>50)break;}return a;}
  findMethods(name,ci){
    for(const c of this.chain(ci||this.cls)){const m=c.methods.get(name);if(m)return {ci:c,m};}
    for(let o=(ci||this.cls)&&(ci||this.cls).outer;o;){const oc=this.classes.get(o);for(const c of this.chain(oc)){const m=c.methods.get(name);if(m)return {ci:c,m,outer:true};}o=oc.outer;}
    return null;
  }
  findField(n){
    for(const c of this.chain(this.cls)){if(c.fields.has(n))return {ci:c,f:c.fields.get(n)};}
    for(let o=this.cls&&this.cls.outer;o;){const oc=this.classes.get(o);for(const c of this.chain(oc)){if(c.fields.has(n))return {ci:c,f:c.fields.get(n),outer:true};}o=oc.outer;}
    return null;
  }
  lookupLocal(n){for(let i=this.scopes.length-1;i>=0;i--){if(this.scopes[i].has(n))return this.scopes[i].get(n);}return undefined;}
  declare(n,t){this.scopes[this.scopes.length-1].set(n,t);}
  push(){this.scopes.push(new Map());}
  pop(){this.scopes.pop();}
  err(m,line){throw new JavaError(m,line);}

  generate(){
    const out=[];const done=new Set();
    const emit=ci=>{
      if(done.has(ci.name))return;done.add(ci.name);
      if(ci.sup&&this.classes.has(ci.sup))emit(this.classes.get(ci.sup));
      out.push(this.genClass(ci));
    };
    for(const ci of this.order)emit(ci);
    const inits=[];
    for(const ci of this.order)inits.push('if('+ci.name+'.$clinit)'+ci.name+'.$clinit();');
    return out.join('\n')+'\n'+inits.join('\n');
  }
  defaultFor(t){
    if(!t)return 'null';
    if(t.dims)return 'null';
    if(INTEGRAL.has(t.name)||t.name==='float'||t.name==='double')return '0';
    if(t.name==='boolean')return 'false';
    if(t.name==='char')return '"\\0"';
    return 'null';
  }
  superJs(sup){
    if(!sup)return '';
    if(this.classes.has(sup))return sup;
    if(KNOWN_BASES.has(sup))return sup;
    return '';
  }
  genClass(ci){
    this.cls=ci;
    if(ci.isEnum)return this.genEnum(ci);
    const d=ci.decl,L=[];
    const sup=this.superJs(d.sup);
    L.push('class '+ci.name+(sup?' extends '+sup:'')+' {');
    for(const m of d.members)if(m.k==='field'&&(m.static||d.kind==='interface'))for(const dc of m.decls)L.push('  static '+dc.name+' = '+this.defaultFor({name:m.type.name,dims:m.type.dims+dc.dims})+';');
    // constructor
    this.static=false;this.async=false;this.scopes=[new Map()];
    const inst=[];
    for(const m of d.members){
      if(m.k==='field'&&!m.static&&d.kind!=='interface')for(const dc of m.decls){
        const t={name:m.type.name,dims:m.type.dims+dc.dims};
        inst.push('this.'+dc.name+' = '+(dc.init?this.initExpr(dc.init,t).c:this.defaultFor(t))+';');
      }
      else if(m.k==='init'&&!m.static)inst.push(this.stmt(m.body));
    }
    const ctors=d.members.filter(m=>m.k==='ctor');
    const extractSuper=body=>{
      const st=body.body;let sargs=[];
      if(st.length&&st[0].k==='expr'&&st[0].e.k==='supercall'){sargs=st[0].e.args;return {rest:st.slice(1),sargs};}
      if(st.length&&st[0].k==='expr'&&st[0].e.k==='thiscall')this.err('this(...) constructor calls are not supported',st[0].line);
      return {rest:st,sargs};
    };
    if(ctors.length===0){
      L.push('  constructor(...$a) {'+(sup?' super(...$a);':'')+' '+inst.join(' ')+' }');
    }else if(ctors.length===1){
      const c=ctors[0];this.push();
      const ps=c.params.map(p=>{this.declare(p.name,this.ts(p.type));return (p.varargs?'...':'')+this.safe(p.name);});
      const {rest,sargs}=extractSuper(c.body);
      const sc=sup?'super('+sargs.map(a=>this.ex(a).c).join(', ')+');':'';
      const body=rest.map(s=>this.stmt(s)).join('\n');
      this.pop();
      L.push('  constructor('+ps.join(', ')+') { '+sc+' '+inst.join(' ')+'\n'+body+' }');
    }else{
      let cases='';
      for(const c of ctors){
        this.push();
        const names=c.params.map(p=>{this.declare(p.name,this.ts(p.type));return this.safe(p.name);});
        const {rest}=extractSuper(c.body);
        const body=rest.map(s=>this.stmt(s)).join('\n');
        this.pop();
        cases+='case '+c.params.length+': { const ['+names.join(', ')+'] = $a; '+body+' break; }\n';
      }
      L.push('  constructor(...$a) { '+(sup?'super(...$a);':'')+' '+inst.join(' ')+' switch($a.length) {\n'+cases+'} }');
    }
    // methods
    for(const m of d.members){
      if(m.k!=='method'||!m.body)continue;
      this.static=m.static;this.async=this.asyncNames.has(m.name);this.scopes=[new Map()];this.push();
      const ps=m.params.map(p=>{this.declare(p.name,this.ts(p.type));return (p.varargs?'...':'')+this.safe(p.name);});
      const body=m.body.body.map(s=>this.stmt(s)).join('\n');
      this.pop();
      L.push('  '+(m.static?'static ':'')+(this.async?'async ':'')+this.mangle(m.name,m.params.length)+'('+ps.join(', ')+') {\n'+body+'\n  }');
    }
    L.push('}');
    // static init
    const si=[];
    this.static=true;this.async=false;this.scopes=[new Map()];
    for(const m of d.members){
      if(m.k==='field'&&(m.static||d.kind==='interface'))for(const dc of m.decls){
        if(dc.init)si.push(ci.name+'.'+dc.name+' = '+this.initExpr(dc.init,{name:m.type.name,dims:m.type.dims+dc.dims}).c+';');
      }else if(m.k==='init'&&m.static)si.push(this.stmt(m.body));
    }
    if(si.length)L.push(ci.name+'.$clinit = function() {\n'+si.join('\n')+'\n};');
    return L.join('\n');
  }
  genEnum(ci){
    const d=ci.decl,L=[];
    this.static=false;this.async=false;this.scopes=[new Map()];
    const inst=[];
    for(const m of d.members){
      if(m.k==='field'&&!m.static)for(const dc of m.decls){const t={name:m.type.name,dims:m.type.dims+dc.dims};inst.push('this.'+dc.name+' = '+(dc.init?this.initExpr(dc.init,t).c:this.defaultFor(t))+';');}
    }
    const ctor=d.members.find(m=>m.k==='ctor');
    L.push('class '+ci.name+' {');
    for(const m of d.members)if(m.k==='field'&&m.static)for(const dc of m.decls)L.push('  static '+dc.name+' = '+this.defaultFor({name:m.type.name,dims:m.type.dims+dc.dims})+';');
    let ps=[],body='';
    if(ctor){this.push();ps=ctor.params.map(p=>{this.declare(p.name,this.ts(p.type));return (p.varargs?'...':'')+this.safe(p.name);});body=ctor.body.body.map(s=>this.stmt(s)).join('\n');this.pop();}
    L.push('  constructor($name, $ord'+(ps.length?', '+ps.join(', '):'')+') { this.$name=$name; this.$ord=$ord; '+inst.join(' ')+'\n'+body+' }');
    L.push('  name() { return this.$name; } ordinal() { return this.$ord; } toString() { return this.$name; } compareTo(o) { return this.$ord - o.$ord; }');
    L.push('  static values() { return '+ci.name+'.$values.slice(); }');
    L.push('  static valueOf(s) { const v = '+ci.name+'.$values.find(x => x.$name === s); if (!v) throw new Error("No enum constant "+s); return v; }');
    for(const m of d.members){
      if(m.k!=='method'||!m.body)continue;
      this.static=m.static;this.async=this.asyncNames.has(m.name);this.scopes=[new Map()];this.push();
      const mps=m.params.map(p=>{this.declare(p.name,this.ts(p.type));return (p.varargs?'...':'')+this.safe(p.name);});
      const b=m.body.body.map(s=>this.stmt(s)).join('\n');this.pop();
      L.push('  '+(m.static?'static ':'')+(this.async?'async ':'')+this.mangle(m.name,m.params.length)+'('+mps.join(', ')+') {\n'+b+'\n  }');
    }
    L.push('}');
    this.static=true;this.async=false;this.scopes=[new Map()];
    d.consts.forEach((c,i)=>{L.push(ci.name+'.'+c.name+' = new '+ci.name+'("'+c.name+'", '+i+(c.args.length?', '+c.args.map(a=>this.ex(a).c).join(', '):'')+');');});
    L.push(ci.name+'.$values = ['+d.consts.map(c=>ci.name+'.'+c.name).join(', ')+'];');
    const si=[];
    for(const m of d.members){
      if(m.k==='field'&&m.static)for(const dc of m.decls){if(dc.init)si.push(ci.name+'.'+dc.name+' = '+this.initExpr(dc.init,{name:m.type.name,dims:m.type.dims+dc.dims}).c+';');}
      else if(m.k==='init'&&m.static)si.push(this.stmt(m.body));
    }
    if(si.length)L.push(ci.name+'.$clinit = function() {\n'+si.join('\n')+'\n};');
    return L.join('\n');
  }
  initExpr(init,type){
    if(init.k==='arrinit')return this.arrInit(init,type);
    return this.ex(init);
  }
  arrInit(init,type){
    const et=type&&type.dims>0?{name:type.name,dims:type.dims-1}:null;
    return {c:'['+init.elems.map(e=>e.k==='arrinit'?this.arrInit(e,et).c:this.ex(e).c).join(', ')+']',t:type?this.ts(type):null};
  }

  /* ---- statements ---- */
  block(b){this.push();const s=b.body.map(x=>this.stmt(x)).join('\n');this.pop();return '{\n'+s+'\n}';}
  sub(s){return s.k==='block'?this.block(s):'{\n'+this.stmt(s)+'\n}';}
  stmt(s){
    switch(s.k){
      case 'block':return this.block(s);
      case 'empty':return ';';
      case 'local':return this.local(s)+';';
      case 'expr':return this.ex(s.e).c+';';
      case 'if':{this.push();const c=this.ex(s.c).c;this.pop();return 'if ('+c+') '+this.sub(s.a)+(s.b?' else '+(s.b.k==='if'?this.stmt(s.b):this.sub(s.b)):'');}
      case 'while':return 'while ('+this.ex(s.c).c+') '+this.sub(s.body);
      case 'dowhile':return 'do '+this.sub(s.body)+' while ('+this.ex(s.c).c+');';
      case 'for':{
        this.push();
        let init='';
        if(s.init){init=s.init.k==='local'?this.local(s.init):s.init.es.map(e=>this.ex(e).c).join(', ');}
        const c=s.c?this.ex(s.c).c:'';
        const u=s.upd.map(e=>this.ex(e).c).join(', ');
        const body=this.sub(s.body);this.pop();
        return 'for ('+init+'; '+c+'; '+u+') '+body;
      }
      case 'foreach':{
        this.push();const it=this.ex(s.iter);
        this.declare(s.name,this.ts(s.type));
        const body=this.sub(s.body);this.pop();
        return 'for (let '+this.safe(s.name)+' of '+it.c+') '+body;
      }
      case 'return':return 'return'+(s.e?' '+this.ex(s.e).c:'')+';';
      case 'break':return 'break'+(s.l?' '+s.l:'')+';';
      case 'continue':return 'continue'+(s.l?' '+s.l:'')+';';
      case 'throw':return 'throw '+this.ex(s.e).c+';';
      case 'label':return s.name+': '+this.stmt(s.body);
      case 'try':{
        let o='try '+this.block(s.body);
        for(const c of s.catches){this.push();this.declare(c.name,'Exception');o+=' catch ('+this.safe(c.name)+') '+this.block(c.body);this.pop();}
        if(!s.catches.length&&!s.fin)o+=' finally {}';
        if(s.fin)o+=' finally '+this.block(s.fin);
        return o;
      }
      case 'switch':return this.switchStmt(s);
    }
    throw new JavaError('unsupported statement '+s.k);
  }
  local(s){
    const parts=[];
    for(const dc of s.decls){
      let t={name:s.type.name,dims:s.type.dims+dc.dims};
      let init=null;
      if(dc.init){init=this.initExpr(dc.init,t);}
      if(s.type.name==='var'&&init)t=init.t?{name:init.t,dims:0}:{name:'Object',dims:0};
      this.declare(dc.name,this.ts(t));
      parts.push(this.safe(dc.name)+(init?' = '+init.c:''));
    }
    return 'let '+parts.join(', ');
  }
  switchStmt(s){
    const e=this.ex(s.e);
    let o='switch ('+e.c+') {\n';
    this.push();
    for(const c of s.cases){
      for(const lb of c.labels)o+=(lb===null?'default:':'case '+this.caseLabel(lb,e.t)+':')+' ';
      o+='{\n';
      this.push();
      o+=c.body.map(b=>this.stmt(b)).join('\n');
      this.pop();
      if(c.arrow)o+='\nbreak;';
      o+='\n}\n';
    }
    this.pop();
    return o+'}';
  }
  caseLabel(n,swType){
    if(n.k==='name'){
      if(this.lookupLocal(n.n)===undefined&&!this.findField(n.n)){
        if(swType&&this.classes.has(swType)&&this.classes.get(swType).isEnum)return swType+'.'+n.n;
        const en=this.enumConsts.get(n.n);
        if(en)return en[0]+'.'+n.n;
      }
    }
    return this.ex(n).c;
  }

  /* ---- expressions ---- */
  promote(a,b){
    if(a==='String'||b==='String')return null;
    if(a==='double'||b==='double'||a==='float'||b==='float')return 'double';
    if(a==='long'||b==='long')return INTEGRAL.has(a)&&INTEGRAL.has(b)?'long':null;
    if(INTEGRAL.has(a)&&INTEGRAL.has(b))return 'int';
    return null;
  }
  ex(n){
    switch(n.k){
      case 'num':return {c:n.v,t:n.nt==='float'?'double':n.nt};
      case 'str':return {c:JSON.stringify(n.v),t:'String'};
      case 'chr':return {c:JSON.stringify(n.v),t:'char'};
      case 'bool':return {c:n.v,t:'boolean'};
      case 'null':return {c:'null',t:null};
      case 'this':return {c:'this',t:this.cls?this.cls.name:null};
      case 'super':return {c:'super',t:null};
      case 'paren':{const e=this.ex(n.e);return {c:'('+e.c+')',t:e.t};}
      case 'name':return this.name(n);
      case 'field':return this.field(n);
      case 'index':{const t=this.ex(n.target),i=this.ex(n.idx);return {c:t.c+'['+i.c+']',t:t.t&&t.t.endsWith('[]')?t.t.slice(0,-2):null};}
      case 'unary':{const e=this.ex(n.e);return {c:(n.op==='-'&&/^-/.test(e.c)?'-('+e.c+')':n.op+e.c),t:n.op==='!'?'boolean':e.t};}
      case 'preinc':{const e=this.ex(n.e);return {c:n.op+e.c,t:e.t};}
      case 'postinc':{const e=this.ex(n.e);return {c:e.c+n.op,t:e.t};}
      case 'cond':{const c=this.ex(n.c),a=this.ex(n.a),b=this.ex(n.b);return {c:'('+c.c+' ? '+a.c+' : '+b.c+')',t:a.t&&a.t===b.t?a.t:this.promote(a.t,b.t)};}
      case 'bin':return this.bin(n);
      case 'assign':return this.assign(n);
      case 'cast':return this.cast(n);
      case 'instanceof':{
        const e=this.ex(n.e),tn=n.type.name;
        if(this.classes.has(tn))return {c:'('+e.c+' instanceof '+tn+')',t:'boolean'};
        return {c:'$instanceof('+e.c+', '+JSON.stringify(tn)+')',t:'boolean'};
      }
      case 'call':return this.call(n);
      case 'new':return this.newObj(n);
      case 'newarr':return this.newArr(n);
      case 'arrinit':return this.arrInit(n,null);
      case 'classlit':return {c:'({__class: '+JSON.stringify(n.e.n||'Object')+'})',t:null};
      case 'lambda':return this.lambda(n);
      case 'mref':{
        const t=this.ex(n.target);
        if(n.name==='new')return {c:'((...$a) => new '+t.c+'(...$a))',t:null};
        return {c:'((...$a) => '+t.c+'.'+(this.mnames.has(n.name)?this.mangle(n.name,(this.arities.get(n.name)||new Set([0])).values().next().value):n.name)+'(...$a))',t:null};
      }
      case 'thiscall':case 'supercall':this.err('constructor calls are only allowed as the first statement of a constructor');
    }
    throw new JavaError('unsupported expression '+n.k);
  }
  name(n){
    const nm=n.n,loc=this.lookupLocal(nm);
    if(loc!==undefined)return {c:this.safe(nm),t:loc};
    const f=this.findField(nm);
    if(f){
      if(f.f.static||f.ci.kind==='interface')return {c:f.ci.name+'.'+nm,t:f.f.type};
      return {c:'this.'+nm,t:f.f.type};
    }
    if(SDK_FIELDS.has(nm))return {c:'this.'+nm,t:nm==='time'?'double':null};
    if(this.classes.has(nm))return {c:nm,t:null,cls:nm};
    return {c:nm,t:null,cls:/^[A-Z]/.test(nm)?nm:undefined};
  }
  qual(n){
    if(n.k==='name')return [n.n];
    if(n.k==='field'){const q=this.qual(n.target);return q?q.concat([n.name]):null;}
    return null;
  }
  field(n){
    const q=this.qual(n);
    if(q&&q.length>1&&/^[A-Z]/.test(n.name)&&q.slice(0,-1).every(x=>/^[a-z][a-z0-9_]*$/.test(x))&&this.lookupLocal(q[0])===undefined&&!this.findField(q[0])&&/^(java|javax|com|org|android|kotlin)$/.test(q[0]))return this.name({k:'name',n:n.name});
    const tg=n.target;
    const t=this.ex(tg);
    if(t.cls&&this.classes.has(t.cls)){
      const ci=this.classes.get(t.cls);
      if(this.classes.has(n.name))return {c:n.name,t:null,cls:n.name};
      for(const c of this.chain(ci))if(c.fields.has(n.name))return {c:c.name+'.'+n.name,t:c.fields.get(n.name).type};
      return {c:t.c+'.'+n.name,t:null};
    }
    if(n.name==='length'&&(t.t&&t.t.endsWith('[]')||!t.t))return {c:t.c+'.length',t:'int'};
    if(t.t&&this.classes.has(t.t)){
      for(const c of this.chain(this.classes.get(t.t)))if(c.fields.has(n.name))return {c:t.c+'.'+n.name,t:c.fields.get(n.name).type};
    }
    return {c:t.c+'.'+n.name,t:null,cls:t.cls&&/^[A-Z]/.test(n.name)?n.name:undefined};
  }
  bin(n){
    let l=this.ex(n.l),r=this.ex(n.r);const op=n.op;
    if(l.t!=='String'&&r.t!=='String'&&(l.t==='char'||r.t==='char')&&op!=='&&'&&op!=='||'){
      const cc=e=>e.t==='char'?{c:e.c+'.charCodeAt(0)',t:'int'}:e;
      l=cc(l);r=cc(r);
    }
    switch(op){
      case '/':
        if(INTEGRAL.has(l.t)&&INTEGRAL.has(r.t))return {c:'Math.trunc('+l.c+' / '+r.c+')',t:this.promote(l.t,r.t)};
        return {c:'('+l.c+' / '+r.c+')',t:this.promote(l.t,r.t)};
      case '+':
        if(l.t==='String'||r.t==='String')return {c:'('+l.c+' + '+r.c+')',t:'String'};
        return {c:'('+l.c+' + '+r.c+')',t:this.promote(l.t,r.t)};
      case '-':case '*':case '%':return {c:'('+l.c+' '+op+' '+r.c+')',t:this.promote(l.t,r.t)};
      case '==':return {c:'('+l.c+' === '+r.c+')',t:'boolean'};
      case '!=':return {c:'('+l.c+' !== '+r.c+')',t:'boolean'};
      case '<':case '>':case '<=':case '>=':case '&&':case '||':return {c:'('+l.c+' '+op+' '+r.c+')',t:'boolean'};
      case '<<':if(l.t==='long')return {c:'('+l.c+' * Math.pow(2, '+r.c+'))',t:'long'};
      default:return {c:'('+l.c+' '+op+' '+r.c+')',t:l.t==='boolean'?'boolean':this.promote(l.t,r.t)};
    }
  }
  assign(n){
    const l=this.ex(n.l);
    const r=n.r.k==='arrinit'?this.arrInit(n.r,l.t&&l.t.endsWith('[]')?{name:l.t.replace(/\[\]/g,''),dims:(l.t.match(/\[\]/g)||[]).length}:null):this.ex(n.r);
    if(n.op==='/='&&INTEGRAL.has(l.t)&&INTEGRAL.has(r.t))return {c:'('+l.c+' = Math.trunc('+l.c+' / '+r.c+'))',t:l.t};
    return {c:'('+l.c+' '+n.op+' '+r.c+')',t:l.t};
  }
  cast(n){
    const e=this.ex(n.e),tn=n.type.name;
    if(n.type.dims)return {c:e.c,t:this.ts(n.type)};
    const ec=e.t==='char'?e.c+'.charCodeAt(0)':e.c;
    if(INTEGRAL.has(tn))return {c:'Math.trunc('+ec+')',t:tn};
    if(tn==='double'||tn==='float')return {c:'('+ec+')',t:'double'};
    if(tn==='char')return {c:'$char('+e.c+')',t:'char'};
    return {c:'('+e.c+')',t:tn};
  }
  lambda(n){
    const saveAsync=this.async;this.async=false;this.push();
    n.params.forEach(p=>this.declare(p,null));
    const ps=n.params.map(p=>this.safe(p)).join(', ');
    let body;
    if(n.body.k==='block')body=this.block(n.body);else body=this.ex(n.body).c;
    this.pop();this.async=saveAsync;
    return {c:'(('+ps+') => '+(n.body.k==='block'?body:'('+body+')')+')',t:null};
  }
  newObj(n){
    let tn=n.type;const args=n.args.map(a=>this.ex(a).c).join(', ');
    if(tn.includes('.')){const parts=tn.split('.');if(this.classes.has(parts[0])||this.classes.has(parts[parts.length-1])||/^[a-z]/.test(parts[0]))tn=parts[parts.length-1];}
    return {c:'new '+tn+'('+args+')',t:tn.split('.').pop()};
  }
  newArr(n){
    const dims=n.dimsExprs.map(d=>this.ex(d).c);
    const total=dims.length+n.extra;
    if(n.init)return this.arrInit(n.init,{name:n.elem,dims:total});
    const prim=PRIMS.has(n.elem);
    const dv=n.extra>0?'null':(prim?this.defaultFor({name:n.elem,dims:0}):'null');
    return {c:'$newArr(['+dims.join(', ')+'], '+dv+')',t:n.elem+'[]'.repeat(total)};
  }
  call(n){
    const args=n.args.map(a=>this.ex(a));
    const argc=args.map(a=>a.c).join(', ');
    const nm=n.name;
    // unqualified
    if(!n.target){
      const found=this.findMethods(nm);
      const aw=(this.async&&this.asyncNames.has(nm))?'await ':'';
      if(found){
        const mname=this.mangle(nm,args.length);
        const mm=found.m.find(x=>x.params.length===args.length)||found.m[0];
        const isStatic=mm.static;
        const recv=isStatic||this.static?found.ci.name:'this';
        if(!isStatic&&this.static)this.err("instance method "+nm+"() called from a static context",n.line);
        if(found.outer&&!isStatic)this.err("non-static inner classes calling outer-class methods are not supported ("+nm+")",n.line);
        return {c:aw+recv+'.'+mname+'('+argc+')',t:mm.ret==='void'?null:mm.ret};
      }
      if(SDK_METHODS.has(nm)){
        const gate={opModeIsActive:'$active',isStopRequested:'$stopped',opModeInInit:'$init'}[nm];
        if(gate&&this.async)return {c:'(await this.'+gate+'())',t:'boolean'};
        const need=BLOCKING.has(nm)&&this.async;
        return {c:(need?'await ':'')+'this.'+nm+'('+argc+')',t:nm==='getRuntime'?'double':(nm==='opModeIsActive'||nm==='isStopRequested'||nm==='opModeInInit')?'boolean':null};
      }
      return {c:'(this.'+nm+' ? this.'+nm+'('+argc+') : $sm.'+nm+'('+argc+'))',t:null};
    }
    // qualified
    const tg=n.target;
    if(tg.k==='super'){
      const found=this.findMethods(nm,this.cls.sup?this.classes.get(this.cls.sup):null);
      const aw=this.async&&found&&this.asyncNames.has(nm)?'await ':'';
      return {c:aw+'super.'+(found?this.mangle(nm,args.length):nm)+'('+argc+')',t:null};
    }
    const t=this.ex(tg);
    const tc=t.c;
    if(nm==='equals'&&args.length===1)return {c:'$eq('+tc+', '+argc+')',t:'boolean'};
    if(nm==='length'&&args.length===0&&(t.t==='String'||!t.t))return {c:tc+'.length',t:'int'};
    if(nm==='toString'&&args.length===0)return {c:'$str('+tc+')',t:'String'};
    if(!this.mnames.has(nm)&&t.cls===undefined&&this.async){
      if(BLOCKING.has(nm))return {c:'await '+tc+'.'+nm+'('+argc+')',t:null};
      const g={opModeIsActive:'$active',isStopRequested:'$stopped',opModeInInit:'$init'}[nm];
      if(g)return {c:'(await '+tc+'.'+g+'())',t:'boolean'};
    }
    if(nm==='sleep'&&t.cls==='Thread')return {c:(this.async?'await ':'')+'Thread.sleep('+argc+')',t:null};
    let rt=null;
    const clsName=t.cls||t.t;
    if(clsName&&this.classes.has(clsName)){
      const found=this.findMethods(nm,this.classes.get(clsName));
      if(found){
        const mm=found.m.find(x=>x.params.length===args.length)||found.m[0];
        rt=mm.ret==='void'?null:mm.ret;
        const mname=this.mangle(nm,args.length);
        return {c:(this.async&&this.asyncNames.has(nm)?'await ':'')+tc+'.'+mname+'('+argc+')',t:rt};
      }
    }
    if(this.mnames.has(nm)){
      // method name defined by the user somewhere: may be a user object of unknown static type
      return {c:(this.async&&this.asyncNames.has(nm)?'await ':'')+tc+'.'+this.mangle(nm,args.length)+'('+argc+')',t:null};
    }
    // well-known return types
    if(t.cls==='Math'){
      if(['sqrt','pow','sin','cos','tan','atan','atan2','asin','acos','exp','log','log10','hypot','floor','ceil','toRadians','toDegrees','random','signum','cbrt'].includes(nm))rt='double';
      else if(nm==='abs'||nm==='min'||nm==='max')rt=args.length&&args.every(a=>a.t===args[0].t)?args[0].t:this.promote(args[0].t,(args[1]||{}).t);
      else if(nm==='round')rt='long';
    }else if(t.cls==='Integer'&&(nm==='parseInt'||nm==='valueOf'))rt='int';
    else if(t.cls==='Double'&&(nm==='parseDouble'||nm==='valueOf'))rt='double';
    else if(nm==='size'&&args.length===0)rt='int';
    else if(nm==='indexOf'||nm==='ordinal'||nm==='getCount')rt='int';
    else if(nm==='getX'||nm==='getY'||nm==='getHeading')rt='double';
    return {c:tc+'.'+nm+'('+argc+')',t:rt};
  }
}

function compile(src,pick){
  const toks=tokenize(src);
  const types=new Parser(toks).parseUnit();
  const gen=new Gen(types);
  const flat=gen.order;
  const isOp=(ci,b)=>{for(let c=ci;c;c=c.sup?gen.classes.get(c.sup):null){if(c.sup===b)return true;}return false;};
  const cands=flat.filter(ci=>ci.kind==='class'&&!ci.decl.mods.abstract&&(isOp(ci,'LinearOpMode')||isOp(ci,'OpMode')));
  if(!cands.length){
    const missing=flat.find(ci=>ci.sup&&!gen.classes.has(ci.sup)&&!KNOWN_BASES.has(ci.sup)&&ci.decl.members.some(m=>m.k==='method'&&m.name==='runOpMode'));
    if(missing)throw new JavaError('class '+missing.name+' extends '+missing.sup+', but '+missing.sup+' is not in the pasted code. Paste the file that defines '+missing.sup+' too (all classes together).');
    throw new JavaError('no OpMode found: a concrete class must extend LinearOpMode or OpMode');
  }
  const info=cands.map(ci=>{
    const ann=ci.decl.mods.annotations.find(a=>/^(Autonomous|TeleOp)$/.test(a));
    return {cls:ci.name,name:ci.decl.mods.opName||ci.name,type:ann||''};
  });
  let entry=pick?cands.find(c=>c.name===pick):null;
  if(!entry)entry=cands.find(ci=>ci.decl.mods.annotations.some(a=>/Autonomous|TeleOp/.test(a)))||cands[0];
  const kind=isOp(entry,'LinearOpMode')?'linear':'iterative';
  const js=gen.generate()+'\nreturn {cls: '+entry.name+'};';
  return {js,kind,className:entry.name,opmodes:info};
}

/* ================= runtime shims ================= */
function jformat(f){
  const args=Array.prototype.slice.call(arguments,1);let ai=0;
  return String(f).replace(/%(\d+\$)?([-#+ 0,(]*)(\d+)?(?:\.(\d+))?([a-zA-Z%])/g,function(m,idx,flags,w,prec,conv){
    if(conv==='%')return '%';if(conv==='n')return '\n';
    const v=args[idx?parseInt(idx)-1:ai++];let s;
    switch(conv){
      case 'd':s=String(Math.trunc(+v));break;
      case 'f':s=(+v).toFixed(prec===undefined?6:+prec);break;
      case 'e':case 'E':s=(+v).toExponential(prec===undefined?6:+prec).replace(/e([+-])(\d)$/,'e$10$2');if(conv==='E')s=s.toUpperCase();break;
      case 'x':s=(Math.trunc(+v)>>>0).toString(16);break;
      case 'X':s=(Math.trunc(+v)>>>0).toString(16).toUpperCase();break;
      case 'b':case 'B':s=String(!!v);break;
      case 'c':s=typeof v==='number'?String.fromCharCode(v):String(v);break;
      case 's':case 'S':s=v===null||v===undefined?'null':String(v);if(prec!==undefined)s=s.slice(0,+prec);if(conv==='S')s=s.toUpperCase();break;
      default:s=String(v);
    }
    if(flags.includes(',')&&(conv==='d'||conv==='f')){const parts=s.split('.');parts[0]=parts[0].replace(/\B(?=(\d{3})+(?!\d))/g,',');s=parts.join('.');}
    if(flags.includes('+')&&(conv==='d'||conv==='f')&&+v>=0)s='+'+s;
    if(w){const W=+w;if(s.length<W){if(flags.includes('-'))s=s+' '.repeat(W-s.length);else if(flags.includes('0')&&conv!=='s')s=(s[0]==='-'||s[0]==='+'?s[0]:'')+'0'.repeat(W-s.length)+(s[0]==='-'||s[0]==='+'?s.slice(1):s);else s=' '.repeat(W-s.length)+s;}}
    return s;
  });
}

function cfgStub(name){
  // universal chainable stub for configuration builders (Pedro constants, IMU parameters, orientation enums ...)
  const f=function(){return p;};
  const p=new Proxy(f,{
    get(t,k){if(k==='then'||typeof k==='symbol')return undefined;if(k==='toString')return ()=>name;return p;},
    apply(){return p;},construct(){return p;},set(){return true;}
  });
  return p;
}
function strictObj(obj,label){
  return new Proxy(obj,{get(t,k,r){
    if(k in t||typeof k==='symbol'||k==='then'||k==='toJSON'||k==='$$typeof')return Reflect.get(t,k,r);
    throw new Error(label+'.'+String(k)+'() is not supported by the simulator yet');
  }});
}

function make(api,ext){
  ext=ext||{};
  const warned={};
  const warn=(key,msg)=>{if(!warned[key]){warned[key]=1;(ext.warn||api.print)(msg);}};
  const G={};
  // ---- patches ----
  if(!Error.prototype.getMessage){Error.prototype.getMessage=function(){return this.message;};Error.prototype.printStackTrace=function(){api.print(String(this));};}
  const SP=String.prototype;
  if(!SP.isEmpty){SP.isEmpty=function(){return this.length===0;};SP.contains=function(s){return this.includes(s);};SP.equalsIgnoreCase=function(s){return s!=null&&this.toLowerCase()===String(s).toLowerCase();};SP.compareTo=function(s){return this<s?-1:this>s?1:0;};SP.toCharArray=function(){return this.split('');};SP.charAt=SP.charAt;}
  if(!Math.signum){Math.signum=Math.sign;Math.floorMod=(a,b)=>((a%b)+b)%b;Math.floorDiv=(a,b)=>Math.floor(a/b);Math.toIntExact=a=>a|0;Math.rint=a=>{const r=Math.round(a);return (Math.abs(a%1)===0.5&&r%2!==0)?r-1:r;};}
  // ---- core ----
  G.Math=Math;
  G.$eq=(a,b)=>a===b||(a!=null&&b!=null&&typeof a==='object'&&typeof a.$equals==='function'&&a.$equals(b));
  G.$str=x=>x===null||x===undefined?'null':String(x);
  G.$char=x=>typeof x==='number'?String.fromCharCode(x):x;
  G.$instanceof=(x,n)=>{
    if(x===null||x===undefined)return false;
    switch(n){case 'String':return typeof x==='string';case 'Integer':case 'Double':case 'Long':case 'Number':return typeof x==='number';case 'Boolean':return typeof x==='boolean';case 'Object':return true;}
    const C=G[n];return typeof C==='function'?x instanceof C:false;
  };
  G.$newArr=function mk(dims,dv){
    if(dims.length===0)return dv;
    const n=dims[0];const a=new Array(n);
    for(let i=0;i<n;i++)a[i]=dims.length>1?mk(dims.slice(1),dv):dv;
    return a;
  };
  G.String={format:jformat,valueOf:x=>String(x),join:(sep,...p)=>(p.length===1&&p[0]&&p[0].a?p[0].a:p.length===1&&Array.isArray(p[0])?p[0]:p).join(sep),copyValueOf:x=>x.join?x.join(''):String(x)};
  const num=(x,n)=>{const v=Number(String(x).trim());if(String(x).trim()===''||Number.isNaN(v)){const e=new G.NumberFormatException('For input string: "'+x+'"');throw e;}return v;};
  G.Integer={MAX_VALUE:2147483647,MIN_VALUE:-2147483648,parseInt:s=>{const v=num(s);if(!Number.isInteger(v))throw new G.NumberFormatException('For input string: "'+s+'"');return v;},valueOf:x=>typeof x==='string'?G.Integer.parseInt(x):x,toString:x=>String(x),compare:(a,b)=>a<b?-1:a>b?1:0,sum:(a,b)=>a+b,max:Math.max,min:Math.min,toBinaryString:x=>(x>>>0).toString(2),toHexString:x=>(x>>>0).toString(16),signum:Math.sign};
  G.Long={MAX_VALUE:Number.MAX_SAFE_INTEGER,MIN_VALUE:Number.MIN_SAFE_INTEGER,parseLong:s=>num(s),valueOf:x=>typeof x==='string'?num(x):x,toString:x=>String(x),compare:G.Integer.compare};
  G.Double={MAX_VALUE:Number.MAX_VALUE,MIN_VALUE:Number.MIN_VALUE,POSITIVE_INFINITY:Infinity,NEGATIVE_INFINITY:-Infinity,NaN:NaN,parseDouble:s=>num(s),valueOf:x=>typeof x==='string'?num(x):x,toString:x=>String(x),compare:G.Integer.compare,isNaN:x=>Number.isNaN(x),isInfinite:x=>!Number.isFinite(x)&&!Number.isNaN(x),sum:(a,b)=>a+b,max:Math.max,min:Math.min};
  G.Float=G.Double;G.Short=G.Integer;G.Byte=G.Integer;
  G.Boolean={parseBoolean:s=>String(s).toLowerCase()==='true',valueOf:x=>typeof x==='string'?x.toLowerCase()==='true':!!x,toString:x=>String(x),TRUE:true,FALSE:false};
  G.Character={isDigit:c=>/[0-9]/.test(c),isLetter:c=>/[A-Za-z]/.test(c),isUpperCase:c=>/[A-Z]/.test(c),isLowerCase:c=>/[a-z]/.test(c),toUpperCase:c=>String(c).toUpperCase(),toLowerCase:c=>String(c).toLowerCase(),isWhitespace:c=>/\s/.test(c),valueOf:c=>c};
  const simNow=()=>(ext.simTime?ext.simTime():0);
  G.System={out:{println:x=>api.print(x===undefined?'':G.$str(x)),print:x=>api.print(G.$str(x)),printf:(f,...a)=>api.print(jformat(f,...a))},err:{println:x=>api.print(G.$str(x)),print:x=>api.print(G.$str(x))},currentTimeMillis:()=>Math.round(1.7e12+simNow()*1000),nanoTime:()=>Math.round(simNow()*1e9),exit:()=>{},lineSeparator:()=>'\n'};
  G.Thread={sleep:ms=>api.sleep(ms),currentThread:()=>({interrupt(){},isInterrupted:()=>api.isStopRequested(),getName:()=>'main'})};
  G.Objects={equals:(a,b)=>G.$eq(a,b),requireNonNull:(x,m)=>{if(x==null)throw new G.NullPointerException(m||'null');return x;},isNull:x=>x==null,nonNull:x=>x!=null,hash:(...a)=>a.length,toString:x=>G.$str(x)};
  // exceptions
  const mkEx=(name,base)=>{const C=class extends (base||Error){constructor(m,cause){super(m);this.name=name;if(cause)this.cause=cause;}};Object.defineProperty(C,'name',{value:name});G[name]=C;return C;};
  mkEx('Throwable');mkEx('Exception',G.Throwable);mkEx('RuntimeException',G.Exception);
  ['IllegalArgumentException','IllegalStateException','NullPointerException','ArithmeticException','IndexOutOfBoundsException','UnsupportedOperationException','ClassCastException','ConcurrentModificationException'].forEach(n=>mkEx(n,G.RuntimeException));
  mkEx('ArrayIndexOutOfBoundsException',G.IndexOutOfBoundsException);mkEx('NumberFormatException',G.IllegalArgumentException);
  mkEx('InterruptedException',G.Exception);mkEx('IOException',G.Exception);mkEx('RobotCoreException',G.Exception);mkEx('TimeoutException',G.Exception);
  // collections
  class ArrayList{
    constructor(x){this.a=[];if(Array.isArray(x))this.a=x.slice();else if(x&&x.a)this.a=x.a.slice();}
    [Symbol.iterator](){return this.a[Symbol.iterator]();}
    add(i,x){if(arguments.length===2){this.a.splice(i,0,x);}else this.a.push(i);return true;}
    addAll(c){for(const x of (c.a||c))this.a.push(x);return true;}
    get(i){if(i<0||i>=this.a.length)throw new G.IndexOutOfBoundsException('Index '+i+' out of bounds for length '+this.a.length);return this.a[i];}
    set(i,x){const o=this.a[i];this.a[i]=x;return o;}
    size(){return this.a.length;}isEmpty(){return this.a.length===0;}clear(){this.a.length=0;}
    remove(x){if(typeof x==='number'&&Number.isInteger(x)){return this.a.splice(x,1)[0];}const i=this.a.findIndex(y=>G.$eq(x,y));if(i>=0){this.a.splice(i,1);return true;}return false;}
    contains(x){return this.a.some(y=>G.$eq(x,y));}indexOf(x){return this.a.findIndex(y=>G.$eq(x,y));}
    toArray(){return this.a.slice();}forEach(f){this.a.forEach(x=>f(x));}
    iterator(){let i=0;const a=this.a;return {hasNext:()=>i<a.length,next:()=>a[i++]};}
    // deque-style helpers
    push(x){this.a.push(x);}pop(){return this.a.pop();}peek(){return this.a[this.a.length-1];}poll(){return this.a.shift();}offer(x){this.a.push(x);return true;}
    getFirst(){return this.a[0];}getLast(){return this.a[this.a.length-1];}removeFirst(){return this.a.shift();}removeLast(){return this.a.pop();}addFirst(x){this.a.unshift(x);}addLast(x){this.a.push(x);}
    subList(a,b){return new ArrayList(this.a.slice(a,b));}toString(){return '['+this.a.join(', ')+']';}
  }
  G.ArrayList=ArrayList;G.LinkedList=ArrayList;G.Stack=ArrayList;G.ArrayDeque=ArrayList;G.Vector=ArrayList;
  G.List={of:(...a)=>new ArrayList(a),copyOf:c=>new ArrayList(c)};
  G.Arrays={asList:(...a)=>new ArrayList(a.length===1&&Array.isArray(a[0])?a[0]:a),fill:(a,v)=>{a.fill(v);},toString:a=>'['+a.join(', ')+']',copyOf:(a,n)=>{const r=a.slice(0,n);while(r.length<n)r.push(typeof a[0]==='number'?0:null);return r;},copyOfRange:(a,i,j)=>a.slice(i,j),sort:(a,f)=>{a.sort(f||((x,y)=>x<y?-1:x>y?1:0));},equals:(a,b)=>a.length===b.length&&a.every((x,i)=>x===b[i]),stream:a=>({max:()=>({getAsDouble:()=>Math.max(...a)}),sum:()=>a.reduce((x,y)=>x+y,0)})};
  G.Collections={sort:(l,f)=>{l.a.sort(f||((x,y)=>x<y?-1:x>y?1:0));},reverse:l=>{l.a.reverse();},max:l=>l.a.reduce((x,y)=>x>y?x:y),min:l=>l.a.reduce((x,y)=>x<y?x:y),emptyList:()=>new ArrayList(),unmodifiableList:l=>l};
  class HashMap{
    constructor(){this.m=new Map();}
    put(k,v){const o=this.m.get(k);this.m.set(k,v);return o===undefined?null:o;}
    get(k){const v=this.m.get(k);return v===undefined?null:v;}getOrDefault(k,d){return this.m.has(k)?this.m.get(k):d;}
    containsKey(k){return this.m.has(k);}containsValue(v){return [...this.m.values()].includes(v);}
    remove(k){const v=this.m.get(k);this.m.delete(k);return v===undefined?null:v;}
    size(){return this.m.size;}isEmpty(){return this.m.size===0;}clear(){this.m.clear();}
    keySet(){return new ArrayList([...this.m.keys()]);}values(){return new ArrayList([...this.m.values()]);}
    entrySet(){return new ArrayList([...this.m.entries()].map(([k,v])=>({getKey:()=>k,getValue:()=>v})));}
    putIfAbsent(k,v){if(!this.m.has(k))this.m.set(k,v);return this.get(k);}
    forEach(f){this.m.forEach((v,k)=>f(k,v));}
  }
  G.HashMap=HashMap;G.LinkedHashMap=HashMap;G.TreeMap=HashMap;G.Map={};
  class HashSet{
    constructor(c){this.s=new Set(c?(c.a||c):[]);}
    [Symbol.iterator](){return this.s[Symbol.iterator]();}
    add(x){const h=this.s.has(x);this.s.add(x);return !h;}remove(x){return this.s.delete(x);}contains(x){return this.s.has(x);}
    size(){return this.s.size;}isEmpty(){return this.s.size===0;}clear(){this.s.clear();}
  }
  G.HashSet=HashSet;G.LinkedHashSet=HashSet;G.TreeSet=HashSet;
  G.Random=class{constructor(){}nextDouble(){return Math.random();}nextInt(n){return n===undefined?Math.floor(Math.random()*4294967296)-2147483648:Math.floor(Math.random()*n);}nextBoolean(){return Math.random()<0.5;}nextGaussian(){let u=0;for(let i=0;i<6;i++)u+=Math.random();return (u-3)/0.7071;}nextFloat(){return Math.random();}};
  // ---- FTC SDK ----
  G.Range={clip:(v,a,b)=>Math.max(a,Math.min(b,v)),scale:(n,a,b,c,d)=>(n-a)/(b-a)*(d-c)+c};
  G.ElapsedTime=class{constructor(){this.t0=simNow();}reset(){this.t0=simNow();}seconds(){return simNow()-this.t0;}milliseconds(){return (simNow()-this.t0)*1000;}time(){return simNow()-this.t0;}startTime(){return this.t0;}toString(){return this.seconds().toFixed(3)+' s';}};
  G.ElapsedTime.Resolution={SECONDS:'S',MILLISECONDS:'MS'};
  const enumObj=(...n)=>{const o={};n.forEach(k=>o[k]=k);return o;};
  G.DcMotor={RunMode:enumObj('RUN_WITHOUT_ENCODER','RUN_USING_ENCODER','RUN_TO_POSITION','STOP_AND_RESET_ENCODER','RUN_WITHOUT_ENCODERS'),ZeroPowerBehavior:enumObj('BRAKE','FLOAT','UNKNOWN'),Direction:enumObj('FORWARD','REVERSE')};
  G.DcMotorEx=G.DcMotor;G.DcMotorSimple=G.DcMotor;
  G.Servo={Direction:enumObj('FORWARD','REVERSE'),MIN_POSITION:0,MAX_POSITION:1};G.CRServo=G.Servo;
  G.AngleUnit={DEGREES:'DEG',RADIANS:'RAD',normalizeDegrees:a=>{a%=360;if(a>180)a-=360;if(a<=-180)a+=360;return a;},normalizeRadians:a=>Math.atan2(Math.sin(a),Math.cos(a))};
  G.DistanceUnit={MM:'MM',CM:'CM',METER:'M',INCH:'IN'};G.CurrentUnit={AMPS:'A',MILLIAMPS:'mA'};G.TimeUnit={SECONDS:'S',MILLISECONDS:'MS'};
  G.RevHubOrientationOnRobot=cfgStub('RevHubOrientationOnRobot');
  class IMU{
    constructor(d){this.d=d;}
    initialize(){return true;}resetYaw(){this.d.resetYaw();}
    getRobotYawPitchRollAngles(){const y=this.d.getYaw();const cv=(deg,u)=>u==='RAD'?deg*Math.PI/180:deg;return {getYaw:u=>cv(y,u),getPitch:u=>0,getRoll:u=>0};}
    getRobotOrientation(){return {firstAngle:this.d.getYaw()};}
    getAngularVelocity(){return {zRotationRate:0,xRotationRate:0,yRotationRate:0};}
  }
  IMU.Parameters=cfgStub('IMU.Parameters');G.IMU=IMU;
  class Telem{
    constructor(t){this.t=t;}
    addData(k,v,...a){
      if(a.length||(typeof v==='string'&&arguments.length>2)){this.t.addData(k,jformat(v,...a));}
      else{if(typeof v==='function')v=v();this.t.addData(k,v);}
      return {setRetained(){return this;},setValue(){return this;}};
    }
    addLine(s){this.t.addLine(s);return {addData:(k,v)=>{this.t.addData(k,v);}};}
    update(){this.t.update();return true;}clear(){this.t.clear();}clearAll(){this.t.clear();}
    speak(){}setAutoClear(){}setDisplayFormat(){}setCaptionValueSeparator(){}setItemSeparator(){}setMsTransmissionInterval(){}
    log(){return {add(){},clear(){},setCapacity(){}};}
    get _p(){return this.t._p;}
  }
  const tel=new Telem(api.telemetry);
  G.MultipleTelemetry=function(a){return tel;};
  G.FtcDashboard={getInstance:()=>({getTelemetry:()=>tel,sendTelemetryPacket(){},startCameraStream(){}})};
  G.TelemetryPacket=class{put(){}addLine(){}};
  // gamepads: add noop methods
  [api.gamepad1,api.gamepad2].forEach(g=>{['rumble','rumbleBlips','stopRumble','setLedColor','runLedEffect','runRumbleEffect'].forEach(m=>{if(!g[m])Object.defineProperty(g,m,{value:()=>{},enumerable:false});});});
  // ---- hardware ----
  const dev=ext.dev;
  const autoAlias=(name,cls)=>{
    if(dev[name]&&name!=='feeder'||dev[name]&&cls==='Servo')return name;
    const n=name.toLowerCase().replace(/[^a-z0-9]/g,'');
    const isServo=/Servo/.test(cls||'');const isMotor=/DcMotor/.test(cls||'')||!cls;
    if(/IMU/.test(cls||'')||n==='imu')return 'imu';
    if(isMotor){
      if(n==='sf')return 'leftFront';if(n==='ss')return 'leftBack';if(n==='df')return 'rightFront';if(n==='ds')return 'rightBack';
      if(/transfer|conveyor|belt|indexer/.test(n))return 'transfer';
      if(/^sh\d*$/.test(n))return 'shooter';
      if(/left.*(front|fwd)|(front|fwd).*left|^(lf|fl)(motor|drive)?$/.test(n))return 'leftFront';
      if(/right.*front|front.*right|^(rf|fr)(motor|drive)?$/.test(n))return 'rightFront';
      if(/left.*(back|rear)|(back|rear).*left|^(lb|bl|lr|rl)(motor|drive)?$/.test(n))return 'leftBack';
      if(/right.*(back|rear)|(back|rear).*right|^(rb|br|rr)(motor|drive)?$/.test(n))return 'rightBack';
      if(/intake|collector|roller|sweeper/.test(n))return 'intake';
      if(/shoot|flywheel|launcher|outtake|fly$/.test(n))return 'shooter';
    }
    if(isServo&&/feed|kick|push|index|flick|transfer|gate|load/.test(n))return 'feeder';
    return null;
  };
  const constSensor=(name,cls)=>new Proxy({},{get(t,k){
    if(typeof k==='symbol'||k==='then')return undefined;
    return (...a)=>{
      if(k==='isPressed')return false;if(k==='getState')return true;if(k==='getDistance')return 100;
      if(k==='getNormalizedColors')return {red:0,green:0,blue:0,alpha:0,toColor:()=>0};
      if(k==='getVoltage')return 12.5;
      return 0;
    };
  }});
  const errStub=(name,cls)=>new Proxy({},{get(t,k){
    if(typeof k==='symbol'||k==='then')return undefined;
    return ()=>{throw new Error('Device "'+name+'" ('+cls+') is not simulated: '+String(k)+'() is unavailable. Remove or comment out the code that uses it.');};
  }});
  const SENS=/ColorSensor|DistanceSensor|TouchSensor|AnalogInput|DigitalChannel|VoltageSensor|LED|OpticalDistanceSensor|ModernRoboticsI2cRangeSensor|RevColorSensorV3|RevTouchSensor/;
  const claimed={};
  const resolve=(name,cls)=>{
    cls=cls&&cls.__class?cls.__class:(typeof cls==='string'?cls:'');
    const cfg=ext.hwConfig||{};
    let key=Object.prototype.hasOwnProperty.call(cfg,name)?cfg[name]:undefined;
    if(key==='dummy'||key==='')key=null;
    else if(key===undefined)key=autoAlias(name,cls);
    if(key&&dev[key]){
      if(key==='imu')return new IMU(dev.imu);
      if(dev[key] instanceof ext.Motor){
        if(claimed[key]!==undefined&&claimed[key]!==name){
          warn('s:'+name,'Motor "'+name+'" shares the simulator device "'+key+'" with "'+claimed[key]+'", so it is ignored (the sim has one of each).');
          const m=new ext.Motor(name);ext.addExtra(m);return m;
        }
        claimed[key]=name;
      }
      return dev[key];
    }
    if(/DcMotor|CRServo/.test(cls)||(!cls&&false)){
      warn('d:'+name,'Motor "'+name+'" has no matching simulator device: using a dummy motor. To control the robot, add a line like  '+name+' = intake  in Hardware names.');
      const m=new ext.Motor(name);ext.addExtra(m);return m;
    }
    if(/Servo/.test(cls)){
      warn('d:'+name,'Servo "'+name+'" has no matching simulator device: using a dummy servo. To use the feeder, add  '+name+' = feeder  in Hardware names.');
      return new ext.Servo(name);
    }
    if(SENS.test(cls)){warn('d:'+name,'Sensor "'+name+'" ('+cls+') is not simulated: it always reads a constant.');return constSensor(name,cls);}
    warn('d:'+name,'Device "'+name+'" ('+(cls||'?')+') is not simulated: calling its methods will fail.');
    return errStub(name,cls);
  };
  const hw={
    get:(a,b)=>resolve(typeof a==='string'?a:b,typeof a==='string'?'':a),
    tryGet:(a,b)=>{try{return resolve(b,a);}catch(e){return null;}},
    dcMotor:{get:n=>resolve(n,{__class:'DcMotor'})},servo:{get:n=>resolve(n,{__class:'Servo'})},crservo:{get:n=>resolve(n,{__class:'CRServo'})},
    voltageSensor:{iterator:()=>{let d=false;return {hasNext:()=>!d,next:()=>{d=true;return {getVoltage:()=>12.6};}};},get:()=>({getVoltage:()=>12.6})},
    appContext:null
  };
  G.$hardwareMap=hw;G.FIELD=api.FIELD;
  // ---- Pedro ----
  ['Pose','BezierLine','BezierCurve','Path','PathChain','Timer','Follower'].forEach(n=>{if(ext[n])G[n]=ext[n];});
  G.Constants=ext.Constants;
  G.FollowerBuilder=class{constructor(){return new Proxy(this,{get(t,k){if(k==='build')return ()=>ext.Constants.createFollower();if(k==='then'||typeof k==='symbol')return undefined;return ()=>this;}});}};
  ['FollowerConstants','MecanumConstants','PinpointConstants','PathConstraints','OTOSConstants','ThreeWheelConstants','TwoWheelConstants','ThreeWheelIMUConstants','TwoWheelIMUConstants','DriveEncoderConstants','GoBildaPinpointDriver','BezierPoint'].forEach(n=>{G[n]=cfgStub(n);});
  G.Point=ext.Pose;if(ext.Pose)ext.Pose.CARTESIAN=1;
  // ---- Pedro Ivy commands, Paths, PoseFactory ----
  if(ext.Path&&!ext.Path.prototype.linear){
    const hd=x=>x&&x.heading!==undefined?x.heading:x;
    ext.Path.prototype.linear=function(a,b){return this.setLinearHeadingInterpolation(hd(a),hd(b));};
    ext.Path.prototype.constant=function(h){return this.setConstantHeadingInterpolation(hd(h));};
    ext.Path.prototype.tangent=function(){return this.setTangentHeadingInterpolation();};
  }
  if(ext.Constants&&!ext.Constants.create)ext.Constants.create=ext.Constants.createFollower;
  class Command{}
  const mk=o=>Object.assign(new Command(),{init(){},run(){},done(){return true;},end(){}},o);
  const tick=c=>{if(!c.$s){c.$s=true;c.init();}c.run();if(c.done()){c.end();return true;}return false;};
  const flat=a=>a.length===1&&Array.isArray(a[0])?a[0]:(a.length===1&&a[0]&&a[0].a?a[0].a:a);
  const Commands={
    instant:r=>mk({init(){r();}}),
    waitMs:ms=>mk({init(){this.t0=simNow();},done(){return (simNow()-this.t0)*1000>=ms;}}),
    waitSeconds:s=>mk({init(){this.t0=simNow();},done(){return simNow()-this.t0>=s;}}),
    waitUntil:f=>mk({done(){return !!f();}}),
    infinite:r=>mk({run(){r();},done(){return false;}}),
    lambda:r=>mk({init(){r();}})
  };
  const Groups={
    sequential:(...a)=>{const cs=flat(a);return mk({i:0,run(){while(this.i<cs.length){if(tick(cs[this.i]))this.i++;else break;}},done(){return this.i>=cs.length;}});},
    parallel:(...a)=>{const cs=flat(a);return mk({d:new Set(),run(){cs.forEach((c,i)=>{if(!this.d.has(i)&&tick(c))this.d.add(i);});},done(){return this.d.size>=cs.length;}});},
    race:(...a)=>{const cs=flat(a);return mk({f:false,run(){for(const c of cs)if(tick(c)){this.f=true;break;}},done(){return this.f;}});},
    deadline:(first,...rest)=>{const cs=flat(rest);return mk({f:false,run(){cs.forEach(c=>{if(!c.$e&&tick(c))c.$e=true;});if(tick(first))this.f=true;},done(){return this.f;}});}
  };
  const sched=[];
  const Scheduler={reset(){sched.length=0;},schedule(...a){flat(a).forEach(c=>sched.push(c));},execute(){for(let i=sched.length-1;i>=0;i--)if(tick(sched[i]))sched.splice(i,1);}};
  const PedroCommands={follow:(f,path,a,b)=>mk({init(){if(typeof a==='number')f.followPath(path,a,b!==false);else f.followPath(path,a!==false);},done(){return !f.isBusy();}})};
  const Paths={curve:(...pts)=>new ext.Path(new ext.BezierCurve(...pts)),line:(a,b)=>new ext.Path(new ext.BezierLine(a,b))};
  const mkFactory=k=>({of:(x,y,h)=>new ext.Pose(x,y,h*k)});
  G.PoseFactory={degrees:()=>mkFactory(Math.PI/180),radians:()=>mkFactory(1)};
  G.Command=Command;G.Commands=Commands;G.Groups=Groups;G.Scheduler=Scheduler;G.PedroCommands=PedroCommands;G.Paths=Paths;
  G.$sm=Object.assign({},Commands,Groups,{schedule:Scheduler.schedule,follow:PedroCommands.follow},Paths);
  // ---- base classes ----
  let lastGate=-1;
  class LinearOpMode{
    waitForStart(){return api.waitForStart();}
    sleep(ms){return api.sleep(ms);}
    idle(){return api.idle();}
    opModeIsActive(){return api.opModeIsActive();}
    isStopRequested(){return api.isStopRequested();}
    opModeInInit(){return api.opModeInInit?api.opModeInInit():false;}
    isStarted(){return api.opModeIsActive()||api.isStopRequested();}
    async $gate(){const t=simNow();if(t===lastGate)await api.idle();lastGate=simNow();}
    async $active(){await this.$gate();return api.opModeIsActive();}
    async $stopped(){await this.$gate();return api.isStopRequested();}
    async $init(){await this.$gate();return this.opModeInInit();}
    getRuntime(){return api.getRuntime();}
    resetRuntime(){api.resetRuntime();}
    requestOpModeStop(){if(api.requestOpModeStop)api.requestOpModeStop();}
    terminateOpModeNow(){if(api.requestOpModeStop)api.requestOpModeStop();}
    runOpMode(){}
  }
  class OpMode extends LinearOpMode{
    init(){}init_loop(){}start(){}loop(){}stop(){}
  }
  G.LinearOpMode=LinearOpMode;G.OpMode=OpMode;
  G.Object=Object;
  // gamepad/telemetry/hardwareMap binding for an OpMode instance
  G.$bind=inst=>{inst.telemetry=tel;inst.hardwareMap=hw;inst.gamepad1=api.gamepad1;inst.gamepad2=api.gamepad2;inst.time=0;};
  return G;
}

global.JavaCompiler={compile,JavaError,tokenize};
global.JavaRuntime={make};
})(typeof window!=='undefined'?window:globalThis);
