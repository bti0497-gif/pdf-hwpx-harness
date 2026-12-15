import {openNativePreview} from './node-native-preview.mjs';
import {lineIntersections} from './node-line-layout.mjs';

export async function renderChapter(bytes,signal){
    const {document,dispose}=await openNativePreview(bytes);
    try{
        const pages=document.pageCount();
        if(pages<1||pages>1000)throw new RangeError('Chapter page limit exceeded');
        let overlaps=0;
        for(let page=0;page<pages;page++){
            signal?.throwIfAborted();
            const svg=document.renderPageSvg(page);
            if(!svg.includes('<svg')||svg.length>64*1024*1024)throw new Error('장 렌더링 확인 필요');
            const {runs}=JSON.parse(document.getPageTextLayout(page));
            overlaps+=lineIntersections(runs).count;
        }
        return {pages,overlaps};
    }finally{dispose();}
}
