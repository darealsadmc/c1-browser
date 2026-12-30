// Code to test VM detection on: `yes` runs a VM, `no` does not but is easily mistaken for one. Each takes an input
// array.
export const yes = {
  // A stack machine: total = total * 31 + next input, until the input ends.
  stack: (i) => `var C=[1,0,3,0,1,0,3,1, 2,1,9,7,29, 2,0,1,31,4,2,1,6,5,3,0,2,1,1,1,5,3,1,8,8,10];
function go(d){var s=[],v=[0,0],p=0,on=1;var H=[0,function(){s.push(C[p++])},function(){s.push(v[C[p++]])},function(){v[C[p++]]=s.pop()},function(){s.push(Math.imul(s.pop(),s.pop()))},function(){s.push((s.pop()+s.pop())|0)},function(){s.push(d[s.pop()])},function(){var t=C[p++];if(!s.pop())on=0},function(){p=8},function(){s.push(+(s.pop()<d.length))}];while(on)H[C[p++]]();return v[0]}go([${i}])`,
  // Brainfuck compiled to numbers, run by a switch. Adds two inputs.
  tape: (i) =>
    `var B=[7,2,7,5,1,4,2,3,6,1,8,0];function go(d){var m=[0,0,0],a=0,p=0,k=0,out=0;for(;;){switch(B[p]){case 0:return out;case 1:a--;if(a<0)a=0;break;case 2:a++;break;case 3:m[a]--;break;case 4:m[a]++;break;case 5:if(!m[a])p=9-1;break;case 6:if(m[a])p=3;break;case 7:m[a]=d[k++]&15;break;case 8:out=m[0]}p++}}go([${i}])`,
  // The opcode is stored masked and unmasked by arithmetic before it is used.
  masked: (i) =>
    `var K=90,C=[1,0,2,6,3,5,4,2,6,3,5,4,2,6,3,5,4,7].map(function(x){return x^K});function go(d){var r=[7,0,0],p=0,on=1;var H=[0,function(){p++},function(){r[1]=d[r[2]]|0},function(){r[0]=r[0]^r[1]},function(){r[0]=Math.imul(r[0],31)},function(){r[2]=r[2]+1},function(){r[1]=r[1]+3},function(){if(r[2]<9){p=2}else on=0}];while(on){var o=C[p++]^K;H[o]()}return r[0]}go([${i}])`,
  // The program arrives as text and is unpacked by the script while it runs.
  unpacked: (i) =>
    `var T="AIDEGIDEGIDEGFH",C=[];for(var q=0;q<T.length;q++)C[q]=(T.charCodeAt(q)-65);function go(d){var r=[7,0,0],p=0;for(;;){switch(C[p++]){case 0:r[2]=0;break;case 8:r[1]=d[r[2]]|0;break;case 3:r[0]=r[0]^r[1];break;case 4:r[0]=Math.imul(r[0],31);break;case 6:r[2]=r[2]+1;break;case 5:if(r[2]<9)p=1;break;case 7:return r[0]}}}go([${i}])`,
  // The program is a string, read by character code.
  text: (i) =>
    `var C="abcdefabcdefabcdefg";function go(d){var r=[7,0,0],p=0,on=1;var H=[function(){r[1]=d[r[2]]|0},function(){r[0]=r[0]^r[1]},function(){r[0]=Math.imul(r[0],31)},function(){r[2]=r[2]+1},function(){r[1]=r[0]>>>3},function(){r[0]=r[0]^r[1]},function(){if(r[2]<9)p=0;else on=0}];while(on)H[C.charCodeAt(p++)-97]();return r[0]}go([${i}])`,
  // Opcode and operands packed into one number.
  packed: (i) =>
    `var C=[0x1000000,0x2000001,0x3000000,0x4000001,0x5000000,0x3000000,0x6000000,0x7000000];function go(d){var r=[7,0],p=0,on=1;var H=[0,function(){r[1]=0},function(a){r[0]=r[0]^d[r[1]]},function(){r[0]=Math.imul(r[0],33)},function(a){r[1]=r[1]+a},function(){r[0]=r[0]^(r[0]>>>5)},function(){if(r[1]<9)p=1},function(){on=0}];while(on){var w=C[p++];H[w>>>24](w&0xffffff)}return r[0]}go([${i}])`,
};
export const no = {
  // The classic "control-flow flattening" of common obfuscators, with a numeric order list.
  flattened: (i) =>
    `function f(d){var o=[4,1,3,0,2,5],p=0,a=0,b=[0];while(true){switch(o[p++]){case 0:b[0]=b[0]*3|0;continue;case 1:for(var j=0;j<d.length;j++)b[0]+=d[j];continue;case 2:b[0]^=a;continue;case 3:a=b[0]>>>2;continue;case 4:a=1;continue;case 5:return b[0]}}}var x=0;for(var n=0;n<20;n++)x+=f([${i}]);x`,
  // Decodes tagged binary data, like a protobuf or image reader.
  decoder: (i) =>
    `function f(d){var p=0,out=[0,0,0,0,0];while(p<d.length){switch(d[p++]&7){case 0:out[0]+=d[p++]|0;break;case 1:out[1]^=d[p++]|0;p++;break;case 2:p+=2;out[2]++;break;case 3:out[3]=d[p++]|0;break;case 4:out[4]=out[0]+1;break;default:out[1]=out[3]}}return out.join()}f([${i}].concat([${i}]).map(function(x){return x&7}))`,
  // Actions with numeric types handled one by one: a reducer or message queue.
  actions: (i) =>
    `var st=[0,0,0,0];var H=[function(v){st[0]+=v},function(v){st[1]=st[0]^v},function(v){st[2]=st[1]+v},function(v){st[3]++},function(v){st[0]=st[2]}];var q=[${i}];for(var k=0;k<q.length*4;k++){var t=q[k%q.length]%5;H[t](k)}st.join()`,
  // A state machine whose next state comes from a table.
  states: (i) =>
    `var T=[[1,2],[2,3],[3,0],[0,1]],seen=[0,0,0,0];var s=0,q=[${i}];for(var k=0;k<q.length;k++){s=T[s][q[k]&1];switch(s){case 0:seen[0]++;break;case 1:seen[1]+=seen[0];break;case 2:seen[2]^=seen[1];break;case 3:seen[3]=seen[2]+1}}seen.join()`,
  // A game board where a number picks what each cell does.
  board: (i) =>
    `var g=[${i}].map(function(x){return x%4}),f=[function(a){return a+1},function(a){return a*2},function(a){return a^3},function(a){return a-1}],z=[1];for(var r=0;r<5;r++)for(var k=0;k<g.length;k++)z[0]=f[g[k]](z[0])|0;z[0]`,
  // The same two, on data built into the script, so another input does not change the list.
  asset: (i) =>
    `var D=[0,5,3,9,1,2,7,0,8,4,2,6,6,3,1,0,2,1,4,4,0,9,1,3,3,3,0,1];function f(d){var p=0,out=[d[0],d[1],0,0,0];while(p<D.length){switch(D[p++]%5){case 0:out[0]+=D[p++]|0;break;case 1:out[1]^=out[0];p++;break;case 2:p+=2;out[2]++;break;case 3:out[3]=out[2]+(D[p++]|0);break;case 4:out[4]=out[0]+1}}return out.join()}f([${i}]);f([${i}].reverse())`,
  level: (i) =>
    `var g=[0,1,2,3,1,0,2,2,3,1,0,3],q=[${i}],f=[function(a){return a+1},function(a){return a*2},function(a){return a^3},function(a){return a-1}],z=[q[0]];for(var r=0;r<5;r++)for(var k=0;k<g.length;k++)z[0]=f[g[k]](z[0])|0;z[0]`,
  sort: (i) => `var a=[${i}];for(var k=0;k<40;k++)a.push((a[k]*31+7)%101);a.sort(function(x,y){return x-y}).join()`,
};
