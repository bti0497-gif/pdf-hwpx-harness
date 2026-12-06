const {test}=require('node:test');
const assert=require('node:assert/strict');
const {mkdtemp,readdir,stat,writeFile,rm}=require('node:fs/promises');
const {tmpdir}=require('node:os');
const {join}=require('node:path');

test('raster reuse is bound to exact input, renderer environment and intact PNG bytes',async()=>{
    const {renderedPageDiskCache}=await import('../../src/worker/node-rendered-page-cache.mjs');
    const {visualPageCache}=await import('../../src/worker/node-visual-regions.mjs');
    const root=await mkdtemp(join(tmpdir(),'studio-render-cache-'));
    const key='rhwp:exact-validated-svg',png=Buffer.from('lossless page bytes');
    const store=options=>visualPageCache(1024,renderedPageDiskCache(root,{fontStamp:'fixture fonts',...options}));
    try{
        store().set(key,png);
        const reopened=store();
        assert.deepEqual(reopened.get(key),png);
        assert.equal(reopened.diskHits,1);
        assert.equal(reopened.get(key+'-changed'),undefined);
        assert.equal(store({fontStamp:'changed fonts'}).get(key),undefined);
        const [entry]=await readdir(root);
        const previous=(await stat(join(root,entry))).mtimeMs;
        const witness=store({readOnly:true,byteLimit:1});
        assert.deepEqual(witness.get(key),png);
        witness.set(key+'-unsaved',png);
        assert.deepEqual(await readdir(root),[entry]);
        assert.equal((await stat(join(root,entry))).mtimeMs,previous);
        await writeFile(join(root,entry),Buffer.alloc(96,1));
        assert.equal(store().get(key),undefined);
        const bounded=store({byteLimit:100});
        bounded.set(key+'-other',png);
        assert.deepEqual(store().get(key+'-other'),png);
        assert.equal((await readdir(root)).length,1);
    }finally{await rm(root,{recursive:true,force:true});}
});
test('the transient source raster cache keeps exact pixels independently of a disposed screen canvas', async () => {
    const {createCanvas}=require('@napi-rs/canvas');
    const {visualSourcePixels}=await import('../../src/worker/node-visual-regions.mjs');
    const cache=visualSourcePixels(32);
    const original=createCanvas(4,2),context=original.getContext('2d');
    context.fillStyle='#e9ddcb';context.fillRect(0,0,4,2);
    context.fillStyle='#41415a';context.fillRect(1,1,2,1);
    const expected=Array.from(context.getImageData(0,0,4,2).data);
    cache.remember('same-source:1',original);
    cache.remember('same-source:2',original);
    original.width=1;
    const reused=cache.get('same-source:1');
    assert.deepEqual(Array.from(reused.getContext('2d').getImageData(0,0,4,2).data),expected);
    assert.equal(cache.get('same-source:2'),null);
});
