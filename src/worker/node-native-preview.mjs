import {createRequire} from 'node:module';
import {readFile} from 'node:fs/promises';

function limit() { throw Object.assign(new Error('PREVIEW_LIMIT'), {code:'PREVIEW_LIMIT'}); }
export async function openNativePreview(bytes){
    const require=createRequire(import.meta.url),core=await import('@rhwp/core');
    const {createCanvas}=await import('@napi-rs/canvas'),measuring=createCanvas(1,1),measure=measuring.getContext('2d');
    const close=()=>{measuring.width=1;measuring.height=1;delete globalThis.measureTextWidth;};
    globalThis.measureTextWidth=(font,text)=>{
        if(typeof font!=='string'||font.length>500||typeof text!=='string'||text.length>50000)limit();
        measure.font=font;const width=measure.measureText(text).width;if(!Number.isFinite(width))limit();return width;
    };
    try{
        await core.default({module_or_path:await readFile(require.resolve('@rhwp/core/rhwp_bg.wasm'))});
        const document=new core.HwpDocument(bytes);
        return {document,dispose(){try{document.free();}finally{close();}}};
    }catch(error){close();throw error;}
}
