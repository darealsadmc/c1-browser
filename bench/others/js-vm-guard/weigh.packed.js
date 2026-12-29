(function(){
var k="皏㒙휛贱\r";
function d(s){var r='',i=0;while(i<s.length){r+=String.fromCharCode(s.charCodeAt(i)^k.charCodeAt(i%k.length));i++}return r;}
function j(s){return JSON.parse(s)}

function $(b,s,t,g,_fi){

function _gv(s,n){while(s){if(Object.hasOwn(s,n))return s[n];s=s._p;}return void 0;}
function _sv(s,n,v){var c=s;while(c){if(Object.hasOwn(c,n)){c[n]=v;return;}c=c._p;}s[n]=v;}
var p=[],i=0,r,_i,_eh=[];
var f=[];
while(i<b.length){
try{
var _=b[i],o=_[0],a=_[1],_b=_[2],c=_[3];
switch(o){
case 0:{_eh.pop();}break;
case 1:{_sv(s,a,p.pop());}break;
case 2:{{var _k=p.pop(),_v=p.pop(),_o=p.pop();if(_o==null){var _e=new TypeError("Cannot set '"+_k+"' on "+typeof _o+" (fn "+_fi+"@"+i+")");if(_eh.length>0){p.push(_e);i=_eh.pop();continue;}throw _e;}_o[_k]=_v;p.push(_v);}}break;
case 3:{g(a,p.pop());}break;
case 4:{p.push(!p.pop());}break;
case 5:{var _b=p.pop(),_a=p.pop();p.push(_a%_b);}break;
case 6:{p.push(typeof p.pop());}break;
case 7:{var _b=p.pop(),_a=p.pop();p.push(_a&_b);}break;
case 8:{p.push(p[p.length-1]);}break;
case 9:{var _b=p.pop(),_a=p.pop();p.push(_a<=_b);}break;
case 10:{var _b=p.pop(),_a=p.pop();p.push(_a+_b);}break;
case 11:{_eh.push(a);}break;
case 12:{var _b=p.pop(),_a=p.pop();p.push(_a*_b);}break;
case 13:{var _b=p.pop(),_a=p.pop();p.push(_a>=_b);}break;
case 14:{var _b=p.pop(),_a=p.pop();p.push(_a|_b);}break;
case 15:{var _b=p.pop(),_a=p.pop();p.push(_a>>>_b);}break;
case 16:{var _b=p.pop(),_a=p.pop();p.push(_a>_b);}break;
case 17:{p.push(null);}break;
case 18:{p.push(a);}break;
case 19:{var _b=p.pop(),_a=p.pop();p.push(_a^_b);}break;
case 20:{p.push(void 0);}break;
case 21:{var _k=p.pop(),_o=p.pop();p.push(delete _o[_k]);}break;
case 22:{i=a;continue;}break;
case 23:{var _b=p.pop(),_a=p.pop();p.push(_a<<_b);}break;
case 24:{{var _n=a;var _z=new Array(_n);for(var _i=0;_i<_n;_i++)_z[_i]=p[p.length-_n+_i];p.splice(p.length-_n,_n);p.push(_z);}}break;
case 25:{var _b=p.pop(),_a=p.pop();p.push(_a-_b);}break;
case 26:{return p.pop();}break;
case 27:{if(!p.pop()){i=a;continue;}}break;
case 28:{var _b=p.pop(),_a=p.pop();p.push(_a<_b);}break;
case 29:{var _b=p.pop(),_a=p.pop();p.push(_a instanceof _b);}break;
case 30:{p.push(-p.pop());}break;
case 31:{{var _ex=p.pop();if(_eh.length>0){p.push(_ex);i=_eh.pop();continue;}throw _ex;}}break;
case 32:{if(p.pop()){i=a;continue;}}break;
case 33:{{var _n=a,_z=Array(_n);while(_n>0)_z[--_n]=p.pop();var _cn=p.pop();if(typeof _cn!=="function"){var _e=new TypeError("undefined is not a constructor (fn "+_fi+"@"+i+")");if(_eh.length>0){p.push(_e);i=_eh.pop();continue;}throw _e;}p.push(Reflect.construct(_cn,_z));}}break;
case 34:{var _o={};for(var _i=0;_i<a;_i++){var _v=p.pop(),_k=p.pop();_o[_k]=_v;}p.push(_o);}break;
case 35:{{var _b=p.pop(),_a=p.pop();if(_b==null){var _e=new TypeError("Cannot use 'in' on "+typeof _b+" (fn "+_fi+"@"+i+")");if(_eh.length>0){p.push(_e);i=_eh.pop();continue;}throw _e;}p.push(_a in _b);}}break;
case 36:{var _b=p.pop(),_a=p.pop();p.push(_a||_b);}break;
case 37:{}break;
case 38:{var _b=p.pop(),_a=p.pop();p.push(_a!==_b);}break;
case 39:{p.pop();}break;
case 40:{var _k=a!=null?a:p.pop(),_o=p.pop();p.push(_o==null?void 0:_o[_k]);}break;
case 41:{var _b=p.pop(),_a=p.pop();p.push(_a/_b);}break;
case 42:{var _b=p.pop(),_a=p.pop();p.push(_a&&_b);}break;
case 43:{p.push(g(a));}break;
case 44:{return p.pop();}break;
case 45:{p.push(t);}break;
case 46:{p.push(~p.pop());}break;
case 47:{var _x=p.pop(),_y=p.pop();p.push(_x,_y);}break;
case 48:{var _b=p.pop();p.push((""+p.pop())+_b);}break;
case 49:{var _v=p.pop();if(_v==null){i=a;continue;}p.push(_v);}break;
case 50:{{var _n=a,_z=Array(_n);while(_n>0)_z[--_n]=p.pop();var _t=p.pop();var _fn=p.pop();if(typeof _fn!=="function"){var _e=new TypeError("undefined is not a function (fn "+_fi+"@"+i+")");if(_eh.length>0){p.push(_e);i=_eh.pop();continue;}throw _e;}p.push(_fn.apply(_t,_z));}}break;
case 51:{var _b=p.pop(),_a=p.pop();p.push(_a>>_b);}break;
case 52:{{var _mi=a,_isArrow=_b;(function(){var _ef=f[_mi],_w=function(){var _ns=_ef.scope.apply(null,arguments);_ns._p=s;return $(_ef.bc,_ns,_isArrow?t:this,g,_mi);};p.push(_w);})();}}break;
case 53:{{var _n=a,_z=Array(_n);while(_n>0)_z[--_n]=p.pop();var _fn=p.pop();var _o=p.pop();if(typeof _fn!=="function"){var _e=new TypeError("undefined is not a function (fn "+_fi+"@"+i+")");if(_eh.length>0){p.push(_e);i=_eh.pop();continue;}throw _e;}p.push(_fn.apply(_o,_z));}}break;
case 54:{p.push(_gv(s,a));}break;
case 55:{var _b=p.pop(),_a=p.pop();p.push(_a===_b);}
}
i++;
}catch(e){if(_eh.length>0){p.push(e);i=_eh.pop();}else{e.message="[vm@"+_fi+":"+i+"] "+e.message;throw e;}}
}
return p.pop();
}

var F={};function g($n,$v){if(arguments.length==2){globalThis[$n]=$v;return;}return Object.hasOwn(F,$n)?F[$n]:globalThis[$n];}
function $sp(v){return {_s:1,_v:v};}F["$sp"]=$sp;
function $za(){var r=[],a,j;for(var i=0;i<arguments.length;i++){a=arguments[i];if(a&&a._s)r.push(a._v);else for(j=0;j<a.length;j++)r.push(a[j]);}return r;}F["$za"]=$za;
function $apply(fn,s,args){return fn.apply(s,args);}F["$apply"]=$apply;

$(j(d("盔㓂휯贓a盠㓻흺赙~皭㓄휷贉/盆㓗흋贓!盔㒭휫赪5皣㒩흆贅P皣㓂휪赆盫㓪휹赪>皣㒻흼赓a盛㓱흲赬V皾㒡휷赿X盛㒻흆贅P皣㓂휪贀!盔㒭휫赪!皭㓵흲赅P皣㓂휪贓P皣㓂휪赞y皭㓄휷贅/相㓶흩贓!盔㒡흆贀!皭㓪흫赅P皣㓂휯贝<皷㒵휹赬V皺㒪휷贝<皣㒻흫赅/盒㒵흀贝P皣㓂휪赛P皣㓂휮贓/盒㒵흀贝}目㓫흯赬V皾㒡휷赔j盻㓱휹赪=盒㒵흀赬V皽㒮휷贇!盔㒬휯赁盻㓪휹赪9皣㒻흱贝9皿㓄휷贝z盠㓫흿贝<皷㒵휫赪!皭㓶흵赬V皾㒡휷贝<皣㒻흲贝8皻㒵휹赬V皺㒭휷赞i皭㓄휷贉/監㓼흵赙P皣㓂휯贝?皷㓄휷贆;皹㓄휷贅/盠㓷흾贝<皷㒵휨贝<皽㓄휷贅/相㓶흩赬V皷㓄휷贉/盬㓱흺赞h盎㓭휹赪=盒㒵흀贝d皭㓄휷贂<盒㒵흀赬V皾㒡휷贄<盒㒵흀贝5盒㒵흀贓c盪㒻흆贂P皣㓂휮贓/盒㒵흀贝<皷㒵휪赪=盒㒵흀贓/盒㒵흀赬V皼㒠흆贃!皼㒮흆贄!皭㓶흵赬V皺㒭휷赘d盻㒻흆贀P皣㓂휩贆P皣㓂휮贓x盻㒻흆贀!皭㓑휹赪=盒㒵흀贝<皣㒻흴贓!盔㒪휢赪?皣㒠휣赪9皣㒻흴贓!盔㒨휣赬V皺㓄휷贉=盒㒵흀赬V皽㒮휷赬V皺㒭휷资/盒㒵흀贝h皭㓄휷贁!盔㒡흆贀/盠㓬흯贝>皶㓄휷贃4皷㓄휷贅/盠㓬흯贝8皻㒵휹赔P皣㓂휪贆!盔㒮흆贀P皣㓂휣赪!皭㓶흮赬V皼㒠흆贄!皭㓳휹赪P皣㓂휪贀!盔㒨휫赪!皭㓳휹赪4盒㒵흀赬V皽㒫휷赬V皻㒪휷赝o目㓵흏赂P皣㓂휮贓x盻㒻흆贀!皭㓖흎赤/盒㒵흀贝>皶㓄휷贇P")),{"words":void 0,"limit":void 0,"out":void 0,"parts":void 0,"j":void 0,"word":void 0,"one":void 0,"i":void 0},this,g,-1);
})();

