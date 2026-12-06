const test=require('node:test'),assert=require('node:assert/strict');
test('projected running number accounts only for the unique matching painted location',async()=>{
 const {compareDirect}=await import('../../src/engine/harnessDirect.js');
 const bbox=[10,20,34,32],raw={page:1,images:[],texts:[{text:'12',bbox},{text:'12',bbox:[100,150,118,162]}]};
 const items=[{kind:'paragraph',area:'header',source:{page:1,bbox},text:'12'}];
 const check=n=>compareDirect([raw],items,[{kind:'paragraph',key:'h',area:'header',page:1,text:'',displayText:String(n)},
 {kind:'pageNumber',parent:'h',page:1,area:'header',projectedNumber:n,textOffset:0}]).pages[0];
 assert.equal(check(12).fieldReplacements.length,1);assert.equal(check(12).tokens.missing['12'],1);
 assert.equal(check(13).fieldReplacements.length,0);assert.equal(check(13).tokens.missing['12'],2);
});
