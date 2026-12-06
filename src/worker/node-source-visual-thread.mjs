import {parentPort,workerData} from 'node:worker_threads';
import {openVisualPdf} from './node-visual-regions.mjs';

const pdf=await openVisualPdf(workerData.bytes);
try{
    for(const page of workerData.pages){
        const canvas=await pdf.render(page);
        try{
            const {width,height}=canvas;
            const pixels=new Uint8ClampedArray(canvas.getContext('2d').getImageData(0,0,width,height).data);
            parentPort.postMessage({page,width,height,pixels},[pixels.buffer]);
        }finally{canvas.width=canvas.height=1;}
    }
}finally{await pdf.close();}
